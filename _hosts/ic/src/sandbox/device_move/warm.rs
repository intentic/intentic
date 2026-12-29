use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde_json::{json, Value};

use super::delta::{self, Changes};
use super::idle::{self, Reading, Waited};
use super::stream::{self, Section, Tally};
use super::wire::{Kind, Sealer, MAX_RECORD};
use super::{say, Manifest, Plan, PlanVolume, Warm, VERSION};
use crate::engine::moves;
use crate::logfile::Log;
use crate::util::{bail, Fail, Result};

/* THE SOURCE'S WARM MOVE (mod.rs "THE WARM MOVE"): the passes while the sandbox runs, the wait for it to be idle, the
stop, and the pass under stop the target checks. What touches this computer (a look at a volume, the tar that reads it,
the stop) is the `SourceHands`' (out.rs's docker, or a test's folders), so the passes are tested end to end without an
engine. */

/// The warm move's version, as the target's ready Ack offers it.
pub const WARM_VERSION: u64 = 1;
/// How long one look at one volume may take before it is taken for stuck.
pub const LOOK_LIMIT: Duration = Duration::from_secs(60 * 60);

/// What the target's ready Ack offers beyond a cold move.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Offer {
    pub warm: bool,
    /// The move that left the copy the target keeps of this sandbox, and the volumes of it that are there.
    pub base_move: Option<String>,
    pub base: Vec<String>,
}

/// The Ack read for what it offers: nothing, from a target older than the warm move. Pure.
pub fn offer_of(ready: &Value) -> Offer {
    let warm = ready["warm"]
        .as_u64()
        .is_some_and(|version| version >= WARM_VERSION);
    if !warm {
        return Offer::default();
    }
    Offer {
        warm,
        base_move: ready["base"]["move"].as_str().map(str::to_string),
        base: ready["base"]["volumes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|volume| volume.as_str().map(str::to_string))
            .collect(),
    }
}

/// The copy a target keeps of this sandbox from when it moved away, as it offers it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BaseOffer {
    pub move_id: String,
    pub volumes: Vec<String>,
}

/// The target's ready Ack: what a cold move's says, and the warm move offered, with its kept copy when there is one.
/// A source from before the warm move reads only the first three. Pure.
pub fn ack(need_image: bool, fresh_nix: bool, base: Option<&BaseOffer>) -> Value {
    let mut ack = json!({ "ready": true, "needImage": need_image, "freshNix": fresh_nix, "warm": WARM_VERSION });
    if let Some(base) = base {
        ack["base"] = json!({ "move": base.move_id, "volumes": base.volumes });
    }
    ack
}

/// The copy this computer keeps of `slug` from a device move away, as a base for the volumes `planned` names that are
/// still there: the newest such copy, recorded with its move and not past its days. Pure over its journal.
pub fn base_offer(
    journal: &moves::Journal,
    slug: &str,
    now: u64,
    planned: &[String],
    exists: impl Fn(&str) -> bool,
) -> Option<(moves::Moved, BaseOffer)> {
    let kept = journal
        .moved
        .iter()
        .filter(|moved| {
            !moved.removed
                && moved.slug == slug
                && moved.from == moves::DEVICE_FROM
                && moved.remove_after > now
                && moved.move_id.is_some()
        })
        .max_by_key(|moved| moved.at)?;
    let volumes: Vec<String> = planned
        .iter()
        .filter(|volume| kept.volumes.contains(volume) && exists(volume))
        .cloned()
        .collect();
    if volumes.is_empty() {
        return None;
    }
    Some((
        kept.clone(),
        BaseOffer {
            move_id: kept.move_id.clone().expect("filtered above"),
            volumes,
        },
    ))
}

