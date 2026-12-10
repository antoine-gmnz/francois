//! The named-pipe half of the CLI transport (Windows).
//!
//! Every pipe instance is created `FILE_FLAG_OVERLAPPED`. That is the idle
//! timeout (FR-6): a blocking `ReadFile` on a pipe has no timeout, so each read
//! and write is issued overlapped, waited on for at most `IDLE_TIMEOUT`, and on
//! expiry cancelled with `CancelIoEx` and reported as `TimedOut` — the same
//! shape `set_read_timeout` gives the unix side.
//!
//! The pipe is private to the current user: an explicit DACL with a single ACE
//! for the user's SID (FR-2), `PIPE_REJECT_REMOTE_CLIENTS`, and the first
//! instance carries `FILE_FLAG_FIRST_PIPE_INSTANCE` (FR-3).

use super::transport::{pipe_name, Bind, IDLE_TIMEOUT};
use std::ffi::c_void;
use std::io;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS,
    ERROR_BROKEN_PIPE, ERROR_IO_PENDING, ERROR_NO_DATA, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED,
    ERROR_PIPE_NOT_CONNECTED, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, TokenUser, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
};
use windows_sys::Win32::Storage::FileSystem::{
    ReadFile, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
    PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, GetCurrentProcess, OpenProcessToken, ResetEvent, WaitForSingleObject, INFINITE,
};
use windows_sys::Win32::System::WindowsProgramming::GetUserNameW;
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

/// Owned kernel handle.
struct Handle(HANDLE);
// SAFETY: a kernel handle is a process-wide token, usable from any thread.
unsafe impl Send for Handle {}
impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: we own the handle and close it exactly once.
        unsafe { CloseHandle(self.0) };
    }
}

fn last_error() -> io::Error {
    io::Error::last_os_error()
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn new_event() -> io::Result<Handle> {
    // SAFETY: plain call; null attributes / name; manual-reset, non-signalled.
    let h = unsafe { CreateEventW(null(), 1, 0, null()) };
    if h.is_null() {
        Err(last_error())
    } else {
        Ok(Handle(h))
    }
}

/// `GetUserNameW`, verbatim — what libuv (and so Node's `os.userInfo()`) uses.
fn username() -> io::Result<String> {
    let mut buf = [0u16; 257];
    let mut len = buf.len() as u32;
    // SAFETY: `buf` holds `len` u16s.
    if unsafe { GetUserNameW(buf.as_mut_ptr(), &mut len) } == 0 {
        return Err(last_error());
    }
    Ok(String::from_utf16_lossy(
        &buf[..(len as usize).saturating_sub(1)],
    ))
}

pub(crate) fn default_address(app_id: &str) -> io::Result<String> {
    Ok(pipe_name(app_id, &username()?))
}

/// The current user's SID as a string (`S-1-5-21-…`).
fn user_sid_string() -> io::Result<String> {
    let mut token: HANDLE = null_mut();
    // SAFETY: out-pointer to a local.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(last_error());
    }
    let token = Handle(token);
    let mut len = 0u32;
    // SAFETY: size query — a null buffer of length 0 is the documented probe.
    unsafe { GetTokenInformation(token.0, TokenUser, null_mut(), 0, &mut len) };
    if len == 0 {
        return Err(last_error());
    }
    // u64 words: TOKEN_USER holds a pointer, so the buffer must be 8-aligned.
    let mut buf = vec![0u64; (len as usize).div_ceil(8)];
    // SAFETY: `buf` is at least `len` bytes.
    if unsafe { GetTokenInformation(token.0, TokenUser, buf.as_mut_ptr().cast(), len, &mut len) }
        == 0
    {
        return Err(last_error());
    }
    // SAFETY: the call above filled a TOKEN_USER at the start of `buf`.
    let sid = unsafe { (*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid };
    let mut out: *mut u16 = null_mut();
    // SAFETY: `sid` is valid for the lifetime of `buf`; `out` is LocalAlloc'd.
    if unsafe { ConvertSidToStringSidW(sid, &mut out) } == 0 {
        return Err(last_error());
    }
    // SAFETY: `out` is a NUL-terminated wide string until we LocalFree it.
    let s = unsafe {
        let mut n = 0;
        while *out.add(n) != 0 {
            n += 1;
        }
        let s = String::from_utf16_lossy(std::slice::from_raw_parts(out, n));
        LocalFree(out.cast());
        s
    };
    Ok(s)
}

/// A security descriptor granting `GENERIC_ALL` to the current user's SID and
/// nobody else (protected DACL: nothing inherited).
struct SecurityDescriptor(*mut c_void);
// SAFETY: immutable after construction.
unsafe impl Send for SecurityDescriptor {}
impl SecurityDescriptor {
    fn current_user() -> io::Result<Self> {
        let sddl = wide(&format!("D:P(A;;GA;;;{})", user_sid_string()?));
        let mut psd: *mut c_void = null_mut();
        // SAFETY: `sddl` is NUL-terminated; `psd` receives a LocalAlloc'd block.
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut psd,
                null_mut(),
            )
        };
        if ok == 0 {
            return Err(last_error());
        }
        Ok(Self(psd))
    }
}
impl Drop for SecurityDescriptor {
    fn drop(&mut self) {
        // SAFETY: allocated by the Convert… call, freed once.
        unsafe { LocalFree(self.0) };
    }
}

