//! One ACP connection: a supervised child (or, in tests, any frame source), a
//! writer, and the correlation of OUR requests with their responses.
//!
//! The reader thread never blocks on the application: agent requests and
//! notifications are handed to `receive` and answered later through `reply`,
//! because a permission, a question or a cancel can take as long as the user
//! does. A request of ours may carry no deadline at all — `session/prompt`
//! lasts as long as the model's turn — while the handshake calls keep one.
use super::protocol::{self, Envelope, RequestId};
use crate::ipc::{AppError, ErrorCode};
use crate::process_util::OwnedChild;
use serde_json::Value;
use std::collections::HashMap;
use std::io::Write;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

type Response = Result<Value, AppError>;

/// What the reader hands upward. `Closed` is sent exactly once.
#[derive(Debug)]
pub(crate) enum Inbound {
    Request {
        id: RequestId,
        method: String,
        params: Value,
    },
    Notification {
        method: String,
        params: Value,
    },
    Closed(AppError),
}

pub(crate) type Receiver = Arc<dyn Fn(Inbound) + Send + Sync>;

/// A request written and not yet answered.
pub(crate) struct Sent {
    id: RequestId,
    method: String,
    receiver: mpsc::Receiver<Response>,
}
/// The frame source: `Ok(None)` is a clean end of stream.
pub(crate) type Frames = Box<dyn FnMut() -> Result<Option<String>, AppError> + Send>;

pub(crate) struct Transport {
    owner: Option<Arc<OwnedChild>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    pending: Mutex<HashMap<RequestId, mpsc::SyncSender<Response>>>,
    next: AtomicI64,
    closed: AtomicBool,
    receive: Receiver,
    agent: &'static str,
}

pub(crate) fn unavailable(agent: &str) -> AppError {
    AppError::new(
        ErrorCode::RuntimeUnavailable,
        format!("The {agent} connection is unavailable"),
    )
}

/// What a spawn needs, resolved by the runtime from the profile and the turn.
pub(crate) struct Launch<'a> {
    pub program: &'a str,
    pub args: &'a [String],
    pub cwd: &'a str,
    pub environment: &'a [(String, String)],
    pub agent: &'static str,
    pub install_hint: &'static str,
}

impl Transport {
    pub(crate) fn spawn(launch: Launch<'_>, receive: Receiver) -> Result<Arc<Self>, AppError> {
        let mut command = crate::process_util::spawn(launch.program);
        if !launch.cwd.is_empty() {
            command = command.current_dir(launch.cwd);
        }
        let child = command
            .args(launch.args)
            .envs(launch.environment.iter().cloned())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .start_owned()
            .map_err(|error| {
                AppError::new(
                    ErrorCode::SpawnFailed,
                    if error.kind() == std::io::ErrorKind::NotFound {
                        launch.install_hint.to_string()
                    } else {
                        format!("Could not start {}: {error}", launch.agent)
                    },
                )
            })?;
        let child = Arc::new(child);
        let unavailable = || unavailable(launch.agent);
        let stdin = child.take_stdin().ok_or_else(unavailable)?;
        let mut frames = child.take_frames().ok_or_else(unavailable)?;
        Ok(Self::start(
            Some(child),
            Box::new(stdin),
            Box::new(move || frames.read_frame()),
            launch.agent,
            receive,
        ))
    }

    /// The connection over any writer and frame source — the seam the fake
    /// agent of the tests plugs into.
    pub(crate) fn start(
        owner: Option<Arc<OwnedChild>>,
        writer: Box<dyn Write + Send>,
        mut frames: Frames,
        agent: &'static str,
        receive: Receiver,
    ) -> Arc<Self> {
        let connection = Arc::new(Self {
            owner,
            writer: Mutex::new(Some(writer)),
            pending: Mutex::new(HashMap::new()),
            next: AtomicI64::new(0),
            closed: AtomicBool::new(false),
            receive,
            agent,
        });
        let weak = Arc::downgrade(&connection);
        std::thread::spawn(move || loop {
            let frame = frames();
            let Some(connection) = weak.upgrade() else {
                break;
            };
            if connection.closed.load(Ordering::SeqCst) {
                break;
            }
            match frame {
                Ok(Some(frame)) => {
                    // Non-protocol output (a banner, a progress line) is noise,
                    // not a broken connection.
                    if let Some(envelope) = protocol::decode(&frame) {
                        connection.ingest(envelope);
                    }
                }
                Ok(None) => {
                    let error = connection.exited(unavailable(connection.agent));
                    connection.fail(error);
                    break;
                }
                Err(error) => {
                    let error = connection.exited(error);
                    connection.fail(error);
                    break;
                }
            }
        });
        connection
    }