/// The helper that reads exactly the paths on its stdin (NUL-terminated) out of a volume as one tar. `live`: the
/// sandbox runs, so a path gone since its look is skipped and a file written while read is no failure (the next look
/// sends it again). Pure.
pub fn look_tar_args(
    name: &str,
    volume: &str,
    docker_data: bool,
    helper: &str,
    live: bool,
) -> Vec<String> {
    let mut args: Vec<String> = [
        "run",
        "--rm",
        "-i",
        "--name",
        name,
        "--network",
        "none",
        "--log-driver",
        "none",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if docker_data {
        args.push("--cap-add=SYS_ADMIN".into());
    }
    args.extend([
        "-v".into(),
        format!("{volume}:/from:ro"),
        "--entrypoint".into(),
        "tar".into(),
        helper.into(),
    ]);
    args.extend(tar_list_flags("/from", live));
    args
}

/// GNU tar reading a NUL-terminated list of paths under `root` onto stdout, with every attribute the cold move keeps
/// (engine/moves.rs TAR_OUT), and with `live` what a running sandbox needs. Shared with the tests' folders. Pure.
pub fn tar_list_flags(root: &str, live: bool) -> Vec<String> {
    let mut flags: Vec<String> = [
        "-C",
        root,
        "--numeric-owner",
        "--xattrs",
        "--xattrs-include=*",
        "--acls",
        "--sparse",
        "--null",
        "--no-recursion",
        "-T",
        "-",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if live {
        flags.extend(
            [
                "--ignore-failed-read",
                "--warning=no-file-changed",
                "--warning=no-file-removed",
                "--warning=no-file-shrank",
                "--warning=no-failed-read",
            ]
            .iter()
            .map(|s| s.to_string()),
        );
    }
    flags.extend(["-cf".to_string(), "-".to_string()]);
    flags
}

/// The helper that looks at a volume (delta.rs SCRIPT). Pure.
pub fn look_args(name: &str, volume: &str, docker_data: bool, helper: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "run",
        "--rm",
        "--name",
        name,
        "--network",
        "none",
        "--log-driver",
        "none",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if docker_data {
        args.push("--cap-add=SYS_ADMIN".into());
    }
    args.extend([
        "-v".into(),
        format!("{volume}:/v:ro"),
        "--entrypoint".into(),
        "sh".into(),
        helper.into(),
        "-c".into(),
        delta::SCRIPT.into(),
    ]);
    args
}

/// The helper that removes the paths on its stdin (NUL-terminated, `./`-relative) from a volume. Pure.
pub fn remove_args(name: &str, volume: &str, docker_data: bool, helper: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "run",
        "--rm",
        "-i",
        "--name",
        name,
        "--network",
        "none",
        "--log-driver",
        "none",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if docker_data {
        args.push("--cap-add=SYS_ADMIN".into());
    }
    args.extend(
        [
            "-v",
            &format!("{volume}:/to"),
            "-w",
            "/to",
            "--entrypoint",
            "xargs",
            helper,
            "-0",
            "-r",
            "rm",
            "-rf",
            "--",
        ]
        .iter()
        .map(|s| s.to_string()),
    );
    args
}

/// A look's exit read: a look under stop that could not read every entry fails; one while the sandbox runs lists what
/// it could (an entry gone mid-walk), since the next look and the last one, strict, settle it. Pure.
pub fn look_outcome(code: Option<i32>, strict: bool, said: &str, volume: &str) -> Result<()> {
    match code {
        Some(0) => Ok(()),
        Some(code) if code != delta::SORT_FAILED && !strict => Ok(()),
        _ => Err(Fail(format!(
            "could not list the files of {volume}: {}",
            moves::last_words(said)
        ))),
    }
}

/// What touches this computer during the source's warm move.
pub trait SourceHands {
    /// A look at the volume, written to `out`. `strict`: under stop, where an entry it could not read fails it.
    fn look(&mut self, volume: &PlanVolume, out: &Path, strict: bool) -> Result<()>;
    /// The process whose stdout is a tar of exactly the paths on its stdin, out of the volume.
    fn reader(&mut self, volume: &PlanVolume, live: bool) -> Command;
    /// Whatever still reads the volume goes (a killed section's helper).
    fn reader_gone(&mut self);
    /// The image's `docker save` and its size, for an image the target asked to be carried.
    fn image(&mut self, image: &str) -> (Command, u64);
    fn idle(&mut self) -> Reading;
    /// Stop the sandbox, held as `ic sandbox stop` holds it.
    fn stop(&mut self) -> Result<()>;
    /// The plan, inspect and channel record read again once it is stopped.
    fn stopped(&mut self) -> Result<(Plan, Value, Option<String>)>;
    /// The key records, each its kind byte then its bytes.
    fn keys(&mut self) -> Result<Vec<Vec<u8>>>;
}

/// What a warm move starts from.
pub struct Going {
    pub move_id: String,
    /// The plan, inspect and record as they stand while it runs.
    pub plan: Plan,
    pub inspect: Value,
    pub record: Option<String>,
    /// The image rides along.
    pub image: bool,
    /// The Nix store stays here.
    pub fresh_nix: bool,
    /// The volumes sent as changes onto the target's kept copy, and the arrival look each starts from.
    pub base: Vec<(String, PathBuf)>,
    pub when_idle: bool,
    pub running: bool,
}

/// What the warm move ended with: the bytes the volumes held under stop.
pub struct Went {
    pub bytes: u64,
}

/// Send `path`'s bytes as one section of records.
fn send_file(
    sealer: &mut Sealer,
    to: &mut impl Write,
    begin: Value,
    path: &Path,
    finish: Value,
) -> Result<()> {
    sealer.send(to, Kind::Begin, begin.to_string().as_bytes())?;
    let mut file = File::open(path)?;
    let mut buffer = vec![0u8; MAX_RECORD];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        sealer.send(to, Kind::Data, &buffer[..read])?;
    }
    sealer.send(to, Kind::Finish, finish.to_string().as_bytes())
}

struct Sender<'a, H: SourceHands, W: Write> {
    sealer: &'a mut Sealer,
    to: &'a mut W,
    hands: &'a mut H,
    slug: String,
    volumes: Vec<PlanVolume>,
    /// Each volume's last look, the one the next pass is measured against; None before its first copy.
    last: HashMap<String, Option<PathBuf>>,
    dir: PathBuf,
    pass: u32,
    log: &'a Log,
}

