//! WHAT A TAB OF INTENTIC BROWSER SHOWS OF THIS COMPUTER (browser/documents.rs): a file, a folder, or what an archive holds,
//! granted for that tab alone and read-only. Kept apart from the windows': a tab is raised by no second open, and has no
//! folder whose agents or sandbox it could ask for.

use super::*;

/// How long an archive may take to be unpacked, past the longest its own reader takes (`_devices/local-files`,
/// archives/tools.ts).
const UNPACKED_WITHIN: Duration = Duration::from_secs(11 * 60);

/// What a tab was lent.
#[derive(Debug, Clone, PartialEq)]
pub struct Lent {
    /// What its page is told of it (`__INTENTIC_LOCAL__`), as a script.
    pub init: String,
    /// It is read from a copy, made as it was opened.
    pub unpacked: bool,
}

pub(super) fn line(grant: &Grant) -> String {
    let kind = if grant.folder { "folder" } else { "file" };
    format!(
        "{}\n",
        serde_json::json!({
            "op": "grant",
            "token": grant.token,
            "id": grant.id,
            "path": grant.asked.display().to_string(),
            "kind": kind,
            "readOnly": true,
            "unpack": true,
        })
    )
}

/// Lends `path` to `tab`, however long that takes: off the thread that draws. One taken back meanwhile is an error too.
pub fn lend(app: &AppHandle, tab: u32, path: &Path) -> Result<(), Trouble> {
    let asked = plain(std::fs::canonicalize(path).map_err(|error| Trouble::io(&error))?);
    let folder = std::fs::metadata(&asked)
        .map_err(|error| Trouble::io(&error))?
        .is_dir();
    // Said by neither look: a file that is there, and not this person's to read.
    if !folder {
        std::fs::File::open(&asked).map_err(|error| Trouble::io(&error))?;
    }
    let port = crate::sidecar::ensure(app)?;
    let mut grant = Grant {
        token: token(),
        id: format!("tab-{}", id_of(&asked)),
        folder,
        root: asked.clone(),
        asked,
        file: None,
        face: serde_json::Value::Null,
    };
    let files = app.state::<LocalFiles>();
    // Before it is granted, so it can be taken back while it is unpacked.
    files.lent.lock().unwrap().insert(tab, grant.clone());
    let granted = crate::sidecar::grant(app, &grant.token, &line(&grant), UNPACKED_WITHIN)
        .inspect_err(|_| {
            files.lent.lock().unwrap().remove(&tab);
        })?;
    grant.root = PathBuf::from(&granted.root);
    grant.file.clone_from(&granted.file);
    grant.face = face_of(port, &grant, &granted, &FolderSandbox::default(), false);
    grant.face["tab"] = serde_json::Value::Bool(true);
    if unpacked(&grant) {
        grant.face["unpacked"] = serde_json::Value::Bool(true);
        // The copy's own place is nobody's to see.
        grant.face["path"] = serde_json::Value::String(grant.asked.display().to_string());
    }
    let mut lent = files.lent.lock().unwrap();
    let held = lent
        .get_mut(&tab)
        .filter(|held| held.token == grant.token)
        .ok_or_else(|| Trouble::Gone("its tab was closed".to_string()))?;
    *held = grant;
    Ok(())
}

fn unpacked(grant: &Grant) -> bool {
    !grant.folder && grant.asked.parent() != Some(&grant.root)
}

/// What `tab` was lent; none while it is on its way.
pub fn of(app: &AppHandle, tab: u32) -> Option<Lent> {
    let files = app.state::<LocalFiles>();
    let lent = files.lent.lock().unwrap();
    let grant = lent.get(&tab).filter(|grant| grant.face.is_object())?;
    Some(Lent {
        init: face_init(Some(&grant.face)),
        unpacked: unpacked(grant),
    })
}

/// The tab is gone, and with it what it could read.
pub fn take_back(app: &AppHandle, tab: u32) {
    let taken = app.state::<LocalFiles>().lent.lock().unwrap().remove(&tab);
    if let Some(grant) = taken {
        let _ = crate::sidecar::send(app, &revoke_line(&grant.token));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lent(asked: &str, folder: bool, root: &str) -> Grant {
        Grant {
            token: "t".repeat(64),
            id: "tab-abc".into(),
            asked: PathBuf::from(asked),
            folder,
            root: PathBuf::from(root),
            file: None,
            face: serde_json::json!({ "token": "t".repeat(64) }),
        }
    }

    #[test]
    fn a_tab_is_lent_its_path_read_only_and_an_archive_as_what_it_holds() {
        let asked: serde_json::Value =
            serde_json::from_str(&line(&lent("/home/me/a.zip", false, "/home/me"))).unwrap();
        assert_eq!(
            asked,
            serde_json::json!({
                "op": "grant", "token": "t".repeat(64), "id": "tab-abc", "path": "/home/me/a.zip",
                "kind": "file", "readOnly": true, "unpack": true,
            })
        );
        assert!(unpacked(&lent(
            "/home/me/a.zip",
            false,
            "/cache/archives/1"
        )));
        assert!(!unpacked(&lent("/home/me/a.pdf", false, "/home/me")));
        assert!(!unpacked(&lent("/home/me", true, "/home/me")));
    }

    /// A tab keeps the file server up as a window does, and follows it to another port, but is no folder a delete may reach.
    #[test]
    fn a_tab_is_served_again_with_the_windows_and_is_not_one_of_them() {
        let files = LocalFiles::default();
        files
            .lent
            .lock()
            .unwrap()
            .insert(7, lent("/home/me/app", true, "/home/me/app"));
        files.rehome(4200);
        let lines = files.grant_lines(Instant::now());
        assert_eq!(lines.len(), 1);
        assert!(!lines[0].contains(&"t".repeat(64)), "{}", lines[0]);
        let faces = files.faces();
        assert_eq!(faces[0].0, crate::browser::documents::label(7));
        assert_eq!(faces[0].1["daemonUrl"], "http://127.0.0.1:4200");
        assert!(files.folder_roots().is_empty());
    }
}
