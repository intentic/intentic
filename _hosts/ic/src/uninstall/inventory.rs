/* WHAT INTENTIC HAS ON THIS DEVICE, read before anything is asked or touched. It is what the question names (so a
person deciding knows what goes), what the steps are planned from, and what `--dry-run --ini` hands the Windows
uninstaller's page, which shows the same choice.

It only reads, and every reading is bounded: an inventory that waits on a docker that does not answer would hold up
the uninstaller's first page. What could not be read is said as unknown (no size), never guessed. */

use std::path::{Path, PathBuf};
use std::time::Duration;

use super::host::{self, App};
use super::plan::{self, Facts};
use crate::docker;
use crate::engine::leave as engine;
use crate::sandbox::trash;

/// One sandbox or runner as the inventory lists it, the recoverable ones included.
#[derive(Debug, Clone)]
pub struct SandboxRow {
    pub slug: String,
    pub bytes: Option<u64>,
}

pub struct Inventory {
    pub facts: Facts,
    pub rows: Vec<SandboxRow>,
    pub app: Option<App>,
}

/// Read the device.
pub fn gather() -> Inventory {
    let windows = cfg!(windows);
    let docker_cli = docker::cli_present();
    let docker = docker_cli && docker::daemon_reachable();
    let rows = sandbox_rows(docker);
    let data_bytes = rows
        .iter()
        .map(|row| row.bytes)
        .try_fold(0u64, |total, bytes| {
            bytes.map(|bytes| total.saturating_add(bytes))
        })
        .filter(|_| !rows.is_empty());
    let engine_here = engine::installed();
    let agent_dir = crate::sandbox::remove::machine_dir();
    let agent = crate::sandbox::remove::machine_agent().is_some();
    let mut distros = if windows {
        machine_children(&agent_dir)
    } else {
        Vec::new()
    };
    for served in engine::served_distros() {
        if !distros.contains(&served) {
            distros.push(served);
        }
    }
    let app = host::find_app();
    let facts = Facts {
        windows,
        sandboxes: rows.len(),
        data_bytes,
        passwords: passwords_here(),
        docker,
        engine: engine_here,
        engine_bytes: engine_here.then(engine::disk_bytes).flatten(),
        engine_holds_others: engine_here && engine::others_on_it().unwrap_or(0) > 0,
        agent,
        folders: synced_folders(&agent_dir),
        distros,
        app: app.is_some(),
        cache_bytes: cache_bytes(),
        stays: stays(engine_here, docker_cli),
    };
    Inventory { facts, rows, app }
}

/// The sandboxes and runners: from docker when it answers, the recoverable ones included, else from ic's own records,
/// so a device whose engine is down still says what an uninstall would delete.
fn sandbox_rows(docker_up: bool) -> Vec<SandboxRow> {
    if docker_up {
        return rows_with_sizes(in_docker().unwrap_or_default(), volume_sizes);
    }
    recorded_slugs(&crate::logfile::intentic_home())
        .into_iter()
        .map(|slug| SandboxRow { bytes: None, slug })
        .collect()
}

/// The slugs that docker holds, the recoverable ones too, each once. None when it would not say.
pub fn in_docker() -> Option<Vec<String>> {
    let mut slugs = crate::sandbox::live_slugs()?;
    let trashed = trash::listed(&slugs)?;
    slugs.extend(trashed.into_iter().map(|entry| entry.slug));
    Some(crate::sandbox::each_once(slugs))
}

/// Measure only when there are sandboxes to report: Docker's full disk-usage query can take its entire deadline,
/// even on a device whose only remaining Intentic installation is the app or the agent.
fn rows_with_sizes(
    slugs: Vec<String>,
    measure: impl FnOnce() -> Option<Vec<(String, u64)>>,
) -> Vec<SandboxRow> {
    if slugs.is_empty() {
        return Vec::new();
    }
    let sizes = measure();
    slugs
        .into_iter()
        .map(|slug| SandboxRow {
            bytes: sizes.as_ref().map(|sizes| slug_bytes(sizes, &slug)),
            slug,
        })
        .collect()
}