    fn ingest(&self, envelope: Envelope) {
        let (id, response) = match envelope {
            Envelope::Success { id, result } => (id, Ok(result)),
            Envelope::Failure { id, code, message } => (
                id,
                Err(AppError::new(
                    if code == protocol::METHOD_NOT_FOUND {
                        ErrorCode::RuntimeUnsupported
                    } else {
                        ErrorCode::RuntimeProtocolError
                    },
                    format!("{} rejected the request: {message}", self.agent),
                )),
            ),
            Envelope::Request { id, method, params } => {
                return (self.receive)(Inbound::Request { id, method, params })
            }
            Envelope::Notification { method, params } => {
                return (self.receive)(Inbound::Notification { method, params })
            }
        };
        // An orphan (an id we never sent, or one already answered) has no
        // authority and is dropped.
        if let Some(sender) = self.pending.lock().unwrap().remove(&id) {
            let _ = sender.send(response);
        }
    }

    pub(crate) fn write(&self, value: &Value) -> Result<(), AppError> {
        let mut writer = self.writer.lock().unwrap();
        if self.closed.load(Ordering::SeqCst) {
            return Err(unavailable(self.agent));
        }
        let writer = writer.as_mut().ok_or_else(|| unavailable(self.agent))?;
        let mut line = serde_json::to_vec(value).map_err(|_| unavailable(self.agent))?;
        line.push(b'\n');
        writer
            .write_all(&line)
            .and_then(|_| writer.flush())
            .map_err(|_| unavailable(self.agent))
    }

    /// Our request, answered by the agent. `deadline: None` waits until the
    /// response or the connection's end — never a timeout for a model turn. A
    /// missed deadline closes the connection: its state is unknown after it.
    pub(crate) fn call(&self, method: &str, params: Value, deadline: Option<Instant>) -> Response {
        let sent = self.send(method, params)?;
        self.wait(sent, deadline)
    }

    /// Write our request and return without waiting — so the caller can act
    /// between "the agent has it" and "the agent answered" (a Stop that raced
    /// the prompt's write is re-sent once the prompt is in flight).
    pub(crate) fn send(&self, method: &str, params: Value) -> Result<Sent, AppError> {
        let id = RequestId::Integer(self.next.fetch_add(1, Ordering::SeqCst) + 1);
        let (sender, receiver) = mpsc::sync_channel(1);
        {
            let mut pending = self.pending.lock().unwrap();
            if self.closed.load(Ordering::SeqCst) {
                return Err(unavailable(self.agent));
            }
            pending.insert(id.clone(), sender);
        }
        if let Err(error) = self.write(&protocol::request(&id, method, params)) {
            self.pending.lock().unwrap().remove(&id);
            self.fail(error.clone());
            return Err(error);
        }
        Ok(Sent {
            id,
            method: method.to_string(),
            receiver,
        })
    }

    pub(crate) fn wait(&self, sent: Sent, deadline: Option<Instant>) -> Response {
        let response = match deadline {
            Some(deadline) => sent
                .receiver
                .recv_timeout(deadline.saturating_duration_since(Instant::now())),
            None => sent
                .receiver
                .recv()
                .map_err(|_| mpsc::RecvTimeoutError::Disconnected),
        };
        self.pending.lock().unwrap().remove(&sent.id);
        match response {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let error = AppError::new(
                    ErrorCode::RuntimeUnavailable,
                    format!("{} did not answer `{}` in time", self.agent, sent.method),
                );
                self.fail(error.clone());
                Err(error)
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(unavailable(self.agent)),
        }
    }

    pub(crate) fn notify(&self, method: &str, params: Value) -> Result<(), AppError> {
        self.write(&protocol::notification(method, params))
    }

    pub(crate) fn reply(&self, id: &RequestId, result: Value) -> Result<(), AppError> {
        self.write(&protocol::response(id, result))
    }

    pub(crate) fn reply_error(&self, id: &RequestId, code: i64, message: &str) {
        let _ = self.write(&protocol::error_response(id, code, message));
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    /// The connection died: `Closed` goes upward FIRST, then the waiters are
    /// released — so the runtime always learns of the death from `Closed`
    /// (one terminal event, `ConnectionClosed`), never by racing a waiter.
    fn fail(&self, error: AppError) {
        if self.shut() {
            (self.receive)(Inbound::Closed(error.clone()));
            self.release(&error);
        }
    }

    /// Mark closed, terminate the owned tree (`grok.cmd` is a shell + node +
    /// exe; termination also releases a blocked pipe write) and drop stdin.
    fn shut(&self) -> bool {
        if self.closed.swap(true, Ordering::SeqCst) {
            return false;
        }
        if let Some(owner) = &self.owner {
            let _ = owner.terminate();
        }
        self.writer.lock().unwrap().take();
        true
    }

    /// Waiters are released with the real cause: a prompt in flight when the
    /// agent dies is how the turn learns why it failed.
    fn release(&self, cause: &AppError) {
        for (_, sender) in self.pending.lock().unwrap().drain() {
            let _ = sender.send(Err(cause.clone()));
        }
    }

    /// Deliberate shutdown: no `Closed` is reported upward.
    pub(crate) fn close(&self) {
        if self.shut() {
            self.release(&unavailable(self.agent));
        }
    }

    fn exited(&self, error: AppError) -> AppError {
        let Some(said) = self
            .owner
            .as_ref()
            .and_then(|owner| owner.exit_diagnostic(Duration::from_secs(2)))
        else {
            return error;
        };
        let mut said = said.trim().to_string();
        said.truncate(said.floor_char_boundary(500));
        AppError::new(
            ErrorCode::RuntimeUnavailable,
            format!("{} exited unexpectedly: {said}", self.agent),
        )
    }
}

impl Drop for Transport {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::json;

