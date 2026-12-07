//! A child process waited for with a deadline (Linux): woken by its exit, never looked at on a timer. A thread of its
//! own blocks in `waitid(WNOWAIT)`, which says the child exited without reaping it, so the `Child` still reaps it and
//! reads its status as std does; the caller decides what a deadline passed means (usually: kill it).

use std::io;
use std::process::{Child, ExitStatus};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Instant;

/// The child's exit status once it exits, or None if it still runs at `deadline`.
pub fn wait_until(child: &mut Child, deadline: Instant) -> io::Result<Option<ExitStatus>> {
    if let Some(status) = child.try_wait()? {
        return Ok(Some(status));
    }
    let pid = child.id() as libc::id_t;
    let (exited, exit) = mpsc::channel::<()>();
    std::thread::Builder::new()
        .name("child-exit".into())
        .spawn(move || {
            // SAFETY: an out struct zeroed as waitid wants it.
            let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
            loop {
                // SAFETY: waits for this process's own child, leaving it to be reaped by its `Child`.
                let waited = unsafe {
                    libc::waitid(libc::P_PID, pid, &mut info, libc::WEXITED | libc::WNOWAIT)
                };
                if waited == 0 || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                    break;
                }
            }
            // The caller may have stopped waiting (its deadline passed): nobody to tell then.
            let _ = exited.send(());
        })?;
    match exit.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        Ok(()) | Err(RecvTimeoutError::Disconnected) => child.try_wait(),
        Err(RecvTimeoutError::Timeout) => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::time::Duration;

    #[test]
    fn a_child_that_exits_is_seen_at_once_and_one_that_runs_on_is_left_at_the_deadline() {
        let mut quick = Command::new("sh").args(["-c", "exit 3"]).spawn().unwrap();
        let status = wait_until(&mut quick, Instant::now() + Duration::from_secs(10))
            .unwrap()
            .expect("it exited");
        assert_eq!(status.code(), Some(3));
        let mut slow = Command::new("sleep").arg("30").spawn().unwrap();
        let started = Instant::now();
        assert!(
            wait_until(&mut slow, started + Duration::from_millis(50))
                .unwrap()
                .is_none()
        );
        // Still the Child's to reap: killed and waited for as before.
        slow.kill().unwrap();
        assert!(slow.wait().is_ok());
        assert!(started.elapsed() < Duration::from_secs(10));
    }
}
