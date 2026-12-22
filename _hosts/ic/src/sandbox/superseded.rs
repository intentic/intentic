use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::docker::{self, Asked};
use crate::engine::moves::{IMAGE_SOURCE_LABEL, INTENTIC_SOURCE, SANDBOX_REPOSITORY};
use crate::logfile::intentic_home;
use crate::sandbox::lock::{self, Wait};
use crate::sandbox::tidy::owner_of;
use crate::sandbox::{identity, inside, trash, CONTAINER_PREFIX, MOVED_SUFFIX, PARKED_SUFFIX};

/* THE RELEASES AN UPDATE LEAVES BEHIND (2026-12-22). A release moves `ghcr.io/intentic/sandbox:stable`, and the pull
that takes it (an update, or the background prepare of each release whether or not it is ever applied) leaves the image
the tag named before with no name at all. So does the `tools` image a layered build pulls by digest (layered.rs), and a
rollback pin whose tag tidy removed. Nothing took any of them: tidy knew only ic's own tags and the overlay builds a
rebuild left dangling, so every release kept another ~3 GB per-commit stage, and the whole image when `tools` moved, until
the disk ran short and the updates themselves stopped.

An image goes only when all of this holds:

- it has no tag, and it is ours: docker holds it under ghcr.io/intentic/sandbox's digest, or, where docker keeps no digest
  for an image that lost its tag (the containerd store, Docker's default), the registry serves that very id. So what goes
  can always be pulled again, and a person's own build, one made FROM ours included, is never taken for a release;
- no container on the engine runs it: running, stopped, parked, in the trash, moved away, or anybody else's;
- no record names it: this home's, and the copies each sandbox's volume carries, whichever side keeps the sandbox (the
  release a live update put in is named there and nowhere else, live_apply/applied.rs);
- no image that stays is built on it or names it (an environment build names its base, a release its `tools`);
- it was already unused at a round a day ago, so an update, a move or a pull under way on any side keeps what it holds;
- no other ic run holds a sandbox here.

A question docker does not answer ends the step for this round, and `docker rmi` runs without -f, so docker's own refusal
stands behind all of it.

An engine this device's sandboxes moved off is cleared by the same rule (engine/moves.rs), where ic's own tags of
sandboxes no longer there go too ([`left_behind`]). */

/// How long an image must have been seen unused before it goes: short of a day, so the daily round after the one that
/// first saw it takes it whatever minute it runs at.
pub(crate) const GRACE_MS: u64 = 20 * 60 * 60 * 1000;

/// The longest one docker read here may take.
const LIMIT: Duration = Duration::from_secs(60);

/// Images inspected in one call: a command line of ids stays far below Windows' 32,767 characters.
const AT_ONCE: usize = 100;

/// The hex characters of an id that name it: what ic's own pin tags carry.
const SHORT_ID: usize = 12;

/// The files on a sandbox's volume that name images (mirror.rs, live_apply/applied.rs).
const VOLUME_RECORDS: [&str; 3] = [
    "/history/.ic/channel",
    "/history/.ic/channel.before",
    "/history/.ic/applied",
];

type Answer<T> = std::result::Result<T, String>;

/// One docker question, of whichever engine: what it printed, or why there is no answer.
pub(crate) type Ask<'a> = &'a dyn Fn(&[&str]) -> Answer<String>;

/// What the step did, or in a dry run would do.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Swept {
    Removed(Vec<String>),
    /// Nothing was removed, and why.
    Skipped(String),
}

impl Default for Swept {
    fn default() -> Self {
        Swept::Removed(Vec::new())
    }
}

/// One image, as far as this step reads it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Image {
    id: String,
    /// Its tags. A digest reference is none: the containerd store lists one among them.
    tags: Vec<String>,
    /// `repository@sha256:…`.
    digests: Vec<String>,
    /// Its config as JSON: its labels and its environment, which are what name other images.
    config: String,
    source: Option<String>,
    /// An environment build of ic's, by the base it names (identity.rs).
    environment: bool,
    layers: Vec<String>,
}

