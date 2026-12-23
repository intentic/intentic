//! A shell on a pseudo-terminal of this computer: which program it runs and where ([`shell`], [`environments`]), the
//! screen kept of it ([`screen`]), the hub its viewers sit at ([`session`]), what each viewer has yet to be sent
//! ([`outbox`]), and the processes it started ([`procs`], and on Windows
//! [`consoles`]). `intentic-remoted` serves these to the sandboxes this computer
//! is connected to; the desktop app serves them to its own pages, with no sandbox. What carries a viewer, and who may
//! open, list and end which terminal, is each one's own.

pub mod consoles;
pub mod environments;
pub mod outbox;
pub mod procs;
pub mod screen;
pub mod session;
pub mod shell;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}