impl<H: SourceHands, W: Write> Sender<'_, H, W> {
    /// One pass over every volume: look, measure against the last look, send the removals and the changes. `last`:
    /// under stop, strict, each volume's Finish carrying its manifest. Answers the bytes the volumes hold.
    fn pass(&mut self, last: bool) -> Result<u64> {
        self.pass += 1;
        struct Measured {
            volume: PlanVolume,
            index: PathBuf,
            send: PathBuf,
            remove: PathBuf,
            changes: Changes,
        }
        let mut measured = Vec::new();
        for volume in self.volumes.clone() {
            let stem = format!("{}.{}", volume.name, self.pass);
            let index = self.dir.join(format!("{stem}.idx"));
            self.hands.look(&volume, &index, last)?;
            let (send, remove) = (
                self.dir.join(format!("{stem}.send")),
                self.dir.join(format!("{stem}.remove")),
            );
            let changes = {
                let mut now = delta::Reader::new(BufReader::new(File::open(&index)?))?;
                let mut before = match self.last.get(&volume.name).cloned().flatten() {
                    Some(path) => Some(delta::Reader::new(BufReader::new(File::open(path)?))?),
                    None => None,
                };
                let mut sending = BufWriter::new(File::create(&send)?);
                let mut removing = BufWriter::new(File::create(&remove)?);
                let changes = delta::diff(before.as_mut(), &mut now, &mut sending, &mut removing)?;
                sending.flush()?;
                removing.flush()?;
                changes
            };
            measured.push(Measured {
                volume,
                index,
                send,
                remove,
                changes,
            });
        }
        let total = measured.iter().map(|m| m.changes.bytes).sum();
        let mut tally = Tally::new(&self.slug, if last { "sending" } else { "warm" }, total);
        tally.say();
        let mut held = 0;
        for Measured {
            volume,
            index,
            send,
            remove,
            changes,
        } in measured
        {
            let first = self.last.get(&volume.name).is_none_or(Option::is_none);
            if changes.remove > 0 {
                send_file(
                    self.sealer,
                    self.to,
                    json!({ "kind": "remove", "name": volume.name }),
                    &remove,
                    json!({ "count": changes.remove }),
                )?;
            }
            let finish = if last {
                let (files, hash, bytes) = delta::manifest(&mut delta::Reader::new(
                    BufReader::new(File::open(&index)?),
                )?)?;
                held += bytes;
                json!({ "files": files, "hash": hash })
            } else {
                json!({})
            };
            say(
                &self.slug,
                "volume",
                json!({ "volume": volume.name, "files": changes.send, "bytes": changes.bytes, "removed": changes.remove }),
            );
            let sent = stream::send(
                self.sealer,
                self.to,
                Section {
                    begin: json!({ "kind": if first { "volume" } else { "delta" }, "name": volume.name }),
                    command: self.hands.reader(&volume, !last),
                    input: Some(File::open(&send)?),
                    finish,
                    live: !last,
                },
                &mut tally,
            );
            self.hands.reader_gone();
            let sent =
                sent.map_err(|Fail(reason)| Fail(format!("copying {}: {reason}", volume.name)))?;
            self.log.line(&format!(
                "{} pass {}: {} entries, {} removed, {sent} bytes",
                volume.name, self.pass, changes.send, changes.remove
            ));
            let _ = std::fs::remove_file(&send);
            let _ = std::fs::remove_file(&remove);
            // The look before, when it was this move's own (an arrival's stays where it is kept).
            if let Some(Some(before)) = self.last.insert(volume.name.clone(), Some(index)) {
                if before.starts_with(&self.dir) {
                    let _ = std::fs::remove_file(before);
                }
            }
        }
        Ok(held)
    }
}

