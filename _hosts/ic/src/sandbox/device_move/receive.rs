use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::path::PathBuf;
use std::process::Command;

use serde_json::{json, Value};

use super::stream::{Incoming, Tally};
use super::wire::{Kind, Session};
use super::{delta, quoted, refuse_unplanned, same_sandbox, say, Manifest, Plan};
use crate::util::{bail, Fail, Result};

/* THE TARGET'S READING OF THE STREAM, cold or warm (mod.rs "THE WARM MOVE"). The records and their order are checked
here; what they do to this computer (a volume made, a tar written into it, paths removed, a volume listed) is the
`Hands`' (into.rs's docker, or a test's folders), so the same reading is tested end to end without an engine.

A cold stream: the manifest, keys, the image when asked, then per volume one `volume` section into a new volume, its
Finish checked by the cold manifest. A warm stream (its first manifest says `warm`): the image, per volume a `volume`
section (or, on the copy kept here, `remove` and `delta` sections), maybe more `remove`/`delta` rounds and `Note`s while
the source waits, the manifest under stop (`final`), the keys, then per volume its last `remove` and `delta`, whose
Finish is checked by a look at the whole volume here. Every volume must be checked after the final manifest. */

/// How the stream comes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Cold,
    Warm,
}

/// What reading the stream does to this computer.
pub trait Hands {
    /// The first manifest is in: cold, or warm with `base` the volumes sent as changes onto the copy kept here. Answers
    /// the volumes that are here before any section (the kept ones, taken).
    fn begin(&mut self, mode: Mode, base: &[String]) -> Result<Vec<String>>;
    fn create_volume(&mut self, name: &str, labels: &BTreeMap<String, String>) -> Result<()>;
    /// The process a section's tar is written into the volume by.
    fn writer(&mut self, name: &str, docker_data: bool) -> Result<Command>;
    fn image_loader(&mut self) -> Command;
    fn image_here(&mut self, image: &str) -> bool;
    fn remove(&mut self, name: &str, docker_data: bool, paths: &[&[u8]]) -> Result<()>;
    /// The cold move's check of a volume (engine/moves.rs MANIFEST).
    fn cold_manifest(&mut self, name: &str, docker_data: bool) -> Result<(u64, String)>;
    /// A look at the volume as it is now (delta.rs), kept as its arrival; answers where.
    fn look(&mut self, name: &str, docker_data: bool) -> Result<PathBuf>;
    /// A section broke mid-way: whatever still writes into the volume goes.
    fn writer_gone(&mut self);
}

/// What arrived beside the volumes.
pub struct Carried {
    pub manifest: Manifest,
    pub at_rest_key: Option<Vec<u8>>,
    pub backup_key: Option<Vec<u8>>,
    pub mode: Mode,
    /// The volumes checked by a look here (a warm move's), whose looks are this sandbox's arrival.
    pub looked: Vec<String>,
}

enum Open {
    /// Bytes into a volume: a cold or a warm first copy (`fresh`), or a warm round's changes.
    Volume {
        name: String,
        docker_data: bool,
        fresh: bool,
        into: Incoming,
    },
    Image {
        name: String,
        into: Incoming,
    },
    /// The paths a warm round removes, gathered whole before any goes.
    Remove {
        name: String,
        docker_data: bool,
        paths: Vec<u8>,
    },
}

/// The most a removal list may hold: a deleted tree of a million paths, with room.
const MAX_REMOVALS: usize = 256 << 20;

