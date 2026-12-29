use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::docker::{self, Target};
use crate::engine::moves;
use crate::logfile::intentic_home;
use crate::sandbox::{container_of, inside, is_slug, lock, now_ms, takeover};
use crate::util::{bail, visible, Fail, Result};

pub mod arrival;
#[cfg(all(test, unix))]
mod channel_tests;
#[cfg(all(test, unix))]
mod cut_off_tests;
pub mod delta;
pub mod from_backup;
pub mod idle;
mod into;
mod meet;
mod out;
mod receive;
pub mod stream;
mod warm;
#[cfg(all(test, unix))]
mod warm_tests;
pub mod wire;

pub use into::{run as move_in, InArgs};
pub use out::{run as move_out, OutArgs};

/* MOVING ONE SANDBOX TO ANOTHER OF THE OWNER'S COMPUTERS (2026-11-11). The owner moved "translations" from rog (Windows,
run by ic) to z440 (Linux, Compose under Komodo) by hand: SSH, a tar of each Docker volume, the at-rest key copied
across, a Compose file written from memory, both copies stopped by hand. This is that, as two ic runs the machine agents
start for the calling sandbox's daemon (`sandboxes move`), and nothing else touches the bytes:

  source  `ic sandbox move-out <slug> --plan-only`      what would move, how big (read-only, for the owner's card)
  target  `ic sandbox move-in <slug> --plan -`          checks, pulls and builds while the source still runs, then
                                                        listens and prints its public key; receives; creates; starts
  target  `ic sandbox move-in <slug> --peer <key>`      the source's public key, handed to the waiting run (a file)
  source  `ic sandbox move-out <slug> --peer <key> …`   dials (or listens for the relay), stops the sandbox held, sends
                                                        one stream, waits for the target's verdict, parks its copy

The stream (wire.rs) is one encrypted channel, agreed with hkem/1 (X25519 + ML-KEM-1024) from both sides' keys: the manifest (the container's whole inspect, env included, the channel
record), the at-rest and backup keys, and each volume as a tar checked file by file on arrival (engine/moves.rs's
manifest), the image itself only when the target could not make it from a registry or its recipe. The target makes the
sandbox through the run contract stamped as ITS OWN (this machine's side, label and engine), or as a Compose folder
(compose_out.rs), writes the takeover marker (takeover.rs) so the platform makes it the active host, starts it and waits
for its tunnel. Only then does the source rename its copy `<container>.moved`, kept for engine/moves.rs's KEEP_DAYS and
removed by the same cleanup an engine move's copies are.

Failure anywhere before the target's verdict undoes both halves, each on its own: the target removes what it made, the
source starts its sandbox again. Each run is detached from the agent that started it and journals itself here with a
heartbeat; a run that died (a reboot mid-copy) is undone by the next `ic sandbox move-*` or `ic sandbox tidy` once its
process is gone. Every step that changes this computer is written down before it is taken, so that an ic that finds the
run gone knows what it may have left. The one state that is never undone blindly is a source that sent everything and
never heard back: the target may be up, so it stays stopped and says so (`ic sandbox start` brings it back). Only one of
the two computers may run it in the end, so the target settles that at home first: the sandbox is up and this move's
entry closed before the source hears that it is, and what was made is gone before the source hears that it failed. */

/* THE WARM MOVE (2026-12-09, `sandbox-move-warm`). Stopped for the whole copy, a sandbox of 40 GB was offline for most of
an hour, and the owner wants to drag one between computers without a second thought. So when both ics speak it (the
target's ready Ack says `warm`, and the source's first manifest says it is going warm: an older peer on either side
never sees anything new and gets the cold move above, unchanged), the source copies while the sandbox still runs:

  warm      a look at each volume (delta.rs: one `find`, sorted), then exactly the paths it listed, through tar, into a
            new volume on the target; `waiting-idle` then holds, with `--when-idle`, until the sandbox's heartbeat says
            no turn runs (idle.rs), sending what changed every ten minutes so the last pass stays small
  stopping  the sandbox stops here, and only here
  sending   the final manifest, the keys, and per volume a look under stop: what it removed since the last look, then
            what it added or changed, then its manifest, which the target checks its whole volume against (its own look,
            through the same delta.rs); the verdict as before

A failure before the stop leaves the sandbox running (the source tells the target why, and the target removes what it
made); after it, the same undo as a cold move. The target keeps the look it checked each volume by as its ARRIVAL
(arrival.rs): it describes, ctime for ctime, the volumes as they arrived, which are exactly what the computer they came
from keeps as its `.moved` copy. So when the sandbox moves BACK while that copy is kept, the target offers it (`base`,
with the move that left it) and the source, holding the arrival of that very move, takes its arrival as the first
look's "before": only what changed since it arrived crosses, the target applying it onto its own kept volumes. The kept
copy is then the sandbox's own (its `.moved` containers removed, its journal entry closed so cleanup never reaches the
volumes); a move that fails after taking it removes it, as a cold move back always did before it started. */

/// The plan's and the manifest's format.
pub const VERSION: u32 = 1;
/// How long a run without a heartbeat is taken for dead.
const STALE_MS: u64 = 10 * 60 * 1000;
/// How often a running move says it is alive.
const BEAT: Duration = Duration::from_secs(30);

