//! The unix-socket half of the CLI transport (macOS / Linux). Thin on purpose:
//! everything protocol-shaped is in `transport.rs`.

use super::transport::{socket_path, Bind, IDLE_TIMEOUT};
use std::io;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};

pub(crate) struct Listener(UnixListener);

impl Listener {
    pub fn accept(&mut self) -> io::Result<UnixStream> {
        let (stream, _) = self.0.accept()?;
        // FR-6: nothing sent for 2 s drops the connection (a timed-out read
        // surfaces as an error and `handle_connection` just closes).
        stream.set_read_timeout(Some(IDLE_TIMEOUT))?;
        stream.set_write_timeout(Some(IDLE_TIMEOUT))?;
        Ok(stream)
    }
}

/// `$XDG_RUNTIME_DIR` only when it exists, is mine and is writable (FR-1).
fn usable_runtime_dir() -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR")?);
    let meta = std::fs::metadata(&dir).ok()?;
    // SAFETY: geteuid has no preconditions and cannot fail.
    let me = unsafe { libc::geteuid() };
    if !meta.is_dir() || meta.uid() != me {
        return None;
    }
    let c = std::ffi::CString::new(dir.as_os_str().as_encoded_bytes()).ok()?;
    // SAFETY: `c` is a valid NUL-terminated path for the duration of the call.
    (unsafe { libc::access(c.as_ptr(), libc::W_OK) } == 0).then_some(dir)
}

pub(crate) fn default_address(app_id: &str) -> io::Result<String> {
    let home = dirs::home_dir().ok_or_else(|| io::Error::other("no home directory"))?;
    let runtime = usable_runtime_dir();
    let path = socket_path(app_id, runtime.as_deref(), &home);
    if runtime.is_none() {
        let dir = home.join(".francois");
        if !dir.is_dir() {
            std::fs::create_dir_all(&dir)?;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(path.to_string_lossy().into_owned())
}

/// FR-3: connect first. A live owner -> no server (and we never unlink its
/// file); a refused connect is a stale file -> unlink and bind; a missing file
/// -> bind.
pub(crate) fn bind(address: &str) -> io::Result<Bind> {
    let path = Path::new(address);
    match UnixStream::connect(path) {
        Ok(_) => return Ok(Bind::AlreadyServed),
        Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => {
            std::fs::remove_file(path)?;
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    let listener = UnixListener::bind(path)?;
    // FR-2. The parent directory is 0700 (runtime dir / ~/.francois), so the
    // window between bind and chmod is not reachable by another user.
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(Bind::Bound(Listener(listener)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn a_second_bind_is_refused_and_leaves_the_socket_in_place() {
        let dir = std::env::temp_dir().join(format!("fr-cli-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let addr = dir.join("t.sock").to_string_lossy().into_owned();
        let Bind::Bound(mut l) = bind(&addr).unwrap() else {
            panic!("first bind must win");
        };
        let accepter = std::thread::spawn(move || {
            let _ = l.accept();
            let _ = l.accept();
        });
        assert!(matches!(bind(&addr).unwrap(), Bind::AlreadyServed));
        assert!(Path::new(&addr).exists(), "a refused bind never unlinks");
        let mode = std::fs::metadata(&addr).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let mut c = UnixStream::connect(&addr).unwrap();
        c.write_all(b"x").unwrap();
        let mut b = [0u8; 1];
        let _ = c.read(&mut b);
        drop(accepter);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_stale_socket_file_is_replaced() {
        let dir = std::env::temp_dir().join(format!("fr-cli-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let addr = dir.join("t.sock").to_string_lossy().into_owned();
        drop(UnixListener::bind(&addr).unwrap()); // leaves the file, nobody listening
        assert!(matches!(bind(&addr).unwrap(), Bind::Bound(_)));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
