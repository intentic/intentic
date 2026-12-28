//! THE FILES A PAGE ASKS FOR on Intentic OS, where the engine sees nothing of the person's (container.rs): picked in the
//! app's own picker, which sees them all, and put into a folder the container reads.
//!
//! Another name of the same file where the disk is the same, a copy where it is not. The page reads it and cannot write it:
//! a site that would save into what it was given is told no, not that it did. Gone with the page.

use super::super::Browser;
use super::{answer, container};
use crate::picker::{self, Ask, Want};
use intentic_browser_wire::Reply;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub(super) fn asked(app: &AppHandle, ask: u64, page: u32, many: bool, folder: bool) {
    let want = if folder { Want::Folder } else { Want::File };
    let to = app.clone();
    let on_main = app.run_on_main_thread(move || {
        let app = to.clone();
        picker::pick_all(&to, Ask::new(want).of_many(many), move |picked| {
            // Off the main thread: a copy from a stick takes as long as it does.
            std::thread::spawn(move || {
                let files = picked
                    .into_iter()
                    .enumerate()
                    .filter_map(|(nth, file)| give(&app, page, ask, nth, &file))
                    .map(|file| file.to_string_lossy().into_owned())
                    .collect();
                let reply = Reply {
                    files,
                    ..Reply::default()
                };
                answer(&app, ask, reply);
            });
        });
    });
    if on_main.is_err() {
        answer(app, ask, Reply::default());
    }
}

/// Where the page has `file`, none where it could not be given.
fn give(app: &AppHandle, page: u32, ask: u64, nth: usize, file: &Path) -> Option<PathBuf> {
    let file = file.canonicalize().ok()?;
    let to = container::lent(app)
        .join(page.to_string())
        .join(format!("{ask}-{nth}"))
        .join(file.file_name()?);
    let given = fs::create_dir_all(to.parent()?).and_then(|()| put(&file, &to));
    match given {
        Ok(()) => Some(to),
        Err(error) => {
            eprintln!("intentic: a file could not be handed to a page: {error}");
            None
        }
    }
}

/// `from` at `to` too, with all it holds. A link in a folder is left out: it may lead anywhere.
fn put(from: &Path, to: &Path) -> io::Result<()> {
    if from.is_dir() {
        fs::create_dir(to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            if !entry.file_type()?.is_symlink() {
                put(&entry.path(), &to.join(entry.file_name()))?;
            }
        }
        return Ok(());
    }
    if !from.is_file() {
        return Ok(());
    }
    fs::hard_link(from, to).or_else(|_| fs::copy(from, to).map(drop))
}

/// The page is gone, and nothing reads what it was given.
pub(super) fn gone(app: &AppHandle, page: u32) {
    if container::is_wanted() && app.try_state::<Browser>().is_some() {
        let _ = fs::remove_dir_all(container::lent(app).join(page.to_string()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_is_given_all_a_folder_holds_but_where_its_links_lead() {
        let at = std::env::temp_dir().join(format!("picks-{}", uuid::Uuid::new_v4()));
        let (from, to) = (at.join("from"), at.join("to"));
        fs::create_dir_all(from.join("deeper")).unwrap();
        fs::write(at.join("secret"), "s").unwrap();
        fs::write(from.join("a"), "1").unwrap();
        fs::write(from.join("deeper/b"), "2").unwrap();
        std::os::unix::fs::symlink(at.join("secret"), from.join("link")).unwrap();
        std::os::unix::fs::symlink(&at, from.join("up")).unwrap();
        put(&from, &to).unwrap();
        assert_eq!(fs::read_to_string(to.join("a")).unwrap(), "1");
        assert_eq!(fs::read_to_string(to.join("deeper/b")).unwrap(), "2");
        assert!(!to.join("link").exists() && !to.join("up").exists());
        // The person's own is as it was once the page's is gone.
        fs::remove_dir_all(&to).unwrap();
        assert_eq!(fs::read_to_string(from.join("a")).unwrap(), "1");
        fs::remove_dir_all(&at).unwrap();
    }
}