impl<H: SourceHands, W: Write> idle::Waiter for Sender<'_, H, W> {
    fn read(&mut self) -> Reading {
        self.hands.idle()
    }

    fn tell(&mut self, turns: u32, waited: Duration) -> Result<()> {
        let waited_ms = waited.as_millis() as u64;
        say(
            &self.slug,
            "waiting-idle",
            json!({ "liveTurns": turns, "waitedMs": waited_ms }),
        );
        self.sealer.send(
            self.to,
            Kind::Note,
            json!({ "waiting": "idle", "liveTurns": turns, "waitedMs": waited_ms })
                .to_string()
                .as_bytes(),
        )?;
        self.to.flush().map_err(|err| {
            Fail(format!(
                "the connection to the other computer broke ({err})."
            ))
        })
    }

    fn refresh(&mut self) -> Result<()> {
        self.pass(false).map(|_| ())
    }
}

/// The source's warm stream, from its first manifest to the last byte before its end. `stopping` runs just before the
/// sandbox is stopped, so the journal says so whatever happens then.
pub fn send<H: SourceHands, W: Write>(
    sealer: &mut Sealer,
    to: &mut W,
    going: Going,
    hands: &mut H,
    stopping: &mut dyn FnMut() -> Result<()>,
    policy: idle::Policy,
    clock: &mut dyn idle::Clock,
    log: &Log,
) -> Result<Went> {
    let slug = going.plan.slug.clone();
    let dir = tempfile::tempdir()?;
    let base: Vec<String> = going
        .base
        .iter()
        .map(|(volume, _)| volume.clone())
        .collect();
    let manifest = |plan: Plan, inspect: Value, record: Option<String>, last: bool| Manifest {
        v: VERSION,
        move_id: going.move_id.clone(),
        plan,
        inspect,
        record,
        warm: Some(Warm {
            last,
            base: base.clone(),
        }),
    };
    sealer.send(
        to,
        Kind::Manifest,
        serde_json::to_string(&manifest(
            going.plan.clone(),
            going.inspect.clone(),
            going.record.clone(),
            false,
        ))?
        .as_bytes(),
    )?;
    // The image first, when it rides along: the volumes' helpers on the other side run from it.
    if going.image {
        let (command, total) = hands.image(&going.plan.image);
        say(
            &slug,
            "image",
            json!({ "image": going.plan.image, "total": total }),
        );
        stream::send(
            sealer,
            to,
            Section {
                begin: json!({ "kind": "image", "name": going.plan.image }),
                command,
                input: None,
                finish: json!({}),
                live: false,
            },
            &mut Tally::new(&slug, "warm", total),
        )?;
    }
    let volumes: Vec<PlanVolume> = going
        .plan
        .volumes
        .iter()
        .filter(|volume| {
            let stays = going.fresh_nix && super::is_nix_store(&slug, &volume.name);
            if stays {
                log.line(&format!(
                    "{}: left here, the other computer runs another processor and rebuilds it",
                    volume.name
                ));
            }
            !stays
        })
        .cloned()
        .collect();
    let mut last: HashMap<String, Option<PathBuf>> =
        volumes.iter().map(|v| (v.name.clone(), None)).collect();
    for (volume, index) in &going.base {
        if let Some(slot) = last.get_mut(volume) {
            *slot = Some(index.clone());
        }
    }
    let mut sender = Sender {
        sealer,
        to,
        hands,
        slug: slug.clone(),
        volumes,
        last,
        dir: dir.path().to_path_buf(),
        pass: 0,
        log,
    };
    sender.pass(false)?;
    if going.running && going.when_idle {
        match idle::wait(policy, clock, &mut sender)? {
            Waited::Idle { waited, refreshes } => log.line(&format!(
                "idle after {} s ({refreshes} more warm passes)",
                waited.as_secs()
            )),
            Waited::Unknown { waited } => {
                say(&slug, "waiting-idle", json!({ "unknown": true }));
                log.line(&format!(
                    "its heartbeat does not say whether a turn runs (after {} s): stopping without waiting",
                    waited.as_secs()
                ));
            }
        }
    }
    if going.running {
        say(&slug, "stopping", json!({}));
        stopping()?;
        sender.hands.stop()?;
    }
    let (plan, inspect, record) = sender.hands.stopped()?;
    if plan
        .volumes
        .iter()
        .map(|v| &v.name)
        .ne(going.plan.volumes.iter().map(|v| &v.name))
    {
        bail!("{slug}'s volumes changed while it was being copied.");
    }
    sender.sealer.send(
        sender.to,
        Kind::Manifest,
        serde_json::to_string(&manifest(plan, inspect, record, true))?.as_bytes(),
    )?;
    say(&slug, "keys", json!({}));
    for key in sender.hands.keys()? {
        sender.sealer.send(sender.to, Kind::Key, &key)?;
    }
    let bytes = sender.pass(true)?;
    Ok(Went { bytes })
}

