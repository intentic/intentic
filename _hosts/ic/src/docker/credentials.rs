//! A docker config whose credential helper cannot run here stops every pull before it reaches a registry, a public one
//! included: docker asks the helper for ghcr.io's login first and gives up when it is not there. Docker Desktop leaves
//! `"credsStore": "desktop.exe"` in a WSL distro's `~/.docker/config.json`, and that helper is reached only through the
//! Windows folders WSL appends to PATH, which the device agent's distro side runs without (2026-12-13, rog: every update
//! of shinobi-society failed its pull this way since October, and the update then called the stale copy current). A
//! Windows machine that dropped Docker Desktop for our engine keeps `"credsStore": "desktop"` the same way.
//!
//! The sandbox image is public, so such a pull runs with a copy of the config without the helpers it cannot run, as the
//! repository's own image builds do (`_tools/scripts/lib/docker-config.sh`). The person's config is never written.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use serde_json::Value;

/// The config without the helpers `runnable` says cannot run, and their names as docker would run them; None when
/// every helper it names can run (or it names none). Pure.
fn without_missing(
    config: &Value,
    runnable: &dyn Fn(&str) -> bool,
) -> Option<(Value, Vec<String>)> {
    let mut config = config.as_object()?.clone();
    let mut dropped: Vec<String> = Vec::new();
    let mut drop = |helper: &str| {
        let name = format!("docker-credential-{helper}");
        if !dropped.contains(&name) {
            dropped.push(name);
        }
    };
    if let Some(Value::String(helper)) = config.get("credsStore") {
        if !helper.is_empty() && !runnable(helper) {
            drop(helper);
            config.remove("credsStore");
        }
    }
    if let Some(Value::Object(helpers)) = config.get_mut("credHelpers") {
        helpers.retain(|_, helper| match helper {
            Value::String(name) if !runnable(name) => {
                drop(name);
                false
            }
            _ => true,
        });
    }
    (!dropped.is_empty()).then_some((Value::Object(config), dropped))
}

/// Whether docker finds `docker-credential-<helper>` on `path`, as Go's `exec.LookPath` looks: as named, and on
/// Windows also with each of PATHEXT's extensions.
fn runnable_on(path: &OsStr, helper: &str) -> bool {
    let name = format!("docker-credential-{helper}");
    let names: Vec<String> = if cfg!(windows) {
        let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
        std::iter::once(name.clone())
            .chain(
                exts.split(';')
                    .filter(|ext| !ext.is_empty())
                    .map(|ext| format!("{name}{ext}")),
            )
            .collect()
    } else {
        vec![name]
    };
    std::env::split_paths(path).any(|dir| names.iter().any(|name| is_program(&dir.join(name))))
}

fn is_program(file: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(file) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}

fn home() -> Option<PathBuf> {
    #[cfg(windows)]
    let home = std::env::var_os("USERPROFILE");
    #[cfg(not(windows))]
    let home = std::env::var_os("HOME");
    home.filter(|home| !home.is_empty()).map(PathBuf::from)
}

/// The folder docker reads its config from: `DOCKER_CONFIG`, else `~/.docker`.
fn config_dir() -> Option<PathBuf> {
    match std::env::var_os("DOCKER_CONFIG").filter(|dir| !dir.is_empty()) {
        Some(dir) => Some(PathBuf::from(dir)),
        None => home().map(|home| home.join(".docker")),
    }
}

/// Where the copy lives: `~/.intentic/docker-config`.
fn copy_dir(from: &Path) -> Option<PathBuf> {
    let copy = home()?.join(".intentic").join("docker-config");
    (copy != from).then_some(copy)
}

/// What a pull runs with instead of the person's own config: the folder, and the helpers it leaves out.
pub struct Copy {
    pub dir: PathBuf,
    pub dropped: Vec<String>,
}

/// The config a pull that sees `path` as its PATH should read, when the person's own names a helper it cannot run.
pub fn for_pull(path: &OsStr) -> Option<Copy> {
    let from = config_dir()?;
    let copy = copy_dir(&from)?;
    make_copy(&from, &copy, &|helper| runnable_on(path, helper))
}

/// `copy` brought up to date as `from` without the helpers `runnable` refuses; None when `from` needs no copy or one
/// could not be made that docker reads the same way.
///
/// Every other entry of `from` (contexts, cli-plugins, buildx…) is linked, so the copy reaches the same engine through
/// the same current context. Brought up to date in place, each link and the config swapped in by rename, so two pulls
/// starting together never see it half made. A real folder docker made in the copy itself is left alone.
fn make_copy(from: &Path, copy: &Path, runnable: &dyn Fn(&str) -> bool) -> Option<Copy> {
    // The copy is already what docker reads (a pull inside one that set it): it holds no missing helper by construction.
    if let (Ok(a), Ok(b)) = (from.canonicalize(), copy.canonicalize()) {
        if a == b {
            return None;
        }
    }
    let text = std::fs::read_to_string(from.join("config.json")).ok()?;
    // A config docker cannot parse is docker's to say, in its own words.
    let config: Value = serde_json::from_str(&text).ok()?;
    let (config, dropped) = without_missing(&config, runnable)?;
    let current_context = config
        .get("currentContext")
        .and_then(Value::as_str)
        .is_some_and(|name| !name.is_empty() && name != "default");

    std::fs::create_dir_all(copy).ok()?;
    let pid = std::process::id();
    let kept: Vec<std::ffi::OsString> = std::fs::read_dir(from)
        .ok()?
        .filter_map(|entry| entry.ok().map(|entry| entry.file_name()))
        .filter(|name| name != "config.json")
        .collect();
    // Links to what `from` no longer holds go; anything else in the copy is docker's own.
    if let Ok(entries) = std::fs::read_dir(copy) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let is_link = entry.file_type().is_ok_and(|kind| kind.is_symlink());
            if name != "config.json" && is_link && !kept.contains(&name) {
                let _ = remove_link(&entry.path());
            }
        }
    }
    for name in &kept {
        let target = from.join(name);
        let at = copy.join(name);
        let linked = match std::fs::symlink_metadata(&at) {
            Ok(meta) if !meta.file_type().is_symlink() => continue,
            Ok(_) if std::fs::read_link(&at).is_ok_and(|now| now == target) => true,
            _ => {
                let tmp = copy.join(format!(".{}.{pid}", name.to_string_lossy()));
                let _ = remove_link(&tmp);
                link(&target, &tmp).is_ok()
                    && (std::fs::rename(&tmp, &at).is_ok() || {
                        // Windows renames over a folder link only once it is gone.
                        let _ = remove_link(&at);
                        std::fs::rename(&tmp, &at).is_ok()
                    })
            }
        };
        // Without its contexts the copy would send docker to another engine than the person's config does.
        if !linked && name == "contexts" && current_context {
            return None;
        }
    }
    let tmp = copy.join(format!(".config.json.{pid}"));
    let body = format!("{}\n", serde_json::to_string_pretty(&config).ok()?);
    std::fs::write(&tmp, body).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    if std::fs::rename(&tmp, copy.join("config.json")).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return None;
    }
    Some(Copy {
        dir: copy.to_path_buf(),
        dropped,
    })
}