/// What would move, read off the source before anything stops: the owner's card shows its size, and the target prepares
/// from it while the sandbox still runs. Carries no secret: the env and the keys travel only inside the stream.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub v: u32,
    pub slug: String,
    /// The image the container runs (SANDBOX_IMAGE).
    pub image: String,
    /// The base it was built on (SANDBOX_BASE_IMAGE), the image itself for a stock sandbox.
    pub base_image: String,
    /// `repo@sha256:…` the base was pulled as, when a registry holds it.
    #[serde(default)]
    pub base_digest: Option<String>,
    /// The same for the image, when it is a registry's own (a stock sandbox).
    #[serde(default)]
    pub image_digest: Option<String>,
    /// The overlay recipe that builds `image` on `base_image`, when one was found whose hash the image's tag names.
    #[serde(default)]
    pub recipe: Option<String>,
    /// The image goes inside the stream: neither a registry nor a recipe can make it on the other computer. Read off
    /// the plan by the target; the stream itself carries the image when the target's go-ahead asks for it.
    #[serde(default)]
    pub carry_image: bool,
    pub volumes: Vec<PlanVolume>,
    /// Everything the stream will carry, in bytes (volumes, and the image when carried).
    pub bytes: u64,
    pub running: bool,
    /// The id of the at-rest key the container mounts (at_rest.rs `key_id_of`), so the target refuses before anything
    /// stops when it already holds a different key for this sandbox.
    #[serde(default)]
    pub key_id: Option<String>,
    #[serde(default)]
    pub backup_key: bool,
    /// Its reach probe said `reachable` when planned: the target then waits for its tunnel before calling it up.
    #[serde(default)]
    pub reachable: bool,
    pub ic_version: String,
    /// The source's label, for the target's words and the journal.
    pub from: String,
    /// The source engine's processor architecture (`docker info`'s: x86_64, aarch64), when it answered. A target of
    /// another one asks for the sandbox's Nix store to stay behind (`leaves_nix_behind`).
    #[serde(default)]
    pub arch: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanVolume {
    pub name: String,
    pub destination: String,
    /// Holds a Docker engine's own data: copied by a helper that may read its marks (engine/moves.rs DOCKER_DATA).
    pub docker_data: bool,
    pub bytes: u64,
    #[serde(default)]
    pub labels: BTreeMap<String, String>,
}

/// The first record of the stream: the plan as it stands now that the sandbox is stopped, and what only the stream may
/// carry.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub v: u32,
    pub move_id: String,
    pub plan: Plan,
    /// The sandbox container's whole `docker inspect`, its env (CONNECT_TOKEN, SANDBOX_GRANT) included.
    pub inspect: Value,
    /// The channel record's text (record.rs `serialize`).
    #[serde(default)]
    pub record: Option<String>,
    /// (2026-12-09) Present on a warm move only: the source goes warm (the first manifest, sent while it runs), or
    /// this is the manifest under stop (`final`). An older target never reads it: it never offered the warm move.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warm: Option<Warm>,
}

/// What a warm move's manifest says beyond a cold one's.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Warm {
    /// The manifest of the sandbox under stop: every volume's last section is checked against it.
    #[serde(default, rename = "final")]
    pub last: bool,
    /// The volumes the source sends only the changes of, onto the copy the target kept (its offered `base`).
    #[serde(default)]
    pub base: Vec<String>,
}

/// Whether the plan the target prepared from still describes what arrived. Pure.
pub fn same_sandbox(planned: &Plan, arrived: &Plan) -> Option<String> {
    if planned.slug != arrived.slug {
        return Some(format!(
            "the stream carries {}, not {}.",
            arrived.slug, planned.slug
        ));
    }
    if planned.image != arrived.image {
        return Some(format!(
            "{} changed its image since the move was planned ({} → {}).",
            planned.slug, planned.image, arrived.image
        ));
    }
    // The plan reached this computer through the sandbox that asked for the move; the stream comes from the computer
    // itself. What was pulled from the plan's word has to be what the source runs.
    if planned.base_image != arrived.base_image
        || planned.base_digest != arrived.base_digest
        || planned.image_digest != arrived.image_digest
    {
        return Some(format!(
            "{}'s image was built or pulled again since the move was planned.",
            planned.slug
        ));
    }
    let names = |plan: &Plan| {
        plan.volumes
            .iter()
            .map(|v| (v.name.clone(), v.destination.clone()))
            .collect::<Vec<_>>()
    };
    if names(planned) != names(arrived) {
        return Some(format!(
            "{}'s volumes changed since the move was planned.",
            planned.slug
        ));
    }
    if planned.key_id != arrived.key_id {
        return Some(format!(
            "{}'s at-rest key changed since the move was planned.",
            planned.slug
        ));
    }
    None
}

/// A text of the other computer's for a message: nothing a terminal acts on, and no more than `most` of it.
pub(super) fn quoted(text: &str, most: usize) -> String {
    crate::sandbox::fix::model::clip(&visible(text), most)
}

/// Why a plan that came from somewhere else is not acted on: every name in it goes on a docker command line, where one
/// that begins with a dash is an option and one with a slash is a folder of this computer. Pure.
pub fn unusable(plan: &Plan) -> Option<String> {
    if !is_slug(&plan.slug) {
        return Some(format!(
            "'{}' is not a sandbox name.",
            quoted(&plan.slug, 80)
        ));
    }
    for image in [&plan.image, &plan.base_image] {
        if !is_reference(image) {
            return Some(format!(
                "the plan names an image that is none ('{}').",
                quoted(image, 80)
            ));
        }
    }
    for digest in [&plan.base_digest, &plan.image_digest]
        .into_iter()
        .flatten()
    {
        if !is_reference(digest) || !digest.contains("@sha256:") {
            return Some(format!(
                "the plan names a digest that is none ('{}').",
                quoted(digest, 80)
            ));
        }
    }
    let mut seen: Vec<&str> = Vec::new();
    for volume in &plan.volumes {
        if !is_volume_name(&volume.name) || seen.contains(&volume.name.as_str()) {
            return Some(format!(
                "the plan names a volume that is none ('{}').",
                quoted(&volume.name, 80)
            ));
        }
        if !volume.destination.starts_with('/') || volume.destination.contains(':') {
            return Some(format!(
                "the plan mounts {} in no place a container has.",
                volume.name
            ));
        }
        seen.push(&volume.name);
    }
    None
}

