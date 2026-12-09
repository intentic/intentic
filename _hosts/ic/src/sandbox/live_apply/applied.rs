use std::path::PathBuf;

use crate::docker;
use crate::logfile::intentic_home;
use crate::sandbox::{container_of, parked_of};

/* WHAT A LIVE APPLY OR A LIVE UPDATE PUT INTO A CONTAINER, as ic remembers it.

The container's own config cannot be changed after it is created: it goes on naming the build it was created from
(SANDBOX_IMAGE, SANDBOX_ENVIRONMENT_HASH, its image), though its files are now the newer build's. So ic keeps a record
beside the sandbox's channel record, `sandbox-<slug>.applied` in its home and a copy on the sandbox's volume
(`/history/.ic/applied`, read when the home one is missing, as mirror.rs does for the channel record), naming the build
whose files the container carries (and, after a live update, update.rs, the base that build was made on). It holds for that one container, by its id: a recreate makes a new container, whose
files are its image's again, and the record stops applying by itself.

While it holds, every recreate takes the newer build as the build the sandbox runs (a reshape, a restart applying a saved
shape, a reinstall), so restarting never takes the applied change back out; the rollback pin of an update pins it; and
tidy keeps it. */

const VOLUME_DIR: &str = "/history/.ic";
const VOLUME_NAME: &str = "applied";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Applied {
    /// The id of the container the build was put into.
    pub container: String,
    /// The build, by the tag a rebuild of the same approved overlay gives it, and by its image id.
    pub image: String,
    pub image_id: String,
    /// The approved overlay's hash: what the container counts as running from now on. None for a stock image a live
    /// update put in (update.rs), which runs no overlay.
    pub hash: Option<String>,
    /// The image the container was created from.
    pub from_image: Option<String>,
    /// The base image the build was made on, by id, when a live update moved it (update.rs): what the container runs
    /// on now, for the rollback pin and the next update's "already current", where its own image names the old one.
    pub base_id: Option<String>,
    /// When, in epoch milliseconds.
    pub at: u64,
}

fn path(slug: &str) -> PathBuf {
    intentic_home().join(format!("sandbox-{slug}.applied"))
}

/// The record's text: `key=value` lines, like the channel record's.
pub fn serialize(applied: &Applied) -> String {
    let mut text = format!(
        "container={}\nimage={}\nimage_id={}\nat={}\n",
        applied.container, applied.image, applied.image_id, applied.at
    );
    for (key, value) in [
        ("hash", &applied.hash),
        ("from_image", &applied.from_image),
        ("base_id", &applied.base_id),
    ] {
        if let Some(value) = value {
            text.push_str(&format!("{key}={value}\n"));
        }
    }
    text
}

/// The record read back; None unless it names a container and a build, and a hash or the base a live update moved
/// it onto. Pure.
pub fn parse(text: &str) -> Option<Applied> {
    let mut applied = Applied::default();
    for line in text.lines() {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = value.trim().to_string();
        match key.trim() {
            "container" => applied.container = value,
            "image" => applied.image = value,
            "image_id" => applied.image_id = value,
            "hash" => applied.hash = Some(value).filter(|v| !v.is_empty()),
            "from_image" => applied.from_image = Some(value).filter(|v| !v.is_empty()),
            "base_id" => applied.base_id = Some(value).filter(|v| !v.is_empty()),
            "at" => applied.at = value.parse().unwrap_or(0),
            _ => {}
        }
    }
    (!applied.container.is_empty()
        && !applied.image.is_empty()
        && !applied.image_id.is_empty()
        && (applied.hash.is_some() || applied.base_id.is_some()))
    .then_some(applied)
}

/// Whether a record speaks for the container whose id is `id`. Pure.
pub fn holds_for(applied: &Applied, id: &str) -> bool {
    !id.is_empty() && applied.container == id
}

