use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::into::{self, Manager};
use super::receive::{Carried, Mode};
use super::{finish, here_target, load, remove_made, update, Manifest, Plan, VERSION};
use crate::docker;
use crate::logfile::Log;
use crate::sandbox::{container_of, now_ms, parked_of};
use crate::util::{bail, Fail, Result};

/* A SANDBOX MADE FROM ITS BACKUP, AS ITSELF (2026-12-15).

A backup used to hold a sandbox's files and nothing of the sandbox: bringing it back on a fresh computer meant setting up
a new sandbox first and restoring into it (`backup-restore --into`), which got the files back under another identity,
another address and none of its connections. Every full backup now also carries the sandbox's DEFINITION, what a move's
manifest carries for the target to make it (out.rs's plan, the container's whole inspect with its env and connect
credentials, the channel record), sealed under the backup password (backup_seal.rs `seal_definition`). From it
`backup-restore --create` makes the sandbox the way `move-in` makes an arriving one (into.rs `prepare` and `make`):
stamped as this side's, its image pulled from the registry or built from its recipe, its volumes made with their labels
and filled from the snapshot, its keys placed, the takeover marker set so the platform makes this computer its host,
started, and its tunnel waited for. A failure before it runs takes away everything it made, through the same journal a
move's target keeps (mod.rs `Attempt`), so a crash is cleaned by the next `recover`. */

/// What a backup carries to make the sandbox again.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Definition {
    pub v: u32,
    pub plan: Plan,
    pub inspect: Value,
    #[serde(default)]
    pub record: Option<String>,
}

pub const DEFINITION_VERSION: u32 = 1;

/// The sandbox's definition as JSON, read off its live container. None, said in the log, when it cannot be: no live
/// container (a parked one mid-swap, or volumes alone), a sandbox from before the run contract, a key rotation halfway.
pub fn definition_of(slug: &str, log: &Log) -> Option<Vec<u8>> {
    match super::out::plan_for_backup(slug, log) {
        Ok((plan, inspect)) => serde_json::to_vec(&Definition {
            v: DEFINITION_VERSION,
            plan,
            inspect,
            record: std::fs::read_to_string(crate::record::record_path(slug)).ok(),
        })
        .ok(),
        Err(Fail(why)) => {
            log.line(&format!(
                "this backup carries no definition of {slug}, so it restores with --into only: {why}"
            ));
            None
        }
    }
}

/// The definition out of its JSON; refused for a version this ic does not read.
pub fn parse(bytes: &[u8]) -> Result<Definition> {
    let definition: Definition = serde_json::from_slice(bytes).map_err(|err| {
        Fail(format!(
            "the sandbox's definition in this backup does not read ({err})"
        ))
    })?;
    if definition.v != DEFINITION_VERSION {
        bail!("the sandbox's definition in this backup is of a version this ic does not read; update ic");
    }
    Ok(definition)
}

/// The plan a restore runs: started whatever the sandbox was doing when it was backed up, sized by the snapshot (the
/// plan a backup carries measures nothing). Its tunnel is waited for after it is made (`create`), never inside `make`,
/// where a slow tunnel would take away a sandbox already restored whole. Pure.
pub fn restore_plan(plan: &Plan, bytes: Option<u64>) -> Plan {
    let mut plan = plan.clone();
    plan.running = true;
    plan.reachable = false;
    if let Some(bytes) = bytes {
        plan.bytes = bytes;
        for volume in &mut plan.volumes {
            volume.bytes = 0;
        }
    }
    plan
}

/// The volumes a backup fills, with where the sandbox mounts them: its workspace and its history. Pure.
pub fn filled_volumes(plan: &Plan) -> Vec<(String, String)> {
    plan.volumes
        .iter()
        .filter(|volume| volume.destination == "/work" || volume.destination == "/history")
        .map(|volume| (volume.name.clone(), volume.destination.clone()))
        .collect()
}

/// What restores a snapshot into the volumes it is given, each as (name, destination).
pub type Fill<'a> = dyn FnMut(&[(String, String)]) -> Result<()> + 'a;