pub(crate) struct Listener {
    name: Vec<u16>,
    sd: SecurityDescriptor,
    /// Idle instances clients can connect to: the one `accept` waits on, and a
    /// standby behind it (a client may connect to an instance before anyone has
    /// called `ConnectNamedPipe` on it). One is always there between accepts, so
    /// a client never sees `ERROR_FILE_NOT_FOUND` (which the CLI reads as "app not
    /// running"), and two near-simultaneous clients do not meet `ERROR_PIPE_BUSY`.
    idle: std::collections::VecDeque<Handle>,
    event: Handle,
}

fn create_instance(name: &[u16], sd: &SecurityDescriptor, first: bool) -> io::Result<Handle> {
    let attrs = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: sd.0,
        bInheritHandle: 0,
    };
    let open_mode = PIPE_ACCESS_DUPLEX
        | FILE_FLAG_OVERLAPPED
        | if first {
            FILE_FLAG_FIRST_PIPE_INSTANCE
        } else {
            0
        };
    // SAFETY: `name` is NUL-terminated and `attrs` outlives the call.
    let h = unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            open_mode,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            64 * 1024,
            64 * 1024,
            0,
            &attrs,
        )
    };
    if h == INVALID_HANDLE_VALUE {
        Err(last_error())
    } else {
        Ok(Handle(h))
    }
}

/// FR-3: the first instance is created with `FILE_FLAG_FIRST_PIPE_INSTANCE`;
/// the name already existing means another instance owns the address.
pub(crate) fn bind(address: &str) -> io::Result<Bind> {
    let name = wide(address);
    let sd = SecurityDescriptor::current_user()?;
    match create_instance(&name, &sd, true) {
        Ok(first) => {
            let mut l = Listener {
                name,
                sd,
                idle: [first].into(),
                event: new_event()?,
            };
            l.fill(2); // a standby from the start, before the accept thread runs
            Ok(Bind::Bound(l))
        }
        Err(e)
            if matches!(
                e.raw_os_error().map(|c| c as u32),
                Some(ERROR_ACCESS_DENIED | ERROR_ALREADY_EXISTS | ERROR_PIPE_BUSY)
            ) =>
        {
            Ok(Bind::AlreadyServed)
        }
        Err(e) => Err(e),
    }
}

