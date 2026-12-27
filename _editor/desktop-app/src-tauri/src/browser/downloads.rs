//! WHAT A SITE GAVE THE PERSON TO KEEP: that it is there is said once, by a notification whose press opens it in a tab
//! (documents.rs). WebView2 says it itself (pages.rs `saves`).

use super::drops::{self, Onto};
use super::{asking, moving};
use crate::notice::FILE;
use crate::setup_link::{NoticeArgs, NoticeKind};
use std::path::{Path, PathBuf};
use tauri::AppHandle;

/// A download is whole, in `file`.
#[cfg(target_os = "linux")]
pub fn saved(app: &AppHandle, file: &Path) {
    if let Some(args) = words(file) {
        crate::notice::show(app, args);
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn words(file: &Path) -> Option<NoticeArgs> {
    let at = file.to_str()?;
    let folder = file.parent()?.file_name()?.to_string_lossy();
    Some(NoticeArgs {
        key: format!("download:{at}"),
        kind: NoticeKind::Finished,
        title: file.file_name()?.to_string_lossy().into_owned(),
        body: Some(format!("Saved to {folder}")),
        path: Some(format!("{FILE}{at}")),
        silent: true,
    })
}

/// The press on it: `file` in a tab of the window used last.
pub fn open(app: &AppHandle, file: PathBuf) {
    if let Some(label) = asking::newest_window(app) {
        drops::open(app, Onto::Host(label.clone()), vec![file]);
        moving::raise(app, &label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_download_is_said_by_its_name_and_leads_to_its_file() {
        let said = words(Path::new("/home/a/Downloads/report (1).pdf")).unwrap();
        assert_eq!(said.title, "report (1).pdf");
        assert_eq!(said.body.as_deref(), Some("Saved to Downloads"));
        let path = said.path.unwrap();
        assert_eq!(
            path.strip_prefix(FILE),
            Some("/home/a/Downloads/report (1).pdf")
        );
    }
}