impl Image {
    /// Out of one `docker image inspect` object. Pure.
    pub(crate) fn from_inspect(value: &Value) -> Option<Image> {
        let strings = |value: &Value| -> Vec<String> {
            value
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|entry| entry.as_str().map(str::to_string))
                .collect()
        };
        Some(Image {
            id: value["Id"].as_str()?.to_string(),
            tags: strings(&value["RepoTags"])
                .into_iter()
                .filter(|tag| !tag.contains('@') && tag != "<none>:<none>")
                .collect(),
            digests: strings(&value["RepoDigests"])
                .into_iter()
                .filter(|digest| digest != "<none>@<none>")
                .collect(),
            config: value["Config"].to_string(),
            source: value["Config"]["Labels"][IMAGE_SOURCE_LABEL]
                .as_str()
                .map(str::to_string),
            environment: value["Config"]["Labels"][identity::BASE_ID_LABEL].is_string(),
            layers: strings(&value["RootFS"]["Layers"]),
        })
    }

    /// The digests and the id something may name it by, each short enough to match a full one or a pin's tag. Pure.
    fn names(&self) -> Vec<&str> {
        std::iter::once(self.id.as_str())
            .chain(
                self.digests
                    .iter()
                    .filter_map(|entry| entry.split_once('@').map(|(_, digest)| digest)),
            )
            .filter_map(|name| name.strip_prefix("sha256:"))
            .filter_map(|hex| hex.get(..SHORT_ID))
            .collect()
    }

    fn named_in(&self, text: &str) -> bool {
        self.names().iter().any(|name| text.contains(name))
    }

    /// Whether docker holds it under the sandbox repository's digest and no other's. Pure.
    fn ours_by_digest(&self) -> bool {
        !self.digests.is_empty()
            && self
                .digests
                .iter()
                .all(|entry| entry.split('@').next() == Some(SANDBOX_REPOSITORY))
    }

    /// Whether it may be a release that lost its tag: untagged, and ours by its digest, or with no digest and the source
    /// a release names (which an image made FROM one inherits, hence the registry's word before it goes). Pure.
    pub(crate) fn superseded(&self) -> bool {
        self.tags.is_empty()
            && (self.ours_by_digest()
                || (self.digests.is_empty() && self.source.as_deref() == Some(INTENTIC_SOURCE)))
    }

    /// How the report names it: by its first tag, else as the release it was.
    fn reference(&self) -> String {
        if let Some(tag) = self.tags.first() {
            return tag.clone();
        }
        let hex = self.id.trim_start_matches("sha256:");
        format!(
            "{SANDBOX_REPOSITORY}@sha256:{}",
            hex.get(..SHORT_ID).unwrap_or(hex)
        )
    }
}

/// The candidates nothing holds: not `held` itself, and neither named by nor under an image that stays. A candidate that
/// is held holds what it names in turn (a release a stopped sandbox runs keeps its `tools`), so this runs until no more
/// are kept. Pure.
pub(crate) fn unheld<'a>(
    images: &'a [Image],
    candidate: &dyn Fn(&Image) -> bool,
    held: &dyn Fn(&Image) -> bool,
) -> Vec<&'a Image> {
    let (mut loose, mut stays): (Vec<&Image>, Vec<&Image>) = images
        .iter()
        .partition(|image| candidate(image) && !held(image));
    let mut from = 0;
    while from < stays.len() {
        let newly: Vec<&Image> = stays[from..].to_vec();
        from = stays.len();
        let (kept, left): (Vec<&Image>, Vec<&Image>) = loose.into_iter().partition(|image| {
            newly.iter().any(|stay| {
                image.named_in(&stay.config) || identity::is_built_on(&stay.layers, &image.layers)
            })
        });
        stays.extend(kept);
        loose = left;
    }
    loose
}