/// Run one overlapped call to completion, or cancel it after `timeout_ms`.
/// `start` issues the I/O with the given OVERLAPPED and returns whether it
/// failed outright (with the last error left in place).
fn overlapped(
    pipe: HANDLE,
    event: HANDLE,
    timeout_ms: u32,
    start: impl FnOnce(*mut OVERLAPPED) -> bool,
) -> io::Result<usize> {
    // SAFETY: an all-zero OVERLAPPED is the documented initial state.
    let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
    ov.hEvent = event;
    // SAFETY: `event` is a live event handle.
    unsafe { ResetEvent(event) };
    if start(&mut ov) {
        // SAFETY: reads the thread's last error.
        let code = unsafe { GetLastError() };
        if code != ERROR_IO_PENDING {
            return Err(io::Error::from_raw_os_error(code as i32));
        }
    }
    let mut n = 0u32;
    // SAFETY: `ov` stays alive and unmoved until the operation has completed:
    // either the wait returns, or we cancel and then block on the result.
    unsafe {
        if WaitForSingleObject(event, timeout_ms) != WAIT_OBJECT_0 {
            CancelIoEx(pipe, &ov);
            // bWait = TRUE: after a cancel this returns promptly, and it is what
            // guarantees the kernel is done with `ov` before we return.
            if GetOverlappedResult(pipe, &ov, &mut n, 1) == 0 {
                return Err(io::ErrorKind::TimedOut.into());
            }
            return Ok(n as usize); // it finished just before the cancel landed
        }
        if GetOverlappedResult(pipe, &ov, &mut n, 0) == 0 {
            return Err(last_error());
        }
    }
    Ok(n as usize)
}

impl Listener {
    fn fill(&mut self, n: usize) {
        while self.idle.len() < n {
            match create_instance(&self.name, &self.sd, false) {
                Ok(h) => self.idle.push_back(h),
                Err(e) => {
                    eprintln!("francois: cli could not open a pipe instance: {e}");
                    break;
                }
            }
        }
    }

    /// Wait for a client on the oldest idle instance and hand it back connected.
    pub fn accept(&mut self) -> io::Result<Conn> {
        let pipe = match self.idle.pop_front() {
            Some(p) => p,
            None => create_instance(&self.name, &self.sd, false)?,
        };
        self.fill(1); // a standby exists while we wait on `pipe`
        let r = overlapped(pipe.0, self.event.0, INFINITE, |ov| {
            // SAFETY: `pipe` is a live overlapped server instance; `ov` is valid.
            // Always "fails": IO_PENDING (wait) or PIPE_CONNECTED (a client got in
            // between create and connect — success, handled below).
            unsafe { ConnectNamedPipe(pipe.0, ov) == 0 }
        });
        match r {
            Ok(_) => {}
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_CONNECTED as i32) => {}
            Err(e) => return Err(e),
        }
        // Top the idle set back up BEFORE the connected one is handed off. Failing
        // here is not fatal to this connection; the next `accept` retries.
        self.fill(2);
        Ok(Conn {
            pipe,
            event: new_event()?,
        })
    }
}

pub(crate) struct Conn {
    pipe: Handle,
    event: Handle,
}

fn idle_ms() -> u32 {
    IDLE_TIMEOUT.as_millis() as u32
}

impl io::Read for Conn {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let len = buf.len().min(u32::MAX as usize) as u32;
        let r = overlapped(self.pipe.0, self.event.0, idle_ms(), |ov| {
            // SAFETY: `buf` is valid for `len` bytes and outlives the wait.
            unsafe { ReadFile(self.pipe.0, buf.as_mut_ptr().cast(), len, null_mut(), ov) == 0 }
        });
        match r {
            // The peer went away: that is end-of-stream, not a failure.
            Err(e)
                if matches!(
                    e.raw_os_error().map(|c| c as u32),
                    Some(ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED | ERROR_NO_DATA)
                ) =>
            {
                Ok(0)
            }
            other => other,
        }
    }
}

impl io::Write for Conn {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let len = buf.len().min(u32::MAX as usize) as u32;
        overlapped(self.pipe.0, self.event.0, idle_ms(), |ov| {
            // SAFETY: `buf` is valid for `len` bytes and outlives the wait.
            unsafe { WriteFile(self.pipe.0, buf.as_ptr().cast(), len, null_mut(), ov) == 0 }
        })
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::testutil::FakeHost;
    use crate::cli::transport::serve;
    use crate::cli::Host;
    use std::fs::OpenOptions;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::sync::Arc;
    use std::time::Instant;