/// Make the sandbox on this computer from its definition. `phase` is told each step's word, `fill` writes the snapshot
/// into the volumes it is given (name, destination). Returns this computer's label.
pub fn create(
    definition: Definition,
    bytes: Option<u64>,
    at_rest_key: Option<Vec<u8>>,
    backup_key: Option<Vec<u8>>,
    phase: &dyn Fn(&str),
    fill: &mut Fill,
    log: &Log,
) -> Result<String> {
    let plan = restore_plan(&definition.plan, bytes);
    let slug = plan.slug.clone();
    for name in [container_of(&slug), parked_of(&slug)] {
        if docker::container_exists(&name) {
            bail!("a sandbox {slug} is already on this computer ({name}): restore into it with --into {slug}, or remove it first.");
        }
    }
    let move_id = format!("restore-{slug}-{}", now_ms());
    update(&move_id, |attempt| {
        attempt.slug = slug.clone();
        attempt.role = "target".to_string();
    })?;
    let _beat = super::beat(&move_id);
    let made = (|| -> Result<String> {
        phase("image");
        let (need_image, kept) = into::prepare(&plan, false, log)?;
        if kept.is_some() {
            bail!("this computer keeps a copy of {slug} from an earlier move; `ic sandbox moved` lists it. Remove that copy, then restore again.");
        }
        if need_image {
            bail!(
                "its image {} is in no registry this computer reaches and its backup carries no recipe that makes it. Build or pull it here, then restore again.",
                plan.image
            );
        }
        phase("volumes");
        let on = here_target();
        for volume in &plan.volumes {
            into::create_volume(&on, &volume.name, &volume.labels)?;
            let name = volume.name.clone();
            update(&move_id, |attempt| attempt.volumes.push(name))?;
        }
        phase("files");
        fill(&filled_volumes(&plan))?;
        let carried = Carried {
            manifest: Manifest {
                v: VERSION,
                move_id: move_id.clone(),
                plan: plan.clone(),
                inspect: definition.inspect.clone(),
                record: definition.record.clone(),
                warm: None,
            },
            at_rest_key,
            backup_key,
            mode: Mode::Cold,
            looked: Vec::new(),
        };
        phase("creating");
        into::make(&move_id, &plan, &carried, Manager::Ic, log)
    })();
    match made {
        Ok(label) => {
            finish(&move_id);
            // Made and started: a tunnel that is slow to come up is said, never a reason to take it away.
            phase("tunnel");
            if let Err(Fail(why)) = into::wait_tunnel(&slug, &container_of(&slug)) {
                log.line(&why);
                crate::ui::warn(&format!(
                    "{slug} is restored and running, but {why} Look at `ic sandbox logs {slug}`."
                ));
            }
            Ok(label)
        }
        Err(failed) => {
            if let Some(attempt) = load().attempts.into_iter().find(|a| a.move_id == move_id) {
                remove_made(&attempt, &here_target());
            }
            finish(&move_id);
            Err(failed)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::device_move::PlanVolume;

    fn plan() -> Plan {
        serde_json::from_value(serde_json::json!({
            "v": VERSION, "slug": "sandbox-abc", "image": "img", "baseImage": "img", "baseDigest": null,
            "imageDigest": null, "recipe": null, "carryImage": false,
            "volumes": [
                { "name": "w", "destination": "/work", "dockerData": false, "bytes": 5 },
                { "name": "h", "destination": "/history", "dockerData": false, "bytes": 5 },
                { "name": "d", "destination": "/var/lib/docker", "dockerData": true, "bytes": 5 }
            ],
            "bytes": 15, "running": false, "keyId": null, "backupKey": true, "reachable": false,
            "icVersion": "1", "from": "rog", "arch": null
        }))
        .expect("a plan")
    }

    #[test]
    fn a_restored_sandbox_is_started_and_sized_by_its_snapshot() {
        let restored = restore_plan(&plan(), Some(1_000));
        assert!(
            restored.running && !restored.reachable,
            "its tunnel is waited for after make, never inside it"
        );
        assert_eq!(restored.bytes, 1_000);
        assert!(restored
            .volumes
            .iter()
            .all(|volume: &PlanVolume| volume.bytes == 0));
        assert_eq!(restore_plan(&plan(), None).bytes, 15);
    }

    #[test]
    fn only_the_workspace_and_history_are_filled_from_the_backup() {
        assert_eq!(
            filled_volumes(&plan()),
            vec![
                ("w".to_string(), "/work".to_string()),
                ("h".to_string(), "/history".to_string())
            ]
        );
    }

    #[test]
    fn a_definition_round_trips_and_an_unknown_version_is_refused() {
        let definition = Definition {
            v: DEFINITION_VERSION,
            plan: plan(),
            inspect: serde_json::json!({"Id": "x"}),
            record: None,
        };
        let bytes = serde_json::to_vec(&definition).unwrap();
        assert_eq!(parse(&bytes).unwrap().plan.slug, "sandbox-abc");
        let mut newer = serde_json::to_value(&definition).unwrap();
        newer["v"] = serde_json::json!(2);
        assert!(parse(&serde_json::to_vec(&newer).unwrap()).is_err());
    }
}