/// The slugs ic keeps a record for (`sandbox-<slug>.channel`, record.rs). Pure but for the listing.
pub fn recorded_slugs(home: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(home) else {
        return Vec::new();
    };
    let mut slugs: Vec<String> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            name.strip_prefix("sandbox-")?
                .strip_suffix(".channel")
                .map(str::to_string)
        })
        .filter(|slug| crate::sandbox::is_slug(slug))
        .collect();
    slugs.sort();
    slugs
}

/// Every volume's size, as `docker system df -v` reports it. None when docker would not say in time.
fn volume_sizes() -> Option<Vec<(String, u64)>> {
    let ran = docker::capture_bounded(
        &["system", "df", "-v", "--format", "{{json .Volumes}}"],
        Duration::from_secs(20),
    )
    .ok()?;
    if ran.code != Some(0) {
        return None;
    }
    parse_volume_sizes(&ran.stdout)
}

/// `docker system df -v --format '{{json .Volumes}}'`: `[{"Name":"…","Size":"1.2GB",…}]`. Pure.
pub fn parse_volume_sizes(json: &str) -> Option<Vec<(String, u64)>> {
    let value: serde_json::Value = serde_json::from_str(json.trim()).ok()?;
    Some(
        value
            .as_array()?
            .iter()
            .filter_map(|volume| {
                let name = volume.get("Name")?.as_str()?.to_string();
                let size = parse_docker_size(volume.get("Size")?.as_str()?)?;
                Some((name, size))
            })
            .collect(),
    )
}

/// docker's own size words, decimal: `0B`, `512kB`, `1.234GB`, `N/A`. Pure.
pub fn parse_docker_size(text: &str) -> Option<u64> {
    let text = text.trim();
    let split = text
        .find(|c: char| c.is_ascii_alphabetic())
        .unwrap_or(text.len());
    let (number, unit) = text.split_at(split);
    let number: f64 = number.trim().parse().ok()?;
    let scale: f64 = match unit.trim().to_ascii_uppercase().as_str() {
        "B" | "" => 1.0,
        "KB" => 1e3,
        "MB" => 1e6,
        "GB" => 1e9,
        "TB" => 1e12,
        _ => return None,
    };
    Some((number * scale) as u64)
}

/// The bytes of one sandbox's data volumes (trash.rs data_volumes). Pure.
pub fn slug_bytes(sizes: &[(String, u64)], slug: &str) -> u64 {
    [
        "intentic-workspace-",
        "intentic-history-",
        "intentic-docker-",
        "intentic-dind-docker-",
        crate::sandbox::nix_store::PREFIX,
    ]
    .iter()
    .map(|family| format!("{family}{slug}"))
    .filter_map(|name| {
        sizes
            .iter()
            .find(|(volume, _)| *volume == name)
            .map(|(_, size)| *size)
    })
    .sum()
}

/// The distros the Windows side's agent supervises (`machine.json` `children`).
fn machine_children(agent_dir: &Path) -> Vec<String> {
    std::fs::read_to_string(agent_dir.join("machine.json"))
        .ok()
        .map(|text| children_of(&text))
        .unwrap_or_default()
}

/// `machine.json`'s `children`. Pure.
pub fn children_of(machine_json: &str) -> Vec<String> {
    serde_json::from_str::<serde_json::Value>(machine_json)
        .ok()
        .and_then(|value| {
            value.get("children")?.as_array().map(|children| {
                children
                    .iter()
                    .filter_map(|child| child.as_str().map(str::to_string))
                    .collect()
            })
        })
        .unwrap_or_default()
}

/// The folders the agent syncs to this device (`sync.json`).
fn synced_folders(agent_dir: &Path) -> usize {
    std::fs::read_to_string(agent_dir.join("sync.json"))
        .ok()
        .map(|text| folders_in(&text))
        .unwrap_or(0)
}

