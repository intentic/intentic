//! What a picture is called: the moment it was taken, on this computer's clock.

/// `2026-12-27-142205`, which sorts by time and is one word in a shell.
pub fn moment() -> String {
    // SAFETY: localtime_r writes the `tm` it is handed and reads the time it is handed; both are this function's own.
    let now = unsafe {
        let at = libc::time(std::ptr::null_mut());
        let mut now = std::mem::zeroed::<libc::tm>();
        libc::localtime_r(&at, &mut now);
        now
    };
    format!(
        "{:04}-{:02}-{:02}-{:02}{:02}{:02}",
        now.tm_year + 1900,
        now.tm_mon + 1,
        now.tm_mday,
        now.tm_hour,
        now.tm_min,
        now.tm_sec
    )
}

/// `<stem>.<end>` in `folder`, or with a number while that is taken. Pure but for `taken`.
pub fn free(
    folder: &std::path::Path,
    stem: &str,
    end: &str,
    taken: impl Fn(&std::path::Path) -> bool,
) -> std::path::PathBuf {
    let first = folder.join(format!("{stem}.{end}"));
    if !taken(&first) {
        return first;
    }
    (2..)
        .map(|nth| folder.join(format!("{stem}-{nth}.{end}")))
        .find(|path| !taken(path))
        .unwrap_or(first)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    #[test]
    fn a_moment_is_its_date_and_time_in_one_word() {
        let said = moment();
        assert_eq!(said.len(), "2026-12-27-142205".len());
        assert!(
            said.bytes()
                .all(|byte| byte.is_ascii_digit() || byte == b'-'),
            "{said}"
        );
    }

    #[test]
    fn a_name_that_is_taken_gets_a_number() {
        let there = [PathBuf::from("/d/a.png"), PathBuf::from("/d/a-2.png")];
        let taken = |path: &Path| there.iter().any(|one| one == path);
        assert_eq!(
            free(Path::new("/d"), "a", "png", taken),
            Path::new("/d/a-3.png")
        );
        assert_eq!(
            free(Path::new("/d"), "b", "png", taken),
            Path::new("/d/b.png")
        );
    }
}