#[cfg(unix)]
fn link(target: &Path, at: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, at)
}

#[cfg(windows)]
fn link(target: &Path, at: &Path) -> std::io::Result<()> {
    if target.is_dir() {
        std::os::windows::fs::symlink_dir(target, at)
    } else {
        std::os::windows::fs::symlink_file(target, at)
    }
}

/// A link removed, never what it points at (a folder link on Windows is removed as a folder).
fn remove_link(at: &Path) -> std::io::Result<()> {
    std::fs::remove_file(at).or_else(|_| std::fs::remove_dir(at))
}

#[cfg(test)]
mod tests {
    use super::{make_copy, runnable_on, without_missing};
    use serde_json::json;

    #[test]
    fn a_store_that_cannot_run_is_left_out_and_everything_else_stays() {
        let config = json!({
            "auths": {},
            "credsStore": "desktop.exe",
            "credHelpers": { "gcr.io": "gcloud", "ecr.example": "ecr-login" },
            "currentContext": "intentic-engine"
        });
        let (copy, dropped) =
            without_missing(&config, &|helper| helper == "gcloud").expect("a helper is missing");
        assert_eq!(
            dropped,
            vec![
                "docker-credential-desktop.exe",
                "docker-credential-ecr-login"
            ]
        );
        assert_eq!(
            copy,
            json!({ "auths": {}, "credHelpers": { "gcr.io": "gcloud" }, "currentContext": "intentic-engine" })
        );
    }

    #[test]
    fn a_config_whose_helpers_all_run_needs_no_copy() {
        assert!(without_missing(&json!({ "credsStore": "desktop" }), &|_| true).is_none());
        assert!(without_missing(&json!({ "auths": {} }), &|_| false).is_none());
        assert!(without_missing(&json!({ "credsStore": "" }), &|_| false).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_helper_runs_only_from_a_folder_on_path_and_only_when_executable() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let helper = dir.path().join("docker-credential-pass");
        std::fs::write(&helper, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o644)).unwrap();
        let path = std::env::join_paths(["/nonexistent", dir.path().to_str().unwrap()]).unwrap();
        assert!(!runnable_on(&path, "pass"), "not executable");
        std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(runnable_on(&path, "pass"));
        assert!(!runnable_on(&path, "desktop.exe"));
    }

    #[cfg(unix)]
    #[test]
    fn the_copy_reaches_the_same_contexts_and_never_touches_the_original() {
        let home = tempfile::tempdir().unwrap();
        let from = home.path().join(".docker");
        let copy = home.path().join(".intentic").join("docker-config");
        std::fs::create_dir_all(from.join("contexts").join("meta")).unwrap();
        std::fs::create_dir_all(from.join("cli-plugins")).unwrap();
        let original =
            r#"{"auths":{},"credsStore":"desktop.exe","currentContext":"intentic-engine"}"#;
        std::fs::write(from.join("config.json"), original).unwrap();

        let made = make_copy(&from, &copy, &|_| false).expect("a copy is made");
        assert_eq!(made.dir, copy);
        assert_eq!(made.dropped, vec!["docker-credential-desktop.exe"]);
        assert_eq!(
            std::fs::read_to_string(from.join("config.json")).unwrap(),
            original
        );
        let written: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(copy.join("config.json")).unwrap())
                .unwrap();
        assert_eq!(
            written,
            serde_json::json!({ "auths": {}, "currentContext": "intentic-engine" })
        );
        assert_eq!(
            std::fs::read_link(copy.join("contexts")).unwrap(),
            from.join("contexts")
        );
        assert_eq!(
            std::fs::read_link(copy.join("cli-plugins")).unwrap(),
            from.join("cli-plugins")
        );

        // Made again over itself, and a link to what the original dropped goes.
        std::fs::remove_dir(from.join("cli-plugins")).unwrap();
        assert!(make_copy(&from, &copy, &|_| false).is_some());
        assert!(std::fs::symlink_metadata(copy.join("cli-plugins")).is_err());
        assert_eq!(
            std::fs::read_link(copy.join("contexts")).unwrap(),
            from.join("contexts")
        );

        // The copy itself as the config needs no copy of its own.
        assert!(make_copy(&copy, &copy, &|_| false).is_none());
    }
}