/// Tell the target the source gave up and why, best effort: its stream then fails with this reason rather than with
/// a connection that stopped.
pub fn abort(sealer: &mut Sealer, to: &mut impl Write, reason: &str) {
    let _ = sealer.send(
        to,
        Kind::Note,
        json!({ "abort": reason }).to_string().as_bytes(),
    );
    let _ = to.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_older_targets_ack_offers_nothing_and_a_current_one_offers_warm_and_its_copy() {
        // A target from before the warm move: the cold move, as before.
        let cold = json!({ "ready": true, "needImage": false, "freshNix": false });
        assert_eq!(offer_of(&cold), Offer::default());
        // A newer word than this ic knows is still warm; a garbled one is not.
        assert!(offer_of(&json!({ "ready": true, "warm": 2 })).warm);
        assert!(!offer_of(&json!({ "ready": true, "warm": "yes" })).warm);
        let base = BaseOffer {
            move_id: "m0".into(),
            volumes: vec!["intentic-work-s".into()],
        };
        let said = ack(true, false, Some(&base));
        assert_eq!(said["needImage"], true);
        assert_eq!(
            offer_of(&said),
            Offer {
                warm: true,
                base_move: Some("m0".into()),
                base: vec!["intentic-work-s".into()],
            }
        );
        let plain = ack(false, true, None);
        assert_eq!(plain["freshNix"], true);
        assert_eq!(
            offer_of(&plain),
            Offer {
                warm: true,
                ..Offer::default()
            }
        );
    }

    fn kept(slug: &str, at: u64, move_id: Option<&str>) -> moves::Moved {
        moves::Moved {
            slug: slug.into(),
            from: moves::DEVICE_FROM.into(),
            to: "z440".into(),
            at,
            containers: vec![format!("intentic-sandbox-{slug}.moved")],
            volumes: vec![
                format!("intentic-work-{slug}"),
                format!("intentic-history-{slug}"),
            ],
            images: Vec::new(),
            remove_after: at + 100,
            removed: false,
            move_id: move_id.map(str::to_string),
            name: None,
            bytes: None,
        }
    }

    #[test]
    fn the_newest_kept_copy_of_a_device_move_is_offered_with_the_volumes_still_here() {
        let planned = vec![
            "intentic-work-s".to_string(),
            "intentic-history-s".to_string(),
            "intentic-nix-s".to_string(),
        ];
        let journal = moves::Journal {
            moved: vec![
                kept("s", 10, Some("old")),
                kept("s", 20, Some("new")),
                kept("t", 30, Some("t")),
            ],
            ..moves::Journal::default()
        };
        let (moved, offer) = base_offer(&journal, "s", 50, &planned, |_| true).unwrap();
        assert_eq!(moved.at, 20);
        assert_eq!(offer.move_id, "new");
        assert_eq!(offer.volumes, ["intentic-work-s", "intentic-history-s"]);
        // A volume removed by hand is not offered.
        let (_, offer) =
            base_offer(&journal, "s", 50, &planned, |v| v != "intentic-work-s").unwrap();
        assert_eq!(offer.volumes, ["intentic-history-s"]);
        // Past its days, removed, an engine move's, or from before moves were recorded: nothing.
        assert!(base_offer(&journal, "s", 200, &planned, |_| true).is_none());
        let mut gone = journal.clone();
        gone.moved.iter_mut().for_each(|m| m.removed = true);
        assert!(base_offer(&gone, "s", 50, &planned, |_| true).is_none());
        let mut engine = journal.clone();
        engine
            .moved
            .iter_mut()
            .for_each(|m| m.from = "intentic".into());
        assert!(base_offer(&engine, "s", 50, &planned, |_| true).is_none());
        let older = moves::Journal {
            moved: vec![kept("s", 10, None)],
            ..moves::Journal::default()
        };
        assert!(base_offer(&older, "s", 50, &planned, |_| true).is_none());
        assert!(base_offer(&journal, "s", 50, &planned, |_| false).is_none());
    }

    #[test]
    fn the_helpers_read_the_listed_paths_and_live_reads_forgive_change() {
        let strict = look_tar_args("h", "vol", false, "img", false);
        assert!(
            strict.contains(&"vol:/from:ro".to_string())
                && strict.contains(&"--no-recursion".to_string())
        );
        assert!(strict.contains(&"-i".to_string()), "the list rides stdin");
        assert!(!strict.contains(&"--ignore-failed-read".to_string()));
        assert!(!strict.contains(&"--cap-add=SYS_ADMIN".to_string()));
        let live = look_tar_args("h", "vol", true, "img", true);
        assert!(
            live.contains(&"--ignore-failed-read".to_string())
                && live.contains(&"--cap-add=SYS_ADMIN".to_string())
        );
        assert_eq!(&live[live.len() - 2..], ["-cf", "-"]);
        let look = look_args("h", "vol", false, "img");
        assert!(look.contains(&"vol:/v:ro".to_string()));
        assert_eq!(look.last().unwrap(), delta::SCRIPT);
        let rm = remove_args("h", "vol", true, "img");
        // By its name a helper that outlives its docker is removed.
        assert!([&strict, &look, &rm]
            .iter()
            .all(|args| args.join(" ").contains("--name h ")));
        assert!(
            rm.contains(&"vol:/to".to_string()) && rm.contains(&"--cap-add=SYS_ADMIN".to_string())
        );
        assert_eq!(
            &rm[rm.len() - 7..],
            ["xargs", "img", "-0", "-r", "rm", "-rf", "--"]
        );
    }

    #[test]
    fn a_look_under_stop_must_read_everything() {
        assert!(look_outcome(Some(0), true, "", "v").is_ok());
        assert!(look_outcome(Some(1), false, "find: './tmp/x': No such file", "v").is_ok());
        assert!(
            look_outcome(Some(1), true, "find: './x': Permission denied", "v")
                .unwrap_err()
                .0
                .contains("Permission denied")
        );
        assert!(look_outcome(Some(delta::SORT_FAILED), false, "", "v").is_err());
        assert!(look_outcome(None, false, "", "v").is_err());
    }
}