/// The images every container on the engine runs, whoever's it is and whatever its state. `docker ps` prints no image
/// id (its format has no such field), so the containers are inspected; one that went between the two calls fails the
/// second, and both are asked again.
pub(crate) fn container_images(ask: Ask) -> Answer<HashSet<String>> {
    let mut last = String::new();
    for _ in 0..3 {
        let ids = ask(&["ps", "-aq", "--no-trunc"])?;
        let ids: Vec<&str> = lines(&ids).collect();
        match inspected(
            ask,
            &["container", "inspect", "--format", "{{.Image}}"],
            &ids,
        ) {
            Ok(said) => return Ok(lines(&said).map(str::to_string).collect()),
            Err(why) => last = why,
        }
    }
    Err(last)
}

/// Every image on the engine, the untagged ones too.
fn images(ask: Ask) -> Answer<Vec<Image>> {
    let ids = ask(&["image", "ls", "--all", "--quiet", "--no-trunc"])?;
    let mut ids: Vec<&str> = lines(&ids).collect();
    ids.sort_unstable();
    ids.dedup();
    let said = inspected(ask, &["image", "inspect", "--format", "{{json .}}"], &ids)?;
    lines(&said)
        .map(|line| {
            serde_json::from_str::<Value>(line)
                .ok()
                .as_ref()
                .and_then(Image::from_inspect)
                .ok_or_else(|| "docker described an image in no form this reads".to_string())
        })
        .collect()
}

/// `command` over `ids`, [`AT_ONCE`] at a time.
fn inspected(ask: Ask, command: &[&str], ids: &[&str]) -> Answer<String> {
    let mut said = String::new();
    for some in ids.chunks(AT_ONCE) {
        said.push_str(&ask(&[command, some].concat())?);
        said.push('\n');
    }
    Ok(said)
}

fn lines(said: &str) -> impl Iterator<Item = &str> {
    said.lines().map(str::trim).filter(|line| !line.is_empty())
}

/// Every record that may name an image: the ones in this home, and the copies on the volume of every sandbox on the
/// engine, whichever side keeps it (its container, a parked one, one moved away or in the trash). `docker cp … -` prints
/// the file inside a tar, which is text enough to look an id up in.
fn records(ask: Ask, home: &Path) -> Answer<Vec<String>> {
    let mut texts = Vec::new();
    let entries = match std::fs::read_dir(home) {
        Ok(entries) => Some(entries),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(format!("could not read {}: {err}", home.display())),
    };
    for entry in entries.into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let record = name.starts_with("sandbox-")
            && [".channel", ".channel.before", ".applied"]
                .iter()
                .any(|suffix| name.ends_with(suffix));
        if record {
            texts.push(
                std::fs::read_to_string(entry.path())
                    .map_err(|err| format!("could not read {name}: {err}"))?,
            );
        }
    }
    let containers = ask(&["ps", "-a", "--no-trunc", "--format", "{{.ID}}\t{{.Names}}"])?;
    for line in lines(&containers) {
        let (id, names) = line.split_once('\t').unwrap_or((line, ""));
        let sandbox = names.split(',').any(|name| {
            name.starts_with(CONTAINER_PREFIX) || name.starts_with(trash::TRASH_PREFIX)
        });
        if !sandbox {
            continue;
        }
        for path in VOLUME_RECORDS {
            match ask(&["cp", &format!("{id}:{path}"), "-"]) {
                Ok(text) => texts.push(text),
                Err(why) if inside::absent(&why) => {}
                Err(why) => return Err(why),
            }
        }
    }
    Ok(texts)
}

/// What earlier rounds found unused, by image id.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Seen(BTreeMap<String, Sighting>);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Sighting {
    /// When it was first found unused, and at every round since.
    since: u64,
    /// The registry does not know it: an image built here, never asked about again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    built_here: bool,
}