/// Read the stream to its end. Fails on anything out of order, and on a volume that does not check.
pub fn take<H: Hands>(
    session: &mut Session,
    connection: &mut impl Read,
    move_id: &str,
    plan: &Plan,
    fresh_nix: bool,
    hands: &mut H,
) -> Result<Carried> {
    let slug = &plan.slug;
    let mut manifest: Option<Manifest> = None;
    let mut mode: Option<Mode> = None;
    let mut last_manifest = false;
    let (mut at_rest_key, mut backup_key) = (None, None);
    let mut open: Option<Open> = None;
    let mut here: BTreeSet<String> = BTreeSet::new();
    let mut checked: BTreeSet<String> = BTreeSet::new();
    let mut looked: Vec<String> = Vec::new();
    let mut tally = Tally::new(slug, "receiving", plan.bytes);
    let planned = |name: &str| plan.volumes.iter().find(|v| v.name == name);
    let outcome = (|| -> Result<()> {
        loop {
            let (kind, payload) = session.receive.next(connection)?;
            match kind {
                Kind::Manifest => {
                    let arrived: Manifest = serde_json::from_slice(&payload)
                        .map_err(|err| Fail(format!("the manifest is not readable: {err}")))?;
                    if arrived.move_id != move_id {
                        bail!("the stream belongs to another move.");
                    }
                    if let Some(reason) = same_sandbox(plan, &arrived.plan) {
                        bail!("{reason}");
                    }
                    refuse_unplanned(plan, &arrived.inspect)?;
                    match mode {
                        None => {
                            let first = if arrived.warm.is_some() {
                                Mode::Warm
                            } else {
                                Mode::Cold
                            };
                            let base = arrived
                                .warm
                                .as_ref()
                                .map(|warm| warm.base.clone())
                                .unwrap_or_default();
                            here.extend(hands.begin(first, &base)?);
                            mode = Some(first);
                        }
                        Some(Mode::Warm) if !last_manifest && open.is_none() => {}
                        _ => bail!("the stream is out of order."),
                    }
                    if arrived.warm.as_ref().is_some_and(|warm| warm.last) {
                        last_manifest = true;
                        // Only what is checked against the sandbox under stop counts.
                        checked.clear();
                        looked.clear();
                    }
                    manifest = Some(arrived);
                }
                Kind::Key if manifest.is_none() => bail!("the stream is out of order."),
                Kind::Key => match payload.split_first() {
                    Some((1, key)) => at_rest_key = Some(key.to_vec()),
                    Some((2, key)) => backup_key = Some(key.to_vec()),
                    _ => bail!("the other computer sent a key of an unknown kind."),
                },
                Kind::Begin => {
                    if manifest.is_none() || open.is_some() {
                        bail!("the stream is out of order.");
                    }
                    let begin: Value = serde_json::from_slice(&payload).unwrap_or(Value::Null);
                    let name = begin["name"].as_str().unwrap_or_default().to_string();
                    let warm = mode == Some(Mode::Warm);
                    open = Some(match begin["kind"].as_str() {
                        Some("volume") => {
                            let Some(volume) = planned(&name) else {
                                bail!(
                                    "the stream carries a volume ({}) the plan never named.",
                                    quoted(&name, 200)
                                );
                            };
                            if here.contains(&name) {
                                bail!("the stream copies {name} whole a second time.");
                            }
                            hands.create_volume(&name, &volume.labels)?;
                            here.insert(name.clone());
                            say(
                                slug,
                                "volume",
                                json!({ "volume": name, "total": volume.bytes }),
                            );
                            Open::Volume {
                                docker_data: volume.docker_data,
                                fresh: true,
                                into: Incoming::start(hands.writer(&name, volume.docker_data)?)?,
                                name,
                            }
                        }
                        Some(kind @ ("remove" | "delta")) if warm => {
                            let Some(volume) = planned(&name) else {
                                bail!(
                                    "the stream carries a volume ({}) the plan never named.",
                                    quoted(&name, 200)
                                );
                            };
                            if !here.contains(&name) {
                                bail!("the stream sends changes to {name} before the volume.");
                            }
                            if kind == "remove" {
                                Open::Remove {
                                    name,
                                    docker_data: volume.docker_data,
                                    paths: Vec::new(),
                                }
                            } else {
                                Open::Volume {
                                    docker_data: volume.docker_data,
                                    fresh: false,
                                    into: Incoming::start(
                                        hands.writer(&name, volume.docker_data)?,
                                    )?,
                                    name,
                                }
                            }
                        }
                        Some("image") if name == plan.image => Open::Image {
                            into: Incoming::start(hands.image_loader())?,
                            name,
                        },
                        _ => bail!(
                            "the stream carries something this ic does not know ({}).",
                            quoted(&begin.to_string(), 200)
                        ),
                    });
                }
                Kind::Data => match open.as_mut() {
                    Some(Open::Volume { into, .. } | Open::Image { into, .. }) => {
                        into.write(&payload)?;
                        tally.add(payload.len() as u64);
                    }
                    Some(Open::Remove { paths, .. }) => {
                        if paths.len() + payload.len() > MAX_REMOVALS {
                            bail!("the other computer's list of removals is over the limit.");
                        }
                        paths.extend_from_slice(&payload);
                    }
                    None => bail!("the stream is out of order."),
                },
                Kind::Finish => {
                    let finish: Value = serde_json::from_slice(&payload).unwrap_or(Value::Null);
                    let theirs = (
                        finish["files"].as_u64(),
                        finish["hash"].as_str().map(str::to_string),
                    );
                    match open.take() {
                        Some(Open::Volume {
                            name,
                            docker_data,
                            fresh,
                            into,
                        }) => {
                            into.close()
                                .map_err(|Fail(reason)| Fail(format!("{name}: {reason}")))?;
                            tally.say();
                            if mode == Some(Mode::Cold) {
                                let ours = hands.cold_manifest(&name, docker_data)?;
                                if theirs != (Some(ours.0), Some(ours.1.clone())) {
                                    bail!("the copy of {name} does not match the original ({} files there, {} here).", theirs.0.unwrap_or(0), ours.0);
                                }
                                checked.insert(name.clone());
                                say(
                                    slug,
                                    "volume",
                                    json!({ "volume": name, "files": ours.0, "checked": true }),
                                );
                            } else if last_manifest && !fresh {
                                let (Some(files), Some(hash)) = theirs else {
                                    bail!("the last changes to {name} came without what to check them by.");
                                };
                                let index = hands.look(&name, docker_data)?;
                                let ours = delta::manifest(&mut delta::Reader::new(
                                    std::io::BufReader::new(std::fs::File::open(&index)?),
                                )?)?;
                                if (files, hash.as_str()) != (ours.0, ours.1.as_str()) {
                                    bail!("the copy of {name} does not match the original ({files} files there, {} here).", ours.0);
                                }
                                checked.insert(name.clone());
                                looked.push(name.clone());
                                say(
                                    slug,
                                    "volume",
                                    json!({ "volume": name, "files": ours.0, "checked": true }),
                                );
                            }
                        }
                        Some(Open::Remove {
                            name,
                            docker_data,
                            paths,
                        }) => {
                            let paths = delta::removals(&paths)?;
                            if !paths.is_empty() {
                                hands.remove(&name, docker_data, &paths)?;
                            }
                        }
                        Some(Open::Image { name, into }) => {
                            into.close()
                                .map_err(|Fail(reason)| Fail(format!("{name}: {reason}")))?;
                            if !hands.image_here(&name) {
                                bail!("{name} did not arrive whole.");
                            }
                        }
                        None => bail!("the stream is out of order."),
                    }
                }
                Kind::Note if mode == Some(Mode::Warm) && open.is_none() => {
                    let note: Value = serde_json::from_slice(&payload).unwrap_or(Value::Null);
                    if let Some(reason) = note["abort"].as_str() {
                        bail!("the other computer gave up: {reason}");
                    }
                    if note["waiting"].as_str() == Some("idle") {
                        say(
                            slug,
                            "waiting-idle",
                            json!({ "liveTurns": note["liveTurns"], "waitedMs": note["waitedMs"] }),
                        );
                    }
                }
                Kind::End if open.is_none() => return Ok(()),
                Kind::End => bail!("the stream ended inside a section."),
                Kind::Note | Kind::Verdict | Kind::Ack => bail!("the source answered out of turn."),
            }
        }
    })();
    if let Err(error) = outcome {
        match open.take() {
            Some(Open::Volume { into, .. } | Open::Image { into, .. }) => into.abandon(),
            Some(Open::Remove { .. }) | None => {}
        }
        hands.writer_gone();
        return Err(error);
    }
    let (Some(manifest), Some(mode)) = (manifest, mode) else {
        bail!("the stream ended without saying what it carried.");
    };
    if mode == Mode::Warm && !last_manifest {
        bail!("the stream ended before the sandbox was stopped there.");
    }
    // The Nix store the source left behind, made empty here with its labels (a source from before `freshNix` sent it),
    // unless the copy kept here holds this computer's own.
    for volume in plan
        .volumes
        .iter()
        .filter(|v| fresh_nix && super::is_nix_store(slug, &v.name))
    {
        if !here.contains(&volume.name) {
            hands.create_volume(&volume.name, &volume.labels)?;
            here.insert(volume.name.clone());
        }
        checked.insert(volume.name.clone());
    }
    for volume in &plan.volumes {
        if !here.contains(&volume.name) {
            bail!("the stream ended without {}.", volume.name);
        }
        if !checked.contains(&volume.name) {
            bail!(
                "the stream ended without the last changes to {}.",
                volume.name
            );
        }
    }
    Ok(Carried {
        manifest,
        at_rest_key,
        backup_key,
        mode,
        looked,
    })
}