/// An image as docker takes one: no option, no space, nothing a shell or a flag would read.
fn is_reference(image: &str) -> bool {
    starts_plainly(image) && image.len() <= 512 && all(image, "._-/:@")
}

/// What docker allows a volume to be called.
fn is_volume_name(name: &str) -> bool {
    starts_plainly(name) && name.len() <= 255 && all(name, "_.-")
}

fn starts_plainly(text: &str) -> bool {
    text.starts_with(|first: char| first.is_ascii_alphanumeric())
}

/// Whether `text` is letters, digits and `more` alone.
fn all(text: &str, more: &str) -> bool {
    text.chars()
        .all(|c| c.is_ascii_alphanumeric() || more.contains(c))
}

/// The container is made from the inspect, which may mount no volume beside those that were asked for.
pub(super) fn refuse_unplanned(plan: &Plan, inspect: &Value) -> Result<()> {
    for (name, destination) in moves::named_volumes(inspect) {
        let planned = plan
            .volumes
            .iter()
            .any(|volume| volume.name == name && volume.destination == destination);
        if !planned {
            bail!(
                "{}'s volumes changed since the move was planned.",
                plan.slug
            );
        }
    }
    Ok(())
}

/* THE NIX STORE ACROSS PROCESSORS. The sandbox's Nix store (nix_store.rs) is a volume like the others, and a move carries
it, so its tools are there on arrival without a download. Between an x86 computer and an ARM one, though, every binary in
it is the wrong machine's, and copying gigabytes nothing can run only delays the move. So a target of another architecture
says `freshNix` in its go-ahead: the source leaves that volume out of the stream, the target makes it empty, and the
sandbox's first start rebuilds its profile from the workspace's declaration (the sandbox image's `environment nix boot`).
A source from before this ignores the word and sends the store anyway, and that boot empties a foreign store before it
rebuilds, so either way it ends the same. */

/// The engine's processor architecture, as `docker info` names it.
pub fn engine_arch(on: &Target) -> Option<String> {
    docker::capture_on(
        on,
        &["info", "--format", "{{.Architecture}}"],
        docker::READ_LIMIT,
    )
    .ok()
    .filter(|ran| ran.code == Some(0))
    .map(|ran| ran.stdout.trim().to_string())
    .filter(|arch| !arch.is_empty())
}

/// One name per architecture: engines say x86_64 or aarch64, a few amd64 or arm64. Pure.
fn same_machine(arch: &str) -> &str {
    match arch {
        "amd64" | "x86-64" => "x86_64",
        "arm64" => "aarch64",
        other => other,
    }
}

/// The source's Nix store holds binaries this computer cannot run: both architectures known and different. Pure.
pub fn leaves_nix_behind(plan: &Plan, here: Option<&str>) -> bool {
    matches!((plan.arch.as_deref(), here), (Some(there), Some(here)) if same_machine(there) != same_machine(here))
}

/// The plan's volume that is the sandbox's Nix store. Pure.
pub fn is_nix_store(slug: &str, volume: &str) -> bool {
    volume == crate::sandbox::nix_store::volume(slug)
}

/// A move id: what names the peer file, so nothing but letters, digits and dashes. Pure.
pub fn valid_move_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn check_move_id(id: &str) -> Result<()> {
    if !valid_move_id(id) {
        bail!("'{id}' is not a move id (letters, digits and dashes, at most 64).");
    }
    Ok(())
}

/// One `intentic-move:` progress line, the flow line the daemon relays (engine/moves.rs's format).
pub fn say(slug: &str, step: &str, detail: Value) {
    moves::say(slug, step, detail);
}

/// The docker this ic runs against, as an explicit target: the stream's helpers run there.
pub fn here_target() -> Target {
    if docker::intentic_engine_in_use() {
        if let Some(env) = crate::engine::reach() {
            return Target::Intentic(env);
        }
    }
    if cfg!(windows) {
        return Target::DockerDesktop;
    }
    // The docker every other command of this run reaches: a Mac's shell may name colima's or OrbStack's by a variable.
    Target::Inherited
}

/* ——— The journal of moves in flight on this machine. ——— */

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub move_id: String,
    pub slug: String,
    /// `source` or `target`.
    pub role: String,
    pub started: u64,
    pub heartbeat: u64,
    /// Source: the sandbox ran when the move began.
    #[serde(default)]
    pub was_running: bool,
    /// Source: this move stopped it, or was about to.
    #[serde(default)]
    pub stopped: bool,
    /// Source: everything was sent, and what became of it has not been heard. Never undone blindly.
    #[serde(default)]
    pub awaiting_verdict: bool,
    /// Target: what this move made, or was about to, which its undo removes; a kept copy it took as its base is among
    /// them.
    #[serde(default)]
    pub volumes: Vec<String>,
    #[serde(default)]
    pub containers: Vec<String>,
    #[serde(default)]
    pub files: Vec<String>,
    /// The process doing it. An older ic writes none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    /// Source: the computer that said that the sandbox is up there. All that is left is to set the copy here aside.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    /// Source: what its volumes held, in bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held: Option<u64>,
    /// Target: everything came, and the sandbox was being made.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub arrived: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct Journal {
    #[serde(default)]
    pub attempts: Vec<Attempt>,
}