/// The pairings of `sync.json` that sync a folder: `mode: "sync"`. One marked `projectsHost` held no folder: it was this
/// computer's one sandbox that folders attached to, retired on 2026-10-21, and a `sync.json` the agent has not rewritten
/// since may still carry it, so it is still not counted. Pure.
pub fn folders_in(sync_json: &str) -> usize {
    serde_json::from_str::<serde_json::Value>(sync_json)
        .ok()
        .and_then(|value| {
            value.get("pairings")?.as_array().map(|pairings| {
                pairings
                    .iter()
                    .filter(|pairing| {
                        pairing.get("mode").and_then(|mode| mode.as_str()) == Some("sync")
                            && pairing.get("projectsHost").and_then(|host| host.as_bool())
                                != Some(true)
                    })
                    .count()
            })
        })
        .unwrap_or(0)
}

/// Where the passwords this device saved are, in the home of whoever's agent it is.
pub fn keyring_dir() -> PathBuf {
    crate::sandbox::remove::machine_dir()
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(crate::logfile::intentic_home)
        .join("keyring")
}

/// A keyring vault is here: its folder (keyring/src/address.ts), or a hardened one under ProgramData.
fn passwords_here() -> bool {
    #[cfg(windows)]
    if let Some(data) = std::env::var_os("ProgramData") {
        let hardened = PathBuf::from(data).join("Intentic").join("Keyring");
        let named = |entry: std::fs::DirEntry| entry.file_name().to_string_lossy().into_owned();
        if std::fs::read_dir(hardened).is_ok_and(|entries| {
            entries
                .flatten()
                .any(|entry| named(entry).ends_with(".hardened"))
        }) {
            return true;
        }
    }
    keyring_dir().join("vault.json").exists()
}

/// What the caches, downloads and logs take: what both outcomes delete.
fn cache_bytes() -> u64 {
    cache_paths()
        .iter()
        .filter_map(|path| engine::folder_bytes(path))
        .sum()
}

/// ic's caches and logs, and the app's cache folders.
pub fn cache_paths() -> Vec<PathBuf> {
    let home = crate::logfile::intentic_home();
    let mut paths = image_caches();
    paths.extend([
        home.join("engine-cache"),
        home.join("logs"),
        home.join("records-archive"),
        home.join("ic").join("prefetch"),
        // The Docker Desktop installer `ic docker prepare` keeps across runs (prepare/fix.rs).
        temp_dir().join("intentic-docker"),
    ]);
    paths
}

/// The image cache: the whole folder at its usual place, which is Intentic's own. One that `INTENTIC_IMAGE_CACHE` puts
/// somewhere else may be a folder with other things in it, so there only what is an image's cache counts.
fn image_caches() -> Vec<PathBuf> {
    match moved_image_cache() {
        Some(root) => caches_in(&root),
        None => crate::image_cache::cache_root().into_iter().collect(),
    }
}

/// The folders under `root` that are an image's cache.
fn caches_in(root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .filter(|dir| dir.join("state.json").exists() || dir.join("blobs").exists())
        .collect()
}