    /// A writer whose lines land in a channel, and a frame source fed by one.
    pub(crate) fn pipe() -> (
        Box<dyn Write + Send>,
        mpsc::Receiver<Value>,
        Frames,
        mpsc::Sender<Option<String>>,
    ) {
        struct Lines(mpsc::Sender<Value>, Vec<u8>);
        impl Write for Lines {
            fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
                self.1.extend_from_slice(buf);
                while let Some(i) = self.1.iter().position(|b| *b == b'\n') {
                    let line: Vec<u8> = self.1.drain(..=i).collect();
                    let _ = self.0.send(serde_json::from_slice(&line).unwrap());
                }
                Ok(buf.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let (out_tx, out_rx) = mpsc::channel();
        let (in_tx, in_rx) = mpsc::channel::<Option<String>>();
        let frames: Frames = Box::new(move || Ok(in_rx.recv().unwrap_or(None)));
        (Box::new(Lines(out_tx, Vec::new())), out_rx, frames, in_tx)
    }

    fn connection() -> (
        Arc<Transport>,
        mpsc::Receiver<Value>,
        mpsc::Sender<Option<String>>,
        mpsc::Receiver<String>,
    ) {
        let (writer, written, frames, feed) = pipe();
        let (seen_tx, seen) = mpsc::channel();
        let seen_tx = Mutex::new(seen_tx);
        let receive: Receiver = Arc::new(move |inbound| {
            let label = match inbound {
                Inbound::Request { method, .. } => format!("request {method}"),
                Inbound::Notification { method, .. } => format!("notification {method}"),
                Inbound::Closed(_) => "closed".into(),
            };
            let _ = seen_tx.lock().unwrap().send(label);
        });
        (
            Transport::start(None, writer, frames, "Agent", receive),
            written,
            feed,
            seen,
        )
    }

    #[test]
    fn a_call_is_answered_by_its_own_id_and_orphans_are_dropped() {
        let (transport, written, feed, _) = connection();
        let t = transport.clone();
        let call = std::thread::spawn(move || t.call("initialize", json!({}), None));
        let sent = written.recv().unwrap();
        assert_eq!(sent["method"], "initialize");
        let id = sent["id"].clone();
        feed.send(Some(
            r#"{"jsonrpc":"2.0","id":"skills-reload","result":1}"#.into(),
        ))
        .unwrap();
        feed.send(Some(format!(r#"{{"result":{{"ok":1}},"id":{id}}}"#)))
            .unwrap();
        assert_eq!(call.join().unwrap().unwrap(), json!({"ok": 1}));
    }

    #[test]
    fn agent_requests_and_notifications_go_upward_without_blocking_the_reader() {
        let (transport, _written, feed, seen) = connection();
        feed.send(Some(
            r#"{"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{}}"#.into(),
        ))
        .unwrap();
        feed.send(Some("not json".into())).unwrap();
        feed.send(Some(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{}}"#.into(),
        ))
        .unwrap();
        assert_eq!(seen.recv().unwrap(), "request session/request_permission");
        assert_eq!(seen.recv().unwrap(), "notification session/update");
        drop(transport);
    }

    #[test]
    fn an_error_response_fails_only_its_call() {
        let (transport, written, feed, _) = connection();
        let t = transport.clone();
        let call = std::thread::spawn(move || t.call("session/new", json!({}), None));
        let id = written.recv().unwrap()["id"].clone();
        feed.send(Some(format!(
            r#"{{"jsonrpc":"2.0","id":{id},"error":{{"code":-32000,"message":"Authentication required"}}}}"#
        )))
        .unwrap();
        let error = call.join().unwrap().unwrap_err();
        assert!(
            error.message.contains("Authentication required"),
            "{}",
            error.message
        );
        assert!(!transport.is_closed());
    }

    #[test]
    fn end_of_stream_releases_waiters_and_reports_closed_once() {
        let (transport, written, feed, seen) = connection();
        let t = transport.clone();
        let call = std::thread::spawn(move || t.call("session/prompt", json!({}), None));
        written.recv().unwrap();
        feed.send(None).unwrap();
        assert!(call.join().unwrap().is_err());
        assert_eq!(seen.recv().unwrap(), "closed");
        assert!(transport.is_closed());
        assert!(transport.write(&json!({"never": "written"})).is_err());
    }

    #[test]
    fn a_missed_deadline_closes_the_connection() {
        let (transport, _written, _feed, _seen) = connection();
        assert!(transport
            .call("initialize", json!({}), Some(Instant::now()))
            .is_err());
        assert!(transport.is_closed());
    }
}