/// Writes the record at home, then a copy on the sandbox's volume (best-effort: the home file is the record).
pub fn write(slug: &str, applied: &Applied) -> std::io::Result<()> {
    std::fs::create_dir_all(intentic_home())?;
    let text = serialize(applied);
    std::fs::write(path(slug), &text)?;
    if let Ok(dir) = tempfile::tempdir() {
        let staged = dir.path().join(".ic");
        if std::fs::create_dir_all(&staged).is_ok()
            && std::fs::write(staged.join(VOLUME_NAME), &text).is_ok()
        {
            docker::quiet(&[
                "cp",
                &staged.to_string_lossy(),
                &format!("{}:/history", container_of(slug)),
            ]);
        }
    }
    Ok(())
}

/// Drops the record, at home and on the volume: a live update that went back to the build the container was created
/// from leaves nothing for it to say.
pub fn forget(slug: &str) {
    let _ = std::fs::remove_file(path(slug));
    docker::quiet(&[
        "exec",
        "-u",
        "0",
        &container_of(slug),
        "rm",
        "-f",
        &format!("{VOLUME_DIR}/{VOLUME_NAME}"),
    ]);
}

fn volume_copy(container: &str) -> Option<String> {
    let dir = tempfile::tempdir().ok()?;
    let dest = dir.path().join(VOLUME_NAME);
    docker::cp_out(container, &format!("{VOLUME_DIR}/{VOLUME_NAME}"), &dest)
        .is_none()
        .then(|| std::fs::read_to_string(&dest).ok())
        .flatten()
}

/// What a live apply put into `container` (the sandbox's container, or the one a swap parked), when one did and its
/// build is still on this machine; None for a container no apply touched, which is every container a recreate made
/// since.
pub fn of_container(slug: &str, container: &str) -> Option<Applied> {
    let home = std::fs::read_to_string(path(slug))
        .ok()
        .and_then(|text| parse(&text));
    let id = docker::inspect(container, "{{.Id}}")?;
    let id = id.trim();
    let found = match home {
        Some(applied) if holds_for(&applied, id) => Some(applied),
        _ => volume_copy(container)
            .and_then(|text| parse(&text))
            .filter(|applied| holds_for(applied, id)),
    }?;
    docker::image_exists(&found.image_id).then_some(found)
}

/// The builds live applies put into this sandbox's containers, by tag and by id, for what tidy keeps and what a build
/// must not take with it (recreate.rs `keep_running_build`).
pub fn kept(slug: &str) -> Vec<Applied> {
    [container_of(slug), parked_of(slug)]
        .iter()
        .filter_map(|container| of_container(slug, container))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Applied {
        Applied {
            container: "abc123".into(),
            image: "intentic-sandbox-env-lab:0123456789ab".into(),
            image_id: "sha256:new".into(),
            hash: Some("0123456789abcdef".into()),
            from_image: Some("sha256:old".into()),
            base_id: None,
            at: 42,
        }
    }

    #[test]
    fn the_record_reads_back_as_written() {
        assert_eq!(parse(&serialize(&sample())), Some(sample()));
        let mut bare = sample();
        bare.from_image = None;
        assert_eq!(parse(&serialize(&bare)), Some(bare));
        // A stock image a live update put in: no overlay, the base it moved onto.
        let mut stock = sample();
        stock.hash = None;
        stock.base_id = Some("sha256:base".into());
        assert_eq!(parse(&serialize(&stock)), Some(stock));
    }

    #[test]
    fn a_record_missing_what_it_is_about_reads_as_none() {
        assert_eq!(parse("image=x\nhash=y\nimage_id=z\n"), None);
        assert_eq!(parse("container=c\nimage=x\nimage_id=z\n"), None);
        assert_eq!(parse(""), None);
    }

    #[test]
    fn it_holds_only_for_the_container_it_names() {
        assert!(holds_for(&sample(), "abc123"));
        assert!(!holds_for(&sample(), "def456"));
        assert!(!holds_for(&Applied::default(), ""));
    }
}
