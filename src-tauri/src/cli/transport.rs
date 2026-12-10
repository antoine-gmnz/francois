//! cli-companion transport: the address (FR-1), the exclusive bind (FR-3), the
//! accept loop and its 16-connection cap (FR-4), and the per-connection
//! protocol — framing (FR-5), one request per connection (FR-6), handshake
//! (FR-7). The OS-specific half (named pipe / unix socket) lives in
//! `transport_windows.rs` / `transport_unix.rs` and only has to provide a
//! `Listener` and a `Conn: Read + Write`; everything here is generic over that
//! so the protocol is tested with in-memory streams.

use super::methods::handle_request;
use super::{Caller, CliHello, CliResponse, Host, CLI_PROTOCOL_VERSION};
use crate::ipc::{AppError, ErrorCode};
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

#[cfg(unix)]
use super::transport_unix as plat;
#[cfg(windows)]
use super::transport_windows as plat;

pub(crate) use plat::Listener;

/// FR-5: one frame is one line of at most this many bytes (the newline excluded).
pub(crate) const MAX_FRAME: usize = 1024 * 1024;
/// FR-4: connections served at once.
pub(crate) const MAX_CONNECTIONS: usize = 16;
/// FR-6: a connection that sends nothing for this long is dropped.
pub(crate) const IDLE_TIMEOUT: Duration = Duration::from_secs(2);

pub(crate) enum Bind {
    Bound(Listener),
    /// Another live instance owns the address (FR-3).
    AlreadyServed,
}

/// FR-1: this build's address. Windows: a pipe name; elsewhere: a socket path.
pub(crate) fn address(app_id: &str) -> io::Result<String> {
    plat::default_address(app_id)
}

pub(crate) fn bind(address: &str) -> io::Result<Bind> {
    plat::bind(address)
}

/// FR-1, Windows spelling. `username` verbatim as the OS returns it — the Node
/// client uses `os.userInfo().username`, which is the same `GetUserNameW`.
#[cfg(any(windows, test))]
pub(crate) fn pipe_name(app_id: &str, username: &str) -> String {
    format!(r"\\.\pipe\{app_id}-{username}")
}

/// FR-1, unix spelling. `runtime_dir` is `$XDG_RUNTIME_DIR` only if it already
/// passed the exists / owned-by-me / writable check; otherwise `~/.francois`.
#[cfg(any(unix, test))]
pub(crate) fn socket_path(
    app_id: &str,
    runtime_dir: Option<&std::path::Path>,
    home: &std::path::Path,
) -> std::path::PathBuf {
    match runtime_dir {
        Some(dir) => dir.join(format!("{app_id}.sock")),
        None => home.join(".francois").join(format!("{app_id}.sock")),
    }
}