static JOURNAL: Mutex<()> = Mutex::new(());

fn journal_path() -> PathBuf {
    intentic_home().join("device-moves.json")
}

pub fn load() -> Journal {
    std::fs::read_to_string(journal_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// The entry of this move, when there is one.
pub(super) fn attempt_of(move_id: &str) -> Option<Attempt> {
    load()
        .attempts
        .into_iter()
        .find(|attempt| attempt.move_id == move_id)
}

fn change_journal(change: impl FnOnce(&mut Journal)) -> Result<()> {
    let _guard = JOURNAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    moves::change_file(&journal_path(), |kept| {
        let mut journal: Journal = serde_json::from_str(kept).unwrap_or_default();
        change(&mut journal);
        Ok(serde_json::to_string_pretty(&journal)?)
    })
}

/// Begins this move's entry, in place of any there is.
pub(super) fn begin(move_id: &str, slug: &str, role: &str) -> Result<()> {
    let now = now_ms();
    change_journal(|journal| {
        journal.attempts.retain(|known| known.move_id != move_id);
        journal.attempts.push(Attempt {
            move_id: move_id.to_string(),
            slug: slug.to_string(),
            role: role.to_string(),
            started: now,
            heartbeat: now,
            pid: Some(std::process::id()),
            ..Attempt::default()
        });
    })
}

/// Changes this move's entry, which counts as a sign of life. One that is closed stays closed: a late beat makes none.
pub fn update(move_id: &str, change: impl FnOnce(&mut Attempt)) -> Result<()> {
    change_journal(|journal| {
        if let Some(attempt) = journal
            .attempts
            .iter_mut()
            .find(|known| known.move_id == move_id)
        {
            attempt.heartbeat = now_ms();
            change(attempt);
        }
    })
}

/// The move is over: nothing is left of it to undo.
pub fn finish(move_id: &str) -> Result<()> {
    change_journal(|journal| journal.attempts.retain(|known| known.move_id != move_id))
}

/// Beat this move's heartbeat every half minute until the returned guard is dropped.
pub struct Beating {
    _pulse: crate::util::Pulse,
}

pub fn beat(move_id: &str) -> Beating {
    let id = move_id.to_string();
    Beating {
        _pulse: crate::util::Pulse::start(BEAT, move || {
            let _ = update(&id, |_| {});
            true
        }),
    }
}

/// What to do about an attempt.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Leftover {
    /// Its run lives.
    Alive,
    /// A source that stopped its sandbox and had not sent everything: it is started again.
    Restart,
    /// A source that sent everything and never heard back: it stays stopped, and that is said.
    Ambiguous,
    /// A source that heard that the sandbox is up there: the copy here is set aside, as it was about to be.
    Park,
    /// A target's part of a sandbox: what it made is removed.
    Remove,
    /// It changed nothing.
    Forget,
}

/// `alive` says whether its process lives: None for an entry of an older ic, which names none and is judged by its
/// heartbeat alone. A process that is gone proves that the run ended. One that lives needs a fresh heartbeat too, since
/// process ids are given out again. Pure.
pub fn leftover(attempt: &Attempt, now: u64, alive: Option<bool>) -> Leftover {
    let beats = now.saturating_sub(attempt.heartbeat) < STALE_MS;
    if alive != Some(false) && beats {
        return Leftover::Alive;
    }
    let made =
        !attempt.volumes.is_empty() || !attempt.containers.is_empty() || !attempt.files.is_empty();
    match attempt.role.as_str() {
        "source" if attempt.to.is_some() => Leftover::Park,
        "source" if attempt.awaiting_verdict => Leftover::Ambiguous,
        "source" if attempt.stopped && attempt.was_running => Leftover::Restart,
        "target" if made => Leftover::Remove,
        _ => Leftover::Forget,
    }
}

/// Settles the moves of this computer whose runs died: what `ic sandbox tidy` and every `move-*` start run. What cannot
/// be settled yet, with a docker that does not answer, stays for the next time.
pub fn recover() {
    let now = now_ms();
    arrival::prune(now);
    for attempt in load().attempts {
        let alive = attempt.pid.map(moves::process_alive);
        let left = leftover(&attempt, now, alive);
        if left == Leftover::Alive || (alive == Some(true) && beats_again(&attempt)) {
            continue;
        }
        if !is_slug(&attempt.slug) {
            let _ = finish(&attempt.move_id);
            continue;
        }
        // Another ic may be settling the same move, or be at work on the sandbox: this one is not needed then.
        let Ok(Some(_held)) = lock::hold(&attempt.slug, lock::Wait::Skip) else {
            continue;
        };
        if attempt_of(&attempt.move_id).as_ref() != Some(&attempt) {
            continue;
        }
        if let Err(Fail(why)) = settle(&attempt, left) {
            crate::ui::warn(&why);
        }
    }
}

/// Whether an attempt that has said nothing for long, though a process with its id lives, says within a beat that it is
/// alive. A computer that has just woken runs its moves on; the system may also have given the id to another program.
fn beats_again(attempt: &Attempt) -> bool {
    let until = std::time::Instant::now() + BEAT + Duration::from_secs(5);
    // allow(product-polling): the attempt's beat is a file another process writes; looked at for one beat.
    while std::time::Instant::now() < until {
        match attempt_of(&attempt.move_id) {
            Some(seen) if seen.heartbeat == attempt.heartbeat => {}
            _ => return true,
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    false
}

fn settle(attempt: &Attempt, left: Leftover) -> Result<()> {
    let slug = attempt.slug.as_str();
    if left != Leftover::Alive {
        free_helpers(slug);
    }
    match left {
        Leftover::Alive => return Ok(()),
        Leftover::Restart => {
            crate::ui::note(&format!(
                "a move of {slug} to another computer stopped halfway; starting it here again."
            ));
            crate::sandbox::power::run(crate::sandbox::power::Power::Start, Some(slug.to_string()))
                .map_err(|Fail(reason)| Fail(format!("could not start {slug} again: {reason}")))?;
        }
        Leftover::Ambiguous => {
            take_back(slug);
            crate::ui::warn(&format!(
                "a move of {slug} sent everything to the other computer and never heard whether it came up there. \
                 {slug} stays stopped here so two copies never run: look on the other computer, and if it is not there, \
                 `ic sandbox start {slug}` brings it back here."
            ));
        }
        Leftover::Park => {
            let host = attempt.to.as_deref().unwrap_or_default();
            crate::ui::note(&format!(
                "{slug} moved to {host}; setting the copy here aside."
            ));
            out::park(slug, host, &attempt.move_id, attempt.held.unwrap_or(0))?;
        }
        Leftover::Remove if attempt.arrived && came_up(slug) => crate::ui::note(&format!(
            "a move of {slug} to this computer was cut off after it came up; it runs here."
        )),
        // Somebody set the sandbox up here after this move ended. It took what the move had made for its own.
        Leftover::Remove if made_since(attempt) => {}
        Leftover::Remove => removed(attempt)?,
        Leftover::Forget => {}
    }
    finish(&attempt.move_id)
}

/// Leaves word in the stopped copy here that its next start takes the sandbox over (takeover.rs). Once everything was
/// sent, the other computer may have had it up for a moment, and been named the one that runs it: without the word, the
/// copy started here again would go on standby, and the sandbox would answer nowhere. One that was on standby before the
/// move stays so.
pub(super) fn take_back(slug: &str) {
    let container = container_of(slug);
    if inside::read(&container, takeover::STANDBY_PATH) == inside::Read::Missing
        && takeover::mark(&container, None, takeover::By::Move).is_err()
    {
        crate::ui::warn(&format!(
            "if {slug} says that it runs on another computer, `ic sandbox claim {slug}` makes it run here."
        ));
    }
}

/// Whether the sandbox a move made here is the one the owner uses: its daemon handed in the takeover the move left it,
/// which only an accepted announce deletes, and was not told that another copy is the active one.
fn came_up(slug: &str) -> bool {
    let container = container_of(slug);
    inside::running(&container)
        && inside::read(&container, takeover::MARKER_PATH) == inside::Read::Missing
        && inside::read(&container, takeover::STANDBY_PATH) == inside::Read::Missing
}

/// Removes what this run made for a sandbox that did not come to be, and closes its entry. Answers what could not be
/// removed, which the entry keeps for the next time.
pub(super) fn taken_away(move_id: &str) -> Option<String> {
    let attempt = attempt_of(move_id)?;
    if let Err(Fail(left)) = removed(&attempt) {
        return Some(left);
    }
    let _ = finish(move_id);
    None
}

/// Removes what a target's attempt made here, and fails with what is left, which its entry then names alone.
fn removed(attempt: &Attempt) -> Result<()> {
    let on = here_target();
    let mut why = String::new();
    let mut stays = |args: &[&str]| match moves::removed_on(&on, args) {
        Some(said) => {
            why = said;
            true
        }
        None => false,
    };
    // The last made first, since a container holds the volumes.
    let containers: Vec<String> = attempt
        .containers
        .iter()
        .rev()
        .filter(|name| stays(&["rm", "-f", name]))
        .cloned()
        .collect();
    let volumes: Vec<String> = attempt
        .volumes
        .iter()
        .filter(|name| stays(&["volume", "rm", "-f", name]))
        .cloned()
        .collect();
    let files: Vec<String> = attempt
        .files
        .iter()
        .filter(|file| !file_gone(std::path::Path::new(file)))
        .cloned()
        .collect();
    let names = [containers.as_slice(), volumes.as_slice(), files.as_slice()]
        .concat()
        .join(", ");
    if names.is_empty() {
        return Ok(());
    }
    update(&attempt.move_id, |kept| {
        kept.containers = containers;
        kept.volumes = volumes;
        kept.files = files;
    })?;
    let reason = if why.is_empty() {
        String::new()
    } else {
        format!(" ({why})")
    };
    bail!(
        "what a move of {} made on this computer is not all gone{reason}: {names}. `ic sandbox tidy` tries again.",
        attempt.slug
    )
}

/// Removes a file, or a folder with all it holds. Whether nothing is there any more.
fn file_gone(path: &std::path::Path) -> bool {
    let removed = match std::fs::symlink_metadata(path) {
        Ok(found) if found.is_dir() => std::fs::remove_dir_all(path),
        Ok(_) => std::fs::remove_file(path),
        Err(err) => Err(err),
    };
    match removed {
        Ok(()) => true,
        Err(err) => err.kind() == std::io::ErrorKind::NotFound,
    }
}

/// How far the engine's clock may be from this computer's.
const CLOCKS_APART_MS: u64 = 2 * 60 * 1000;

/// Whether a container of the sandbox's name was made after the attempt last said that it was alive. Asked of a run that
/// died alone: one that lives made its container itself, whatever the engine's clock says.
fn made_since(attempt: &Attempt) -> bool {
    attempt.containers.iter().any(|name| {
        docker::inspect(name, "{{.Created}}")
            .and_then(|said| crate::sandbox::fix::clock::rfc3339_ms(&said))
            .is_some_and(|at| at > attempt.heartbeat + CLOCKS_APART_MS)
    })
}

/* ——— The containers that read and write a sandbox's volumes for a move. Each has a name, by which one that outlives
its docker is removed: a killed `docker run` leaves its container to the engine. ——— */

/// The name of a helper of this sandbox's move, with whatever a run that was cut off left by that name gone.
pub(super) fn free_helper(on: &Target, slug: &str, end: &str) -> String {
    let name = moves::helper_name(slug, end);
    helper_gone(on, &name);
    name
}

pub(super) fn helper_gone(on: &Target, name: &str) {
    let _ = moves::removed_on(on, &["rm", "-f", name]);
}

/// Removes the helpers that a run of this sandbox's move left when it died, one of which may still hold a volume.
fn free_helpers(slug: &str) {
    let on = here_target();
    let names: Vec<String> = ["look", "read", "remove", "write", "space"]
        .iter()
        .map(|end| moves::helper_name(slug, end))
        .collect();
    let mut args = vec!["rm", "-f"];
    args.extend(names.iter().map(String::as_str));
    let _ = moves::removed_on(&on, &args);
    let _ = moves::removed_on(
        &on,
        &["volume", "rm", "-f", &moves::helper_name(slug, "space")],
    );
}

/* ——— What this computer keeps of sandboxes that moved away (`ic sandbox moved --json`). ——— */

/// The copies a device move away left here and still keeps, as the contract's MovedAwaySchema: the slug, the owner's
/// name for it, the computer it went to, when it moved, until when the copy is kept, and what its volumes held. Only
/// device moves' (an engine move's copies are this computer's own sandboxes on another engine), only within their days,
/// and only while one of their volumes is still here. Newest first. Pure over the journal.
pub fn moved_away(
    journal: &moves::Journal,
    now: u64,
    volume_here: impl Fn(&str) -> bool,
) -> Vec<Value> {
    let mut kept: Vec<&moves::Moved> = journal
        .moved
        .iter()
        .filter(|moved| {
            !moved.removed
                && moved.from == moves::DEVICE_FROM
                && moved.remove_after > now
                && moved.volumes.iter().any(|volume| volume_here(volume))
        })
        .collect();
    kept.sort_by_key(|moved| std::cmp::Reverse(moved.at));
    kept.into_iter()
        .map(|moved| {
            let mut row =
                json!({ "slug": moved.slug, "movedAt": moved.at, "keepUntil": moved.remove_after });
            if let Some(name) = moved.name.as_deref().filter(|name| !name.is_empty()) {
                row["name"] = json!(name);
            }
            if !moved.to.is_empty() {
                row["to"] = json!(moved.to);
            }
            if let Some(bytes) = moved.bytes {
                row["diskBytes"] = json!(bytes);
            }
            row
        })
        .collect()
}

/// `ic sandbox moved [--json]`: the copies above, as one line of JSON (`{"movedAway":[…]}`) or one line each.
pub fn list_moved_away(as_json: bool) -> Result<()> {
    docker::require_daemon()?;
    let here: std::collections::HashSet<String> = docker::capture_on(
        &here_target(),
        &["volume", "ls", "--format", "{{.Name}}"],
        docker::READ_LIMIT,
    )
    .ok()
    .filter(|ran| ran.code == Some(0))
    .map(|ran| ran.stdout.lines().map(str::to_string).collect())
    .unwrap_or_default();
    let rows = moved_away(&moves::load_journal(), now_ms(), |volume| {
        here.contains(volume)
    });
    if as_json {
        // allow(terminal-output): the --json answer, one line the machine agent reads.
        println!("{}", json!({ "movedAway": rows }));
        return Ok(());
    }
    for row in &rows {
        let days = row["keepUntil"]
            .as_u64()
            .unwrap_or(0)
            .saturating_sub(now_ms())
            / moves::DAY_MS;
        // allow(terminal-output): the plain answer, one copy a line.
        println!(
            "{} → {} (kept {} more day{})",
            row["name"]
                .as_str()
                .or(row["slug"].as_str())
                .unwrap_or_default(),
            row["to"].as_str().unwrap_or("another computer"),
            days,
            if days == 1 { "" } else { "s" }
        );
    }
    Ok(())
}

/// Where the source's public key waits for the target's run (`move-in --peer`).
pub fn peer_path(move_id: &str) -> PathBuf {
    intentic_home()
        .join("moves")
        .join(format!("{move_id}.peer"))
}

/// The loopback port the waiting run listens on for word that the key's file is there (into.rs `wait_peer`).
pub fn peer_wake_path(move_id: &str) -> PathBuf {
    intentic_home()
        .join("moves")
        .join(format!("{move_id}.peer-wake"))
}

/// `ic sandbox move-in <slug> --move <id> --peer <key>`: hand the waiting run the source's key.
pub fn hand_peer(slug: &str, move_id: &str, peer: &str) -> Result<()> {
    check_move_id(move_id)?;
    if wire::is_classical_key(peer) {
        bail!("{}", wire::CLASSICAL_PEER);
    }
    if wire::decode_key(peer).is_none() {
        bail!("that is not a move key.");
    }
    let waiting = load()
        .attempts
        .iter()
        .any(|a| a.move_id == move_id && a.slug == slug && a.role == "target");
    if !waiting {
        bail!("no move {move_id} of {slug} is waiting on this computer.");
    }
    let path = peer_path(move_id);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    #[cfg_attr(not(unix), allow(unused_mut))] // only unix sets its permissions
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o600));
    }
    let mut file = builder.tempfile_in(path.parent().expect("peer path has a folder"))?;
    std::io::Write::write_all(&mut file, peer.trim().as_bytes())?;
    file.persist(&path)
        .map_err(|err| Fail(format!("could not write {}: {}", path.display(), err.error)))?;
    // Wake the waiting run, which reads the file the moment this connection reaches it. Best effort: it reads the file
    // anyway once it is waiting, whatever happens here.
    if let Some(port) = std::fs::read_to_string(peer_wake_path(move_id))
        .ok()
        .and_then(|text| text.trim().parse::<u16>().ok())
    {
        let _ = std::net::TcpStream::connect_timeout(
            &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
            Duration::from_secs(2),
        );
    }
    say(slug, "peer", json!({}));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn plan() -> Plan {
        Plan {
            v: VERSION,
            slug: "sandbox-1".into(),
            image: "img".into(),
            base_image: "img".into(),
            base_digest: None,
            image_digest: None,
            recipe: None,
            carry_image: false,
            volumes: vec![PlanVolume {
                name: "intentic-work-sandbox-1".into(),
                destination: "/work".into(),
                docker_data: false,
                bytes: 10,
                labels: BTreeMap::new(),
            }],
            bytes: 10,
            running: true,
            key_id: Some("abc".into()),
            backup_key: false,
            reachable: true,
            ic_version: "1".into(),
            from: "rog".into(),
            arch: Some("x86_64".into()),
        }
    }

    #[test]
    fn the_nix_store_stays_behind_only_between_known_and_different_processors() {
        assert!(!leaves_nix_behind(&plan(), Some("x86_64")));
        assert!(!leaves_nix_behind(&plan(), Some("amd64")));
        assert!(leaves_nix_behind(&plan(), Some("aarch64")));
        assert!(leaves_nix_behind(&plan(), Some("arm64")));
        assert!(!leaves_nix_behind(&plan(), None));
        let mut older = plan();
        older.arch = None;
        assert!(!leaves_nix_behind(&older, Some("aarch64")));
        assert!(is_nix_store("sandbox-1", "intentic-nix-sandbox-1"));
        assert!(!is_nix_store("sandbox-1", "intentic-work-sandbox-1"));
        assert!(!is_nix_store("sandbox-1", "intentic-nix-sandbox-10"));
    }

    #[test]
    fn a_plan_from_before_the_architecture_reads_as_none() {
        let mut text = serde_json::to_value(plan()).unwrap();
        text.as_object_mut().unwrap().remove("arch");
        assert_eq!(serde_json::from_value::<Plan>(text).unwrap().arch, None);
    }

    #[test]
    fn a_plan_round_trips_and_reads_camel_case() {
        let text = serde_json::to_string(&plan()).unwrap();
        assert!(text.contains("\"baseImage\":\"img\"") && text.contains("\"dockerData\":false"));
        assert_eq!(serde_json::from_str::<Plan>(&text).unwrap(), plan());
    }

    #[test]
    fn what_arrived_must_be_what_was_planned() {
        assert_eq!(same_sandbox(&plan(), &plan()), None);
        let mut other = plan();
        other.image = "img2".into();
        assert!(same_sandbox(&plan(), &other)
            .unwrap()
            .contains("changed its image"));
        let mut other = plan();
        other.volumes.clear();
        assert!(same_sandbox(&plan(), &other).unwrap().contains("volumes"));
        let mut other = plan();
        other.key_id = Some("def".into());
        assert!(same_sandbox(&plan(), &other)
            .unwrap()
            .contains("at-rest key"));
        let mut other = plan();
        other.volumes[0].bytes = 99;
        assert_eq!(same_sandbox(&plan(), &other), None);
        // What was pulled on the plan's word is what the source runs, and it is mounted where the plan says.
        let mut other = plan();
        other.base_digest = Some("img@sha256:ab".into());
        assert!(same_sandbox(&plan(), &other)
            .unwrap()
            .contains("built or pulled again"));
        let mut other = plan();
        other.volumes[0].destination = "/history".into();
        assert!(same_sandbox(&plan(), &other).unwrap().contains("volumes"));
    }

    #[test]
    fn a_plan_whose_names_are_none_is_not_acted_on() {
        assert_eq!(unusable(&plan()), None);
        let mut whole = plan();
        whole.image = "ghcr.io/intentic/sandbox:1.2@sha256:ab".into();
        whole.base_digest = Some("ghcr.io/intentic/sandbox@sha256:ab".into());
        assert_eq!(unusable(&whole), None);
        let bad: [fn(&mut Plan); 11] = [
            |plan| plan.slug = "../x".into(),
            |plan| plan.image = "-v".into(),
            |plan| plan.image = "a b".into(),
            |plan| plan.base_image = String::new(),
            |plan| plan.base_digest = Some("img:latest".into()),
            |plan| plan.image_digest = Some("--platform@sha256:ab".into()),
            |plan| plan.volumes[0].name = "/etc".into(),
            |plan| plan.volumes[0].name = "-rm".into(),
            |plan| plan.volumes.push(plan.volumes[0].clone()),
            |plan| plan.volumes[0].destination = "work".into(),
            |plan| plan.volumes[0].destination = "/work:ro".into(),
        ];
        for (at, change) in bad.iter().enumerate() {
            let mut changed = plan();
            change(&mut changed);
            assert!(unusable(&changed).is_some(), "{at}");
        }
        let mut sly = plan();
        sly.image = "\u{1b}[2Jimg".into();
        assert!(!unusable(&sly).unwrap().contains('\u{1b}'));
    }

    #[test]
    fn a_container_mounts_no_volume_the_plan_never_named() {
        let mounting = |name: &str, at: &str| json!({ "Mounts": [{ "Type": "volume", "Name": name, "Destination": at }] });
        assert!(refuse_unplanned(&plan(), &mounting("intentic-work-sandbox-1", "/work")).is_ok());
        assert!(refuse_unplanned(&plan(), &mounting("intentic-work-other", "/work")).is_err());
        assert!(refuse_unplanned(&plan(), &mounting("intentic-work-sandbox-1", "/mnt")).is_err());
    }

    #[test]
    fn the_copies_kept_after_moving_away_are_listed_newest_first_within_their_days() {
        let moved = |slug: &str, at: u64, from: &str| moves::Moved {
            slug: slug.into(),
            from: from.into(),
            to: "z440".into(),
            at,
            containers: vec![format!("intentic-sandbox-{slug}.moved")],
            volumes: vec![format!("intentic-work-{slug}")],
            images: Vec::new(),
            remove_after: at + 1000,
            removed: false,
            move_id: Some(format!("m-{slug}")),
            name: Some(format!("{slug} name")),
            bytes: Some(42),
        };
        let mut gone = moved("gone", 300, moves::DEVICE_FROM);
        gone.removed = true;
        let mut older = moved("older", 50, moves::DEVICE_FROM);
        older.name = None;
        older.bytes = None;
        older.to = String::new();
        let journal = moves::Journal {
            moved: vec![
                older,
                moved("translations", 200, moves::DEVICE_FROM),
                gone,
                // An engine move's copy is this computer's own sandbox on another engine, not one that moved away.
                moved("engine", 250, "dockerDesktop"),
                // Past its days.
                moved("expired", 0, moves::DEVICE_FROM),
                // Its volume removed by hand.
                moved("vanished", 220, moves::DEVICE_FROM),
            ],
            ..moves::Journal::default()
        };
        let rows = moved_away(&journal, 1001, |volume| volume != "intentic-work-vanished");
        assert_eq!(
            rows,
            vec![
                json!({ "slug": "translations", "name": "translations name", "to": "z440", "movedAt": 200, "keepUntil": 1200, "diskBytes": 42 }),
                json!({ "slug": "older", "movedAt": 50, "keepUntil": 1050 }),
            ]
        );
    }

    #[test]
    fn a_warm_manifest_says_so_and_a_cold_one_reads_as_before() {
        let manifest = Manifest {
            v: VERSION,
            move_id: "m".into(),
            plan: plan(),
            inspect: json!({}),
            record: None,
            warm: Some(Warm {
                last: true,
                base: vec!["intentic-work-sandbox-1".into()],
            }),
        };
        let text = serde_json::to_string(&manifest).unwrap();
        assert!(
            text.contains(r#""warm":{"final":true,"base":["intentic-work-sandbox-1"]}"#),
            "{text}"
        );
        let cold = Manifest {
            warm: None,
            ..manifest
        };
        let text = serde_json::to_string(&cold).unwrap();
        assert!(
            !text.contains("warm"),
            "a cold manifest is what an older target reads: {text}"
        );
        assert_eq!(serde_json::from_str::<Manifest>(&text).unwrap().warm, None);
    }

    #[test]
    fn move_ids_name_files_safely() {
        assert!(valid_move_id("a1b2-c3"));
        assert!(!valid_move_id(""));
        assert!(!valid_move_id("../x"));
        assert!(!valid_move_id(&"a".repeat(65)));
    }

    #[test]
    fn a_dead_run_is_settled_by_what_it_had_done() {
        let now = 100 * STALE_MS;
        let stale = Attempt {
            heartbeat: now - STALE_MS,
            ..Attempt::default()
        };
        let fresh = Attempt {
            heartbeat: now - 1,
            role: "source".into(),
            stopped: true,
            was_running: true,
            ..Attempt::default()
        };
        assert_eq!(leftover(&fresh, now, None), Leftover::Alive);
        let source = |stopped, was_running, awaiting_verdict| Attempt {
            role: "source".into(),
            stopped,
            was_running,
            awaiting_verdict,
            ..stale.clone()
        };
        assert_eq!(
            leftover(&source(true, true, false), now, None),
            Leftover::Restart
        );
        assert_eq!(
            leftover(&source(true, false, false), now, None),
            Leftover::Forget
        );
        assert_eq!(
            leftover(&source(false, true, false), now, None),
            Leftover::Forget
        );
        assert_eq!(
            leftover(&source(true, true, true), now, None),
            Leftover::Ambiguous
        );
        // Its process is gone, however fresh its last word. Or a process with its id lives, and it said nothing for long.
        assert_eq!(leftover(&fresh, now, Some(false)), Leftover::Restart);
        assert_eq!(leftover(&fresh, now, Some(true)), Leftover::Alive);
        assert_eq!(
            leftover(&source(true, true, false), now, Some(true)),
            Leftover::Restart
        );
        // The verdict was heard: only the copy here is left to set aside.
        let heard = Attempt {
            to: Some("z440".into()),
            ..source(true, true, true)
        };
        assert_eq!(leftover(&heard, now, None), Leftover::Park);
        let target = Attempt {
            role: "target".into(),
            volumes: vec!["v".into()],
            ..stale.clone()
        };
        assert_eq!(leftover(&target, now, None), Leftover::Remove);
        let empty_target = Attempt {
            role: "target".into(),
            ..stale
        };
        assert_eq!(leftover(&empty_target, now, None), Leftover::Forget);
    }
}