/// The sightings kept; none when the file is not there or does not read, which only starts the wait again.
fn read_seen(path: &Path) -> Seen {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_seen(path: &Path, seen: &Seen) -> Answer<()> {
    let failed = |err: String| format!("could not write {}: {err}", path.display());
    if seen.0.is_empty() {
        return match std::fs::remove_file(path) {
            Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(failed(err.to_string())),
            _ => Ok(()),
        };
    }
    let text = serde_json::to_string(seen).map_err(|err| failed(err.to_string()))?;
    let dir = path.parent().unwrap_or(Path::new("."));
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|err| failed(err.to_string()))?;
    std::io::Write::write_all(&mut file, text.as_bytes()).map_err(|err| failed(err.to_string()))?;
    file.persist(path)
        .map_err(|err| failed(err.error.to_string()))?;
    Ok(())
}

/// The sightings after a round that found `unused`: what was seen before keeps its moment, what is used again or gone is
/// forgotten. Pure.
fn sighted(before: Seen, unused: &[&Image], now: u64) -> Seen {
    Seen(
        unused
            .iter()
            .map(|image| {
                let sighting = before.0.get(&image.id).cloned().unwrap_or(Sighting {
                    since: now,
                    built_here: false,
                });
                (image.id.clone(), sighting)
            })
            .collect(),
    )
}

/// Remove the releases nothing uses any more (the module's comment has the rule). `sandboxes` are the ones on this
/// engine, held for as long as this looks and removes: a flow on one of them may be about to use an image that looks
/// unused.
pub fn sweep(dry_run: bool, sandboxes: &[String]) -> Swept {
    let mut held = Vec::new();
    if !dry_run {
        for slug in sandboxes {
            match lock::hold(slug, Wait::Skip) {
                Ok(Some(lock)) => held.push(lock),
                _ => return Swept::Skipped(format!("another ic run holds {slug}")),
            }
        }
    }
    let round = Round {
        ask: &|args| match docker::ask(args, LIMIT) {
            Asked::Said(said) => Ok(said),
            Asked::Refused(why) => Err(why.trim().to_string()),
            Asked::Silent => Err("docker did not answer in time".to_string()),
        },
        published: &crate::image_cache::published,
        home: &intentic_home(),
        seen: "unused-images.json",
        now: crate::sandbox::now_ms(),
        grace: GRACE_MS,
        dry_run,
    };
    match round.run(&Image::superseded) {
        Ok(removed) => Swept::Removed(removed),
        Err(why) => Swept::Skipped(why),
    }
}

/// One look at one engine.
pub(crate) struct Round<'a> {
    pub(crate) ask: Ask<'a>,
    /// Whether the registry serves an id (image_cache.rs `published`).
    pub(crate) published: &'a dyn Fn(&str) -> Answer<bool>,
    pub(crate) home: &'a Path,
    /// The file in `home` that keeps this engine's sightings.
    pub(crate) seen: &'a str,
    pub(crate) now: u64,
    /// How long an image must have been seen unused.
    pub(crate) grace: u64,
    pub(crate) dry_run: bool,
}