/// The accept loop. Runs until the listener fails repeatedly.
pub(crate) fn serve(mut listener: Listener, host: Arc<dyn Host>) {
    let active = Arc::new(AtomicUsize::new(0));
    let mut failures = 0u32;
    loop {
        match listener.accept() {
            Ok(conn) => {
                failures = 0;
                dispatch(conn, &host, &active);
            }
            Err(e) => {
                failures += 1;
                eprintln!("francois: cli accept failed: {e}");
                if failures >= 5 {
                    eprintln!("francois: cli server stopped");
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    }
}

/// Releases a connection slot when its worker ends, however it ends.
struct Slot(Arc<AtomicUsize>);
impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// FR-4: serve on a worker thread, or — past 16 — answer `CLI_BUSY` and close.
fn dispatch<C: Read + Write + Send + 'static>(
    mut conn: C,
    host: &Arc<dyn Host>,
    active: &Arc<AtomicUsize>,
) {
    if active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
        active.fetch_sub(1, Ordering::SeqCst);
        // A few dozen bytes into an empty pipe/socket buffer: cannot block.
        let _ = write_frame(
            &mut conn,
            &CliResponse::rejection(AppError::new(
                ErrorCode::CliBusy,
                "too many concurrent connections",
            )),
        );
        return;
    }
    let slot = Slot(active.clone());
    let host = host.clone();
    let spawned = std::thread::Builder::new()
        .name("cli-conn".into())
        .spawn(move || {
            let _slot = slot;
            handle_connection(&mut conn, &*host);
        });
    if let Err(e) = spawned {
        // The closure (and with it the slot) was dropped by the failed spawn.
        eprintln!("francois: cli connection thread failed: {e}");
    }
}

fn write_frame<W: Write>(w: &mut W, response: &CliResponse) -> io::Result<()> {
    let mut line = serde_json::to_vec(response).map_err(io::Error::other)?;
    line.push(b'\n');
    w.write_all(&line)?;
    w.flush()
}

enum Frame {
    Line(Vec<u8>),
    TooLarge,
    /// EOF, idle timeout or a read error before a full line: just drop.
    Gone,
}

/// Splits a byte stream into lines, keeping what a read over-fetched (hello and
/// request often arrive in one chunk) for the next frame.
struct Frames {
    buf: Vec<u8>,
}

impl Frames {
    fn new() -> Self {
        Self { buf: Vec::new() }
    }

    fn next<R: Read>(&mut self, r: &mut R) -> Frame {
        let mut scanned = 0;
        loop {
            if let Some(i) = self.buf[scanned..].iter().position(|b| *b == b'\n') {
                let end = scanned + i;
                if end > MAX_FRAME {
                    return Frame::TooLarge;
                }
                let line: Vec<u8> = self.buf.drain(..=end).take(end).collect();
                return Frame::Line(line);
            }
            scanned = self.buf.len();
            if scanned > MAX_FRAME {
                return Frame::TooLarge;
            }
            let mut chunk = [0u8; 8192];
            match r.read(&mut chunk) {
                Ok(0) => return Frame::Gone,
                Ok(n) => self.buf.extend_from_slice(&chunk[..n]),
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => return Frame::Gone,
            }
        }
    }
}

fn reject(message: &str) -> CliResponse {
    CliResponse::rejection(AppError::new(ErrorCode::InvalidInput, message))
}

/// FR-5..FR-9 over any byte stream: one hello, one request, one response.
pub(crate) fn handle_connection<S: Read + Write>(stream: &mut S, host: &dyn Host) {
    let mut frames = Frames::new();
    let response = match exchange(&mut frames, stream, host) {
        Some(r) => r,
        None => return,
    };
    let _ = write_frame(stream, &response);
}

/// `None` = say nothing, just close.
fn exchange<S: Read + Write>(
    frames: &mut Frames,
    stream: &mut S,
    host: &dyn Host,
) -> Option<CliResponse> {
    let hello = match frames.next(stream) {
        Frame::Line(l) => l,
        Frame::TooLarge => return Some(reject("frame too large")),
        Frame::Gone => return None,
    };
    let hello: CliHello = match std::str::from_utf8(&hello)
        .ok()
        .and_then(|s| serde_json::from_str(s).ok())
    {
        Some(h) => h,
        None => return Some(reject("malformed request")),
    };
    // FR-7: closes WITHOUT reading the request.
    if hello.protocol.as_u64() != Some(CLI_PROTOCOL_VERSION) {
        return Some(reject(&format!(
            "protocol version mismatch: client {}, app {}",
            hello.protocol, CLI_PROTOCOL_VERSION
        )));
    }
    // FR-13: authenticated before the request is read; an invalid caller
    // still gets its request's id echoed with `CLI_CALLER_INVALID`.
    let caller = Caller::authenticate(hello.caller.as_ref(), host);
    let request = match frames.next(stream) {
        Frame::Line(l) => l,
        Frame::TooLarge => return Some(reject("frame too large")),
        Frame::Gone => return None,
    };
    Some(match std::str::from_utf8(&request) {
        Ok(line) => handle_request(host, &caller, line),
        Err(_) => reject("malformed request"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::testutil::FakeHost;
    use serde_json::Value;
    use std::io::Cursor;
    use std::path::Path;

    /// An in-memory stream: reads from `input`, collects what is written.
    struct Duplex {
        input: Cursor<Vec<u8>>,
        output: Vec<u8>,
    }

    impl Duplex {
        fn new(input: &[u8]) -> Self {
            Self {
                input: Cursor::new(input.to_vec()),
                output: Vec::new(),
            }
        }
    }
    impl Read for Duplex {
        fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
            self.input.read(b)
        }
    }
    impl Write for Duplex {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            self.output.write(b)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn run(input: &[u8]) -> Option<Value> {
        let mut d = Duplex::new(input);
        handle_connection(&mut d, &FakeHost::default());
        if d.output.is_empty() {
            return None;
        }
        assert!(
            d.output.ends_with(b"\n"),
            "response is one newline-ended line"
        );
        assert_eq!(d.output.iter().filter(|b| **b == b'\n').count(), 1);
        Some(serde_json::from_slice(&d.output).unwrap())
    }

    #[test]
    fn hello_then_request_in_one_chunk_gets_one_response() {
        let r = run(b"{\"protocol\":1}\n{\"id\":1,\"method\":\"version\"}\n").unwrap();
        assert_eq!(r["id"], 1);
        assert_eq!(r["result"]["protocol"], 1);
    }

    fn run_with(host: &FakeHost, input: &[u8]) -> Value {
        let mut d = Duplex::new(input);
        handle_connection(&mut d, host);
        serde_json::from_slice(&d.output).unwrap()
    }

    fn token_host() -> FakeHost {
        FakeHost {
            rows: vec![FakeHost::row("s1", "api", "/work/api")],
            tokens: vec![("s1".into(), "good".into())],
            ..Default::default()
        }
    }

    #[test]
    fn a_valid_caller_is_served() {
        let r = run_with(
            &token_host(),
            b"{\"protocol\":1,\"caller\":{\"sessionId\":\"s1\",\"token\":\"good\"}}
{\"id\":1,\"method\":\"version\"}
",
        );
        assert_eq!(r["result"]["app"], "9.9.9");
    }

    #[test]
    fn a_wrong_token_refuses_the_whole_request_never_anonymous() {
        for caller in [
            r#"{"sessionId":"s1","token":"bad"}"#,
            r#"{"sessionId":"nope","token":"good"}"#,
            r#"{"sessionId":"s1"}"#,
            r#"{"token":"good"}"#,
            r#""s1:good""#,
            r#"{"sessionId":1,"token":"good"}"#,
        ] {
            let input = format!(
                "{{\"protocol\":1,\"caller\":{caller}}}
{{\"id\":7,\"method\":\"version\"}}
"
            );
            let r = run_with(&token_host(), input.as_bytes());
            assert_eq!(r["id"], 7, "{caller}");
            assert_eq!(r["error"]["code"], "CLI_CALLER_INVALID", "{caller}");
            assert!(r.get("result").is_none(), "{caller}");
        }
    }

    #[test]
    fn a_null_caller_is_anonymous() {
        let r = run_with(
            &token_host(),
            b"{\"protocol\":1,\"caller\":null}
{\"id\":1,\"method\":\"version\"}
",
        );
        assert_eq!(r["result"]["protocol"], 1);
    }

    #[test]
    fn a_protocol_mismatch_is_answered_without_reading_the_request() {
        // No request line follows; a reader that waited for one would see EOF
        // and say nothing instead of the mismatch.
        let r = run(b"{\"protocol\":2}\n").unwrap();
        assert_eq!(
            r,
            serde_json::json!({ "id": -1, "error": { "code": "INVALID_INPUT",
                "message": "protocol version mismatch: client 2, app 1" } })
        );
    }

    #[test]
    fn a_bad_hello_is_malformed() {
        for hello in ["nope", "[]", "{}", "{\"protocol\":\"1\"}"] {
            let r = run(format!("{hello}\n{{\"id\":1,\"method\":\"version\"}}\n").as_bytes());
            assert_eq!(
                r.unwrap()["error"]["message"],
                "malformed request",
                "{hello}"
            );
        }
    }

    #[test]
    fn a_malformed_request_is_answered_with_id_minus_one() {
        let r = run(b"{\"protocol\":1}\ngarbage\n").unwrap();
        assert_eq!(r["id"], -1);
        assert_eq!(r["error"]["message"], "malformed request");
    }

    #[test]
    fn invalid_utf8_is_malformed() {
        let r = run(b"{\"protocol\":1}\n{\"id\":1,\"method\":\"\xff\"}\n").unwrap();
        assert_eq!(r["error"]["message"], "malformed request");
    }

    #[test]
    fn an_unknown_method_keeps_the_real_id() {
        let r = run(b"{\"protocol\":1}\n{\"id\":1,\"method\":\"later\"}\n").unwrap();
        assert_eq!(r["id"], 1);
        assert_eq!(r["error"]["message"], "unknown method: later");
    }

    #[test]
    fn eof_before_the_request_gets_no_answer() {
        assert!(run(b"{\"protocol\":1}\n").is_none());
        assert!(run(b"").is_none());
        assert!(run(b"{\"protocol\":1}\n{\"id\":1,\"method\":\"ver").is_none());
    }

    #[test]
    fn only_the_first_request_is_served() {
        let r = run(
            b"{\"protocol\":1}\n{\"id\":1,\"method\":\"version\"}\n{\"id\":2,\"method\":\"version\"}\n",
        )
        .unwrap();
        assert_eq!(r["id"], 1);
    }

    #[test]
    fn a_frame_over_one_mib_is_refused_and_a_frame_at_the_limit_is_not() {
        let mut big = b"{\"protocol\":1}\n".to_vec();
        big.extend(std::iter::repeat_n(b'a', MAX_FRAME + 1)); // no newline at all
        let r = run(&big).unwrap();
        assert_eq!(r["id"], -1);
        assert_eq!(r["error"]["message"], "frame too large");

        // Too long, but terminated: still refused.
        let mut long = b"{\"protocol\":1}\n".to_vec();
        long.extend(std::iter::repeat_n(b'a', MAX_FRAME + 1));
        long.push(b'\n');
        assert_eq!(run(&long).unwrap()["error"]["message"], "frame too large");

        // Exactly the limit parses as a frame (here: as a malformed request).
        let mut exact = b"{\"protocol\":1}\n".to_vec();
        exact.extend(std::iter::repeat_n(b'a', MAX_FRAME));
        exact.push(b'\n');
        assert_eq!(
            run(&exact).unwrap()["error"]["message"],
            "malformed request"
        );
    }

    #[test]
    fn an_oversized_hello_is_refused_too() {
        let big = vec![b'a'; MAX_FRAME + 10];
        assert_eq!(run(&big).unwrap()["error"]["message"], "frame too large");
    }

    /// A stream whose read always times out, as an idle socket does.
    struct Idle(Vec<u8>);
    impl Read for Idle {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(io::ErrorKind::TimedOut.into())
        }
    }
    impl Write for Idle {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            self.0.extend_from_slice(b);
            Ok(b.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn an_idle_connection_is_dropped_without_an_answer() {
        let mut s = Idle(Vec::new());
        handle_connection(&mut s, &FakeHost::default());
        assert!(s.0.is_empty());
    }

    /// Write side shared with the test after the connection has been moved.
    #[derive(Clone, Default)]
    struct Shared(Arc<std::sync::Mutex<Vec<u8>>>);
    impl Read for Shared {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Ok(0)
        }
    }
    impl Write for Shared {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(b);
            Ok(b.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn the_seventeenth_connection_is_answered_busy_and_closed() {
        let host: Arc<dyn Host> = Arc::new(FakeHost::default());
        let active = Arc::new(AtomicUsize::new(MAX_CONNECTIONS));
        let conn = Shared::default();
        dispatch(conn.clone(), &host, &active);
        let out = conn.0.lock().unwrap().clone();
        let v: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(v["id"], -1);
        assert_eq!(v["error"]["code"], "CLI_BUSY");
        // The refused connection did not keep a slot.
        assert_eq!(active.load(Ordering::SeqCst), MAX_CONNECTIONS);
    }

    #[test]
    fn a_served_connection_releases_its_slot() {
        let host: Arc<dyn Host> = Arc::new(FakeHost::default());
        let active = Arc::new(AtomicUsize::new(0));
        dispatch(Shared::default(), &host, &active);
        for _ in 0..200 {
            if active.load(Ordering::SeqCst) == 0 {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("slot never released");
    }

    #[test]
    fn pipe_name_is_the_app_id_and_the_username_verbatim() {
        assert_eq!(
            pipe_name("com.francois.desktop", "Antoine Gimenez"),
            r"\\.\pipe\com.francois.desktop-Antoine Gimenez"
        );
        assert_eq!(
            pipe_name("com.francois.dev", "gnzan"),
            r"\\.\pipe\com.francois.dev-gnzan"
        );
    }

    #[test]
    fn socket_path_prefers_the_runtime_dir_else_the_home_francois_dir() {
        assert_eq!(
            socket_path(
                "com.francois.desktop",
                Some(Path::new("/run/user/1000")),
                Path::new("/home/u")
            ),
            Path::new("/run/user/1000/com.francois.desktop.sock")
        );
        assert_eq!(
            socket_path("com.francois.dev", None, Path::new("/home/u")),
            Path::new("/home/u/.francois/com.francois.dev.sock")
        );
    }
}