/// Where `INTENTIC_IMAGE_CACHE` puts the image cache.
pub fn moved_image_cache() -> Option<PathBuf> {
    std::env::var_os("INTENTIC_IMAGE_CACHE")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

pub fn temp_dir() -> PathBuf {
    #[cfg(test)]
    if let Some(home) = crate::world::home() {
        return home.join("tmp");
    }
    std::env::temp_dir()
}

/// What is not Intentic's and stays, named the way a person knows it.
fn stays(engine_here: bool, docker_cli: bool) -> Vec<String> {
    let mut stays = Vec::new();
    if cfg!(windows) {
        if crate::engine::docker_desktop_installed() {
            stays.push("Docker Desktop".to_string());
        }
        if engine_here || Path::new(r"C:\Windows\System32\wsl.exe").exists() {
            stays.push("WSL".to_string());
        }
    } else if docker_cli {
        stays.push("Docker".to_string());
    }
    stays
}

impl Inventory {
    /// The sandboxes' names for a report row: the first three, and how many more.
    pub fn sandbox_list_names(&self) -> String {
        let names: Vec<&str> = self.rows.iter().map(|row| row.slug.as_str()).collect();
        if names.len() <= 3 {
            names.join(", ")
        } else {
            format!("{} and {} more", names[..3].join(", "), names.len() - 3)
        }
    }

    /// The sandboxes as the uninstaller's page lists them: `sandbox-a (4.1 GB), runner-b`.
    pub fn sandbox_list(&self) -> String {
        self.rows
            .iter()
            .map(|row| match row.bytes.filter(|bytes| *bytes > 0) {
                Some(bytes) => format!("{} ({})", row.slug, plan::size(bytes)),
                None => row.slug.clone(),
            })
            .collect::<Vec<_>>()
            .join(", ")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_sandboxes_need_no_docker_disk_usage_query() {
        let rows = rows_with_sizes(Vec::new(), || panic!("nothing needs measuring"));
        assert!(rows.is_empty());
    }

    #[test]
    fn one_disk_usage_query_sizes_every_sandbox_and_preserves_unknown_sizes() {
        let rows = rows_with_sizes(vec!["a".into(), "b".into()], || {
            Some(vec![
                ("intentic-workspace-a".into(), 10),
                ("intentic-history-a".into(), 5),
                ("intentic-workspace-b".into(), 7),
                ("unrelated".into(), 100),
            ])
        });
        assert_eq!(rows[0].slug, "a");
        assert_eq!(rows[0].bytes, Some(15));
        assert_eq!(rows[1].slug, "b");
        assert_eq!(rows[1].bytes, Some(7));
        let unknown = rows_with_sizes(vec!["a".into()], || None);
        assert_eq!(unknown[0].bytes, None);
    }

    #[test]
    fn docker_sizes_are_read_in_its_own_units() {
        assert_eq!(parse_docker_size("0B"), Some(0));
        assert_eq!(parse_docker_size("512kB"), Some(512_000));
        assert_eq!(parse_docker_size("1.5GB"), Some(1_500_000_000));
        assert_eq!(parse_docker_size("N/A"), None);
    }

    #[test]
    fn a_sandboxs_bytes_are_its_data_volumes() {
        let sizes = parse_volume_sizes(
            r#"[{"Name":"intentic-workspace-a","Size":"2GB"},{"Name":"intentic-history-a","Size":"1GB"},{"Name":"intentic-workspace-b","Size":"5GB"},{"Name":"other","Size":"9GB"}]"#,
        )
        .unwrap();
        assert_eq!(slug_bytes(&sizes, "a"), 3_000_000_000);
        assert_eq!(slug_bytes(&sizes, "c"), 0);
    }

    #[test]
    fn only_folder_pairings_count_as_synced_folders() {
        // A retired projects host's folderless pairing, in a sync.json from before 2026-10-21, is not a folder.
        let json = r#"{"pairings":[{"mode":"sync","localDir":"/a"},{"mode":"sync","projectsHost":true},{"mode":"mirror"}]}"#;
        assert_eq!(folders_in(json), 1);
        assert_eq!(folders_in("not json"), 0);
    }

    #[test]
    fn the_supervised_distros_come_from_machine_json() {
        assert_eq!(
            children_of(r#"{"children":["Arch","Ubuntu"]}"#),
            vec!["Arch", "Ubuntu"]
        );
        assert!(children_of("{}").is_empty());
    }

    #[test]
    fn a_moved_image_cache_counts_for_what_is_in_it_of_an_image_and_nothing_beside() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "ghcr.io_intentic_sandbox_stable",
            "half/blobs/sha256",
            "photos/2026",
        ] {
            std::fs::create_dir_all(dir.path().join(name)).unwrap();
        }
        std::fs::write(
            dir.path()
                .join("ghcr.io_intentic_sandbox_stable/state.json"),
            "{}",
        )
        .unwrap();
        std::fs::write(dir.path().join("notes.txt"), "x").unwrap();
        let mut found = caches_in(dir.path());
        found.sort();
        assert_eq!(
            found,
            ["ghcr.io_intentic_sandbox_stable", "half"].map(|name| dir.path().join(name))
        );
    }

    #[test]
    fn records_name_the_sandboxes_when_docker_does_not_answer() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "sandbox-ab12.channel",
            "sandbox-ab12.channel.before",
            "sandbox-runner-x.channel",
            "notes.txt",
        ] {
            std::fs::write(dir.path().join(name), "").unwrap();
        }
        assert_eq!(recorded_slugs(dir.path()), vec!["ab12", "runner-x"]);
    }
}
