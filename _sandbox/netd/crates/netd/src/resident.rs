//! Keeps the pages of netd's own binary that it has used in memory. They are clean file pages, the first thing the kernel
//! drops when memory is short, and netd runs exactly then. Each one dropped came back as a page fault, and a fault on a
//! mapped file reads the disk's whole read-ahead window around the page: 8 MiB on WSL's disks (2026-12-22: 50,827 faults
//! in a day read 76 GB to run a 13 MB binary, 16 GB of it for the memory guard's thread, which waited on the disk each
//! time it was needed).
//!
//! Locked as they are used (`MLOCK_ONFAULT`), so what netd never runs costs nothing. Where the lock is refused (a
//! container without `CAP_IPC_LOCK`, past its `RLIMIT_MEMLOCK`), the mapping is marked as read at random instead: a
//! dropped page still comes back from the disk, but by itself.

use std::io;

// mlock2's flag, which the libc crate names for glibc alone.
const MLOCK_ONFAULT: libc::c_uint = 1;

/// How netd's binary is held, for the line that says so.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Held {
    /// Bytes of mappings whose pages stay once used.
    pub locked: usize,
    /// Bytes of mappings read a page at a time instead.
    pub paged: usize,
}

/// Holds every file this process has mapped: its binary and the libraries it is linked against.
pub fn hold_binary() -> io::Result<Held> {
    let maps = std::fs::read_to_string("/proc/self/maps")?;
    let mut held = Held::default();
    for (start, length) in mapped_files(&maps) {
        // SAFETY: a range this process has mapped, read off its own maps; neither call changes what the memory holds.
        let locked = unsafe { libc::syscall(libc::SYS_mlock2, start, length, MLOCK_ONFAULT) } == 0;
        if locked {
            held.locked += length;
        } else if unsafe { libc::madvise(start as *mut _, length, libc::MADV_RANDOM) } == 0 {
            held.paged += length;
        }
    }
    Ok(held)
}

// Start and length of each mapping of a file on disk in a `/proc/<pid>/maps`: the ones with an inode and a path. A file
// replaced since (`(deleted)`, as an update leaves netd's own) is still mapped.
fn mapped_files(maps: &str) -> Vec<(usize, usize)> {
    maps.lines()
        .filter_map(|line| {
            let mut fields = line.split_ascii_whitespace();
            let (start, end) = fields.next()?.split_once('-')?;
            let inode = fields.nth(3)?;
            if inode == "0" || !fields.next()?.starts_with('/') {
                return None;
            }
            let start = usize::from_str_radix(start, 16).ok()?;
            let end = usize::from_str_radix(end, 16).ok()?;
            Some((start, end.checked_sub(start)?))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_mapped_file_is_held() {
        let maps = "\
5cc7dfbf1000-5cc7dff2c000 r--p 00000000 08:40 62070                      /opt/sandbox/netd/intentic-netd (deleted)
5cc7dff2c000-5cc7e0909000 r-xp 0033a000 08:40 62070                      /opt/sandbox/netd/intentic-netd (deleted)
5cc7e0969000-5cc7e096d000 rw-p 00000000 00:00 0
7ffd1a5c4000-7ffd1a5e5000 rw-p 00000000 00:00 0                          [stack]
7f0a10000000-7f0a10001000 rw-s 00000000 00:01 2048                       anon_inode:[io_uring]
";
        assert_eq!(
            mapped_files(maps),
            vec![(0x5cc7dfbf1000, 0x33b000), (0x5cc7dff2c000, 0x9dd000)]
        );
    }

    // What the kernel says of the mapping holding this very test, `lo` for locked and `rr` for read at random.
    #[test]
    fn the_running_binary_is_held_one_way_or_the_other() {
        let held = hold_binary().unwrap();
        assert!(held.locked + held.paged > 0);
        let here = hold_binary as *const () as usize;
        let smaps = std::fs::read_to_string("/proc/self/smaps").unwrap();
        let mut inside = false;
        let flags = smaps
            .lines()
            .find_map(|line| {
                let first = line.split_ascii_whitespace().next()?;
                if let Some((start, end)) = first.split_once('-')
                    && let (Ok(start), Ok(end)) = (
                        usize::from_str_radix(start, 16),
                        usize::from_str_radix(end, 16),
                    )
                {
                    inside = (start..end).contains(&here);
                }
                line.strip_prefix("VmFlags:").filter(|_| inside)
            })
            .expect("the mapping this test runs from");
        assert!(
            flags
                .split_ascii_whitespace()
                .any(|flag| flag == "lo" || flag == "rr"),
            "{flags}"
        );
    }
}
