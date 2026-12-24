use std::path::PathBuf;

use crate::docker::{self, Asked};
use crate::logfile::intentic_home;
use crate::sandbox::{container_of, copied, parked_of};
use crate::util::{Fail, Result};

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
    // The copy on the volume is the sandbox's own to write, and these two go onto docker's command line.
    let is_name = |text: &str| !text.is_empty() && !text.starts_with('-');
    (!applied.container.is_empty()
        && is_name(&applied.image)
        && is_name(&applied.image_id)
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

/// The build put into this very container (the sandbox's container, or the one a swap parked), while it is still on this
/// machine; None when it runs the image it was made from, which every container a recreate made since does. Refused where
/// neither can be told, or a recreate would put the container back onto the older build.
pub fn of_container(slug: &str, container: &str) -> Result<Option<Applied>> {
    build_in(slug, container).map_err(|why| {
        Fail(format!(
            "{why}, so nothing was changed. Run it again once docker answers."
        ))
    })
}

/// [`of_container`] for a caller that has another way on: the failure is only the reason, without a full stop.
pub fn build_in(slug: &str, container: &str) -> std::result::Result<Option<Applied>, String> {
    let untold = |why: String| format!("ic could not tell which build {container} runs ({why})");
    let Some(id) = docker::container_read(container, "{{.Id}}").map_err(untold)? else {
        return Ok(None);
    };
    let holds = |text: &str| parse(text).filter(|applied| holds_for(applied, id.trim()));
    let home = match std::fs::read_to_string(path(slug)) {
        Ok(text) => holds(&text),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(untold(format!("{}: {err}", path(slug).display()))),
    };
    let found = match home {
        Some(applied) => Some(applied),
        None => copied::text(container, &format!("{VOLUME_DIR}/{VOLUME_NAME}"))
            .map_err(|err| untold(err.0))?
            .and_then(|text| holds(&text)),
    };
    let Some(applied) = found else {
        return Ok(None);
    };
    Ok(on_machine(&applied.image_id)
        .map_err(untold)?
        .then_some(applied))
}

/// Whether docker holds the image `id`.
fn on_machine(id: &str) -> std::result::Result<bool, String> {
    match docker::ask(&["image", "inspect", id], docker::READ_LIMIT) {
        Asked::Said(_) => Ok(true),
        Asked::Refused(why) => {
            let said = why.to_ascii_lowercase();
            if said.contains("no such image") || said.contains("no such object") {
                Ok(false)
            } else {
                Err(why)
            }
        }
        Asked::Silent => Err("docker did not answer in time".to_string()),
    }
}

/// The builds live applies put into this sandbox's containers, its own and one a swap parked: what tidy keeps, and what a
/// build must not take with it (recreate.rs `keep_running_build`). Refused where they cannot be read: a tidy that took
/// that for none would remove the image a container runs on.
pub fn kept(slug: &str) -> Result<Vec<Applied>> {
    let mut all = Vec::new();
    for container in [container_of(slug), parked_of(slug)] {
        all.extend(of_container(slug, &container)?);
    }
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{Reply, World};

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

    #[test]
    fn an_option_in_place_of_an_image_is_no_record() {
        // The copy on the volume is the sandbox's to write, and these two go onto docker's command line.
        assert_eq!(
            parse("container=c\nhash=y\nimage=--privileged\nimage_id=z\n"),
            None
        );
        assert_eq!(
            parse("container=c\nhash=y\nimage=x\nimage_id=-v/:/host\n"),
            None
        );
    }

    #[test]
    fn a_docker_that_does_not_answer_is_a_reason_and_a_refusal_for_who_has_no_other_way_on() {
        let world = World::new();
        world.docker.refused("container inspect", "injected");
        world.docker.refused("ps", "injected");
        assert_eq!(
            build_in("lab", "c").unwrap_err(),
            "ic could not tell which build c runs (injected)"
        );
        assert_eq!(of_container("lab", "c").unwrap_err().0, "ic could not tell which build c runs (injected), so nothing was changed. Run it again once docker answers.");
    }

    #[test]
    fn the_volumes_copy_is_believed_only_as_a_plain_file_about_this_very_container() {
        let world = World::new();
        let applied = Applied {
            container: "id".into(),
            ..sample()
        };
        world.docker.said("container inspect", "id\n");
        world.docker.said("image inspect", "[]");
        let copy = "cp intentic-sandbox-lab:/history/.ic/applied";
        world.docker.copies(copy, serialize(&applied));
        let read = || of_container("lab", "intentic-sandbox-lab");
        assert_eq!(read().unwrap(), Some(applied.clone()));
        world.docker.copies(copy, serialize(&sample()));
        assert_eq!(read().unwrap(), None);
        #[cfg(unix)]
        {
            let own = world.home().join("own");
            std::fs::write(&own, serialize(&applied)).unwrap();
            world
                .docker
                .on(copy, Reply::Linked(own.to_string_lossy().into_owned()));
            assert!(read().is_err());
        }
    }
}
