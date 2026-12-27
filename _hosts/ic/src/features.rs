use serde_json::{json, Value};

/* WHAT THIS ic CAN BE ASKED TO DO, SAID BY ic ITSELF (2026-10-20). The machine agent advertises a device's optional ops
in its facts (the contract's DeviceFeatureSchema), and a page offers only what works. It used to read them off each
verb's `--help` (a flag listed is a feature had), which cannot say anything a flag does not: that a listing changed what
it means, as `rollbackTargets` did on 2026-10-19 when it began to list only the ways back that can be reached. A host
still on an ic from before that lists a pruned dev build as a way back, a `0.0.0` row nothing can download; the editor
reads the feature below to know whether the rows it is shown are ic's reachable list, rather than filtering every
host's rows blindly. `ic features --json` is this list, and the agent asks it first, scraping help only for an ic from
before this verb. golden/ic-features.json in the contract is this list, held there by both sides' tests. */

/// Every optional op this ic implements, in the contract's words. A word is added here in the release that implements
/// it, never sooner: an agent advertises exactly this.
pub const FEATURES: [&str; 16] = [
    "reshape-later",
    "set-shape",
    "rollback-to",
    "background-prepare",
    "sleep",
    // `sandbox list --json`'s `rollbackTargets` names only ways back a rollback can reach (versions.rs `ways_back`).
    "reachable-ways-back",
    // (2026-10-27) `ic sandbox egress`: a sandbox's egress policy set, shown and followed, and `egress` on list rows.
    "egress",
    // (2026-11-11) `ic sandbox move-out` / `move-in`: one sandbox moved to another of the owner's computers over one
    // encrypted stream (sandbox/device_move).
    "sandbox-move",
    // (2026-12-01) That stream agreed with hkem/1, X25519 + ML-KEM-1024 (device_move/wire.rs, ICMOVE2), and the classical
    // ICMOVE1 gone: an ic with this word moves only to and from another that says it.
    "sandbox-move-pq",
    // (2026-12-09) The warm move (device_move/warm.rs): copied while the sandbox runs and stopped only for the changes
    // since, `move-out --when-idle`, a move back sent as changes onto the copy kept here, and `ic sandbox moved`. Used
    // only when both ics say it; otherwise the cold move.
    "sandbox-move-warm",
    // (2026-12-09) `ic sandbox apply <slug> <hash>`: an approved environment put into the running sandbox without a
    // restart, when its new steps only add to the build it runs (sandbox/live_apply).
    "live-apply",
    // (2026-12-27) That apply keeps the programs installed in the sandbox since it was made, and waits for one being
    // installed (live_apply/commit.rs), so installing beside it is safe.
    "live-apply-packages",
    // (2026-12-15) `ic sandbox backup --to <folder> [--all]`, `backups-in`, `backup-kit`, `backup-kit-open` and
    // `lastBackup` on list rows (sandbox/backup_drive.rs, backup_kit.rs).
    "backup-drive",
    // (2026-12-15) `ic sandbox backup-restore --create`: a sandbox made from the definition its backup carries, as
    // itself (sandbox/device_move/from_backup.rs).
    "restore-create",
    // (2026-12-15) `ic sandbox backup-delete <slug>`: the one backup this device keeps of a sandbox on its own disk
    // deleted, and `backupBytes` on list rows, what it takes there (sandbox/backup.rs).
    "backup-delete",
    // (2026-12-21) `INTENTIC_EVENTS=1`: every line as a typed event (ic-client/src/event.rs), so a reader asks for them
    // only of an ic that has them.
    "events",
];

/// The answer, as one JSON line.
pub fn answer() -> Value {
    json!({ "features": FEATURES })
}

/// `ic features [--json]`.
pub fn run(as_json: bool) -> crate::util::Result<()> {
    if as_json {
        // allow(terminal-output): the --json answer, one line the machine agent reads.
        println!("{}", answer());
    } else {
        for feature in FEATURES {
            // allow(terminal-output): the plain answer, one feature a line.
            println!("{feature}");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOLDEN: &str = include_str!("../../../_shared/sandbox-contract/golden/ic-features.json");

    #[test]
    fn the_features_ic_says_it_has_are_the_contracts_golden_list() {
        let golden: Value = serde_json::from_str(GOLDEN).expect("golden parses");
        assert_eq!(answer(), golden);
    }
}