    fn test_address() -> String {
        format!(r"\\.\pipe\francois-test-{}", uuid::Uuid::new_v4())
    }

    fn serve_on(address: &str) {
        let Bind::Bound(l) = bind(address).unwrap() else {
            panic!("fresh pipe name must bind");
        };
        let host: Arc<dyn Host> = Arc::new(FakeHost {
            rows: vec![FakeHost::row("s1", "api", "C:\\work\\api")],
            ..Default::default()
        });
        std::thread::spawn(move || serve(l, host));
    }

    fn client(address: &str) -> std::fs::File {
        OpenOptions::new()
            .read(true)
            .write(true)
            .open(address)
            .unwrap()
    }

    #[test]
    fn the_address_ends_with_the_os_username() {
        let a = default_address("com.francois.dev").unwrap();
        assert!(a.starts_with(r"\\.\pipe\com.francois.dev-"), "{a}");
        assert!(a.len() > r"\\.\pipe\com.francois.dev-".len());
    }

    #[test]
    fn version_round_trips_over_a_real_pipe_and_several_clients_in_a_row_work() {
        let addr = test_address();
        serve_on(&addr);
        for _ in 0..3 {
            let mut c = client(&addr);
            c.write_all(b"{\"protocol\":1}\n{\"id\":1,\"method\":\"version\"}\n")
                .unwrap();
            let mut line = String::new();
            BufReader::new(c).read_line(&mut line).unwrap();
            let v: serde_json::Value = serde_json::from_str(&line).unwrap();
            assert_eq!(v["result"]["app"], "9.9.9");
        }
    }

    #[test]
    fn sessions_list_round_trips_over_a_real_pipe() {
        let addr = test_address();
        serve_on(&addr);
        let mut c = client(&addr);
        c.write_all(b"{\"protocol\":1}\n{\"id\":1,\"method\":\"sessions.list\"}\n")
            .unwrap();
        let mut line = String::new();
        BufReader::new(c).read_line(&mut line).unwrap();
        let v: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["result"]["sessions"][0]["id"], "s1");
    }

    #[test]
    fn a_second_bind_of_the_same_name_is_refused_and_the_first_keeps_serving() {
        let addr = test_address();
        serve_on(&addr);
        assert!(matches!(bind(&addr).unwrap(), Bind::AlreadyServed));
        let mut c = client(&addr);
        c.write_all(b"{\"protocol\":1}\n{\"id\":1,\"method\":\"version\"}\n")
            .unwrap();
        let mut line = String::new();
        BufReader::new(c).read_line(&mut line).unwrap();
        assert!(line.contains("\"protocol\":1"));
    }

    #[test]
    fn a_silent_client_is_dropped_after_about_two_seconds() {
        let addr = test_address();
        serve_on(&addr);
        let mut c = client(&addr);
        let t = Instant::now();
        let mut b = [0u8; 16];
        // The server closes without answering: end of stream (or a broken pipe).
        let n = c.read(&mut b).unwrap_or(0);
        assert_eq!(n, 0);
        let waited = t.elapsed();
        assert!(waited.as_millis() >= 1500, "{waited:?}");
        assert!(waited.as_secs() < 5, "{waited:?}");
    }

    #[test]
    fn a_slow_client_does_not_block_a_fast_one() {
        let addr = test_address();
        serve_on(&addr);
        let _idle = client(&addr);
        let mut c = client(&addr);
        c.write_all(b"{\"protocol\":1}\n{\"id\":1,\"method\":\"version\"}\n")
            .unwrap();
        let t = Instant::now();
        let mut line = String::new();
        BufReader::new(c).read_line(&mut line).unwrap();
        assert!(t.elapsed().as_millis() < 1000);
    }
}
