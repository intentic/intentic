/* WAITING FOR A TIME TO PASS OR FOR CTRL+C, whichever comes first, for `ic sandbox code --lan`'s door.

Nothing here looks at the clock on a timer: the waiting thread sleeps inside the operating system until the time is up or
the signal has woken it. On unix the signal handler writes one byte to a pipe (all a handler may safely do) and the wait is a
`poll` on the pipe's other end with the time as its timeout. On Windows the console's handler runs on a thread of its own
and sends on a channel the wait receives from with a timeout. Ctrl+C (and a termination, on unix) then end the command with
success rather than with the signal's own status. */

pub use imp::{arm, wait};

#[cfg(unix)]
mod imp {
    use std::sync::atomic::{AtomicI32, Ordering};
    use std::time::{Duration, Instant};

    static WRITE_END: AtomicI32 = AtomicI32::new(-1);
    static READ_END: AtomicI32 = AtomicI32::new(-1);

    extern "C" fn on_signal(_: libc::c_int) {
        let end = WRITE_END.load(Ordering::Relaxed);
        if end >= 0 {
            let byte = 1u8;
            // SAFETY: write(2) is async-signal-safe, and the pipe does not block, so a full one loses a byte, not the handler.
            unsafe {
                libc::write(end, (&byte as *const u8).cast(), 1);
            }
        }
    }

    /// Catches SIGINT and SIGTERM from here on. Without a pipe (the system had none to give) the signals keep their
    /// own way of ending the process.
    pub fn arm() {
        let mut ends = [-1i32; 2];
        // SAFETY: pipe fills the two descriptors it is given; the flags are set on the write end this call just made.
        unsafe {
            if libc::pipe(ends.as_mut_ptr()) != 0 {
                return;
            }
            libc::fcntl(ends[1], libc::F_SETFL, libc::O_NONBLOCK);
            READ_END.store(ends[0], Ordering::Relaxed);
            WRITE_END.store(ends[1], Ordering::Relaxed);
            let handler = on_signal as extern "C" fn(libc::c_int) as usize as libc::sighandler_t;
            libc::signal(libc::SIGINT, handler);
            libc::signal(libc::SIGTERM, handler);
        }
    }

    /// Whether Ctrl+C came within `timeout` (false: the time passed).
    pub fn wait(timeout: Duration) -> bool {
        wait_on(READ_END.load(Ordering::Relaxed), timeout)
    }

    /// Whether `descriptor` became readable within `timeout`. A signal landing meanwhile cuts a poll short, and the wait
    /// goes on for what is left.
    pub fn wait_on(descriptor: i32, timeout: Duration) -> bool {
        let until = Instant::now() + timeout;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            let millis = i32::try_from(left.as_millis().saturating_add(1)).unwrap_or(i32::MAX);
            let mut ready = libc::pollfd {
                fd: descriptor,
                events: libc::POLLIN,
                revents: 0,
            };
            // SAFETY: one pollfd, alive for the call.
            let count =
                unsafe { libc::poll(&mut ready, 1, if left.is_zero() { 0 } else { millis }) };
            if count > 0 {
                return true;
            }
            let cut_short = count < 0
                && std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted;
            if !cut_short {
                return false;
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_wait_ends_at_its_time_or_when_the_pipe_is_written() {
            let mut ends = [-1i32; 2];
            // SAFETY: as in arm.
            unsafe {
                assert_eq!(libc::pipe(ends.as_mut_ptr()), 0);
            }
            let started = Instant::now();
            assert!(!wait_on(ends[0], Duration::from_millis(50)));
            assert!(started.elapsed() >= Duration::from_millis(50));
            // SAFETY: a byte from a live buffer into the pipe's write end.
            unsafe {
                libc::write(ends[1], [1u8].as_ptr().cast(), 1);
            }
            let started = Instant::now();
            assert!(wait_on(ends[0], Duration::from_secs(60)));
            assert!(started.elapsed() < Duration::from_secs(5));
            // SAFETY: the two descriptors this test made.
            unsafe {
                libc::close(ends[0]);
                libc::close(ends[1]);
            }
        }
    }
}

#[cfg(windows)]
mod imp {
    use std::sync::mpsc::{channel, Receiver, Sender};
    use std::sync::{Mutex, OnceLock};
    use std::time::Duration;

    static EVENTS: OnceLock<(Sender<()>, Mutex<Receiver<()>>)> = OnceLock::new();

    extern "system" {
        fn SetConsoleCtrlHandler(
            handler: Option<unsafe extern "system" fn(u32) -> i32>,
            add: i32,
        ) -> i32;
    }

    unsafe extern "system" fn on_event(_: u32) -> i32 {
        if let Some((sender, _)) = EVENTS.get() {
            let _ = sender.send(());
        }
        // Handled: the process is not ended by the event itself.
        1
    }

    /// Catches Ctrl+C and the console's other end-of-session events from here on.
    pub fn arm() {
        let (sender, receiver) = channel();
        if EVENTS.set((sender, Mutex::new(receiver))).is_ok() {
            // SAFETY: the handler only sends on a channel; Windows runs it on a thread of its own.
            unsafe {
                SetConsoleCtrlHandler(Some(on_event), 1);
            }
        }
    }

    /// Whether Ctrl+C came within `timeout` (false: the time passed).
    pub fn wait(timeout: Duration) -> bool {
        match EVENTS.get() {
            Some((_, receiver)) => receiver
                .lock()
                .map(|receiver| receiver.recv_timeout(timeout).is_ok())
                .unwrap_or(false),
            None => {
                std::thread::park_timeout(timeout);
                false
            }
        }
    }
}

#[cfg(not(any(unix, windows)))]
mod imp {
    use std::time::Duration;

    pub fn arm() {}

    pub fn wait(timeout: Duration) -> bool {
        std::thread::park_timeout(timeout);
        false
    }
}