impl Round<'_> {
    /// Remove every `candidate` nothing holds, answering what went (in a dry run, what would).
    pub(crate) fn run(&self, candidate: &dyn Fn(&Image) -> bool) -> Answer<Vec<String>> {
        let ledger = self.home.join(self.seen);
        let images = images(self.ask)?;
        if !images.iter().any(candidate) {
            if !self.dry_run {
                write_seen(&ledger, &Seen::default())?;
            }
            return Ok(Vec::new());
        }
        let running = container_images(self.ask)?;
        let records = records(self.ask, self.home)?;
        let held = |image: &Image| {
            running.contains(&image.id) || records.iter().any(|text| image.named_in(text))
        };
        let unused = unheld(&images, candidate, &held);
        let mut seen = sighted(read_seen(&ledger), &unused, self.now);
        if !self.dry_run {
            // Before anything goes: a home that cannot keep the sightings never gets past the first one.
            write_seen(&ledger, &seen)?;
        }
        let going = self.going(&unused, &mut seen);
        // Asked again over the ones that go: one that waits another round holds what it is built on until then.
        let gone = unheld(&images, &|image| going.contains(&image.id), &held);
        let mut removed = Vec::new();
        for image in gone {
            if self.dry_run || self.remove(image) {
                removed.push(image.reference());
                seen.0.remove(&image.id);
            }
        }
        if !self.dry_run {
            write_seen(&ledger, &seen)?;
        }
        Ok(removed)
    }

    /// Which of the `unused` go now: seen unused long enough, and known to be a release or a build ic made. The registry
    /// is asked about an untagged image docker keeps no digest for, once for an image it does not know.
    fn going(&self, unused: &[&Image], seen: &mut Seen) -> HashSet<String> {
        let mut going = HashSet::new();
        let mut registry_answers = true;
        for image in unused {
            let Some(sighting) = seen.0.get_mut(&image.id) else {
                continue;
            };
            if sighting.built_here || self.now.saturating_sub(sighting.since) < self.grace {
                continue;
            }
            let known = !image.tags.is_empty() || image.ours_by_digest() || image.environment;
            if !known {
                if !registry_answers {
                    continue;
                }
                match (self.published)(&image.id) {
                    Ok(true) => {}
                    Ok(false) => {
                        sighting.built_here = true;
                        continue;
                    }
                    // Offline, or a registry that did not answer: asked again at the next round, not once per image.
                    Err(_) => {
                        registry_answers = false;
                        continue;
                    }
                }
            }
            going.insert(image.id.clone());
        }
        going
    }

    /// Remove one image: by its tags, or by its id when it has none. Each is looked at once more first, since the reads
    /// and the registry took their time: a tag that names another image now, or one it got meanwhile, is somebody's use.
    fn remove(&self, image: &Image) -> bool {
        let still = |name: &str| {
            (self.ask)(&["image", "inspect", "--format", "{{json .}}", name])
                .ok()
                .and_then(|said| serde_json::from_str::<Value>(said.trim()).ok())
                .as_ref()
                .and_then(Image::from_inspect)
                .is_some_and(|now| now.id == image.id && now.tags == image.tags)
        };
        if image.tags.is_empty() {
            return still(&image.id) && (self.ask)(&["rmi", &image.id]).is_ok();
        }
        still(&image.tags[0])
            && image
                .tags
                .iter()
                .all(|tag| (self.ask)(&["rmi", tag]).is_ok())
    }
}

/// Which images on an engine this device's sandboxes moved off are ic's to take away: the releases with no tag, and
/// ic's own tags, of the sandbox repository or of a sandbox's builds and pins (tidy.rs `owner_of`). `containers` are the
/// names of every container there. A sandbox with any container left there (a copy still in its days, one in the trash)
/// keeps its own tags, and while one still lives there (another side's of this computer, say) the repository's tags stay
/// too: its next update or restart may read them. Pure.
pub(crate) fn left_behind(containers: &[String]) -> impl Fn(&Image) -> bool {
    let mut present: HashSet<String> = HashSet::new();
    let mut lived_in = false;
    for name in containers {
        if let Some(slug) = name.strip_prefix(trash::TRASH_PREFIX) {
            present.insert(slug.to_string());
        } else if let Some(rest) = name.strip_prefix(CONTAINER_PREFIX) {
            let moved = rest.strip_suffix(MOVED_SUFFIX);
            lived_in |= moved.is_none();
            present.insert(
                moved
                    .or_else(|| rest.strip_suffix(PARKED_SUFFIX))
                    .unwrap_or(rest)
                    .to_string(),
            );
        }
    }
    move |image| {
        let ours = |tag: &String| match owner_of(tag) {
            Some((slug, _)) => !present.contains(&slug),
            None => {
                !lived_in
                    && tag
                        .strip_prefix(SANDBOX_REPOSITORY)
                        .is_some_and(|rest| rest.starts_with(':'))
            }
        };
        image.superseded() || (!image.tags.is_empty() && image.tags.iter().all(ours))
    }
}

#[cfg(test)]
#[path = "superseded_tests.rs"]
mod tests;
