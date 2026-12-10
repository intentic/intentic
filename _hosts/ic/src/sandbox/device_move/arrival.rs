use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::engine::moves;
use crate::logfile::intentic_home;
use crate::util::Result;

/* WHAT ARRIVED HERE ON A WARM MOVE, KEPT FOR A MOVE BACK (2026-12-09, mod.rs "THE WARM MOVE"). The look a target checked
each volume by is the volume as it arrived, ctime for ctime, and the computer it came from keeps exactly that as its
`.moved` copy for KEEP_DAYS. So the looks are kept here, one folder per sandbox, beside the move that brought them: a
move back to that computer within its days sends only what changed since. A later arrival of the same sandbox replaces
the folder; moving it away from here, or the copy's days running out over there, removes it. */

/// What one arrival kept.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Arrival {
    /// The move that brought it: the kept copy over there names the same one.
    pub move_id: String,
    /// The computer it came from, as that ic labels itself.
    pub from: String,
    pub at: u64,
    /// The volumes whose looks are kept.
    pub volumes: Vec<String>,
}

const RECORD: &str = "arrival.json";

fn moves_dir() -> PathBuf {
    intentic_home().join("moves")
}

/// Where a sandbox's arrival is kept.
pub fn dir(slug: &str) -> PathBuf {
    moves_dir().join("arrived").join(slug)
}

/// Where a receive in progress keeps its looks until the sandbox is up.
pub fn staging(move_id: &str) -> PathBuf {
    moves_dir().join(format!("arriving-{move_id}"))
}

/// A volume's look in an arrival's folder. Volume names are docker's (letters, digits, `_.-`). Pure.
pub fn index(dir: &Path, volume: &str) -> PathBuf {
    dir.join(format!("{volume}.idx"))
}

/// The arrival kept for `slug`, when there is one and its record reads.
pub fn load(slug: &str) -> Option<Arrival> {
    let text = std::fs::read_to_string(dir(slug).join(RECORD)).ok()?;
    serde_json::from_str(&text).ok()
}

/// The volumes a move may send as changes onto the copy the target kept: the ones it offered, of the move this
/// computer's arrival came by, whose looks are here, and that this move sends at all. Pure.
pub fn usable(
    offered_move: Option<&str>,
    offered: &[String],
    arrived: Option<&Arrival>,
    sent: impl Fn(&str) -> bool,
    looked: impl Fn(&str) -> bool,
) -> Vec<String> {
    let (Some(wanted), Some(arrived)) = (offered_move, arrived) else {
        return Vec::new();
    };
    if wanted != arrived.move_id {
        return Vec::new();
    }
    offered
        .iter()
        .filter(|volume| arrived.volumes.contains(volume) && sent(volume) && looked(volume))
        .cloned()
        .collect()
}

/// Make the staged looks of a receive that came up this sandbox's arrival, replacing any earlier one.
pub fn commit(slug: &str, arrival: &Arrival) -> Result<()> {
    let staged = staging(&arrival.move_id);
    std::fs::write(staged.join(RECORD), serde_json::to_string_pretty(arrival)?)?;
    let kept = dir(slug);
    if let Some(parent) = kept.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let _ = std::fs::remove_dir_all(&kept);
    std::fs::rename(&staged, &kept)?;
    Ok(())
}

/// The sandbox left this computer: what arrived of it is no base for anything any more.
pub fn forget(slug: &str) {
    let _ = std::fs::remove_dir_all(dir(slug));
}

/// Whether an arrival is past every copy it could match: the computer it came from keeps its copy KEEP_DAYS, a day of
/// slack beside it. Pure.
pub fn expired(arrival: &Arrival, now: u64) -> bool {
    arrival.at + (moves::KEEP_DAYS + 1) * moves::DAY_MS <= now
}

/// Remove the arrivals no kept copy can match any more, and any whose record does not read.
pub fn prune(now: u64) {
    let Ok(entries) = std::fs::read_dir(moves_dir().join("arrived")) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let arrival = std::fs::read_to_string(path.join(RECORD))
            .ok()
            .and_then(|text| serde_json::from_str::<Arrival>(&text).ok());
        if arrival.is_none_or(|arrival| expired(&arrival, now)) {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arrival() -> Arrival {
        Arrival {
            move_id: "m1".into(),
            from: "rog".into(),
            at: 1_000,
            volumes: vec!["intentic-work-s".into(), "intentic-history-s".into()],
        }
    }

    #[test]
    fn only_the_offered_volumes_of_the_same_move_with_their_looks_are_sent_as_changes() {
        let offered = vec![
            "intentic-work-s".to_string(),
            "intentic-history-s".to_string(),
            "intentic-nix-s".to_string(),
        ];
        let all = |_: &str| true;
        assert_eq!(
            usable(Some("m1"), &offered, Some(&arrival()), all, all),
            ["intentic-work-s", "intentic-history-s"]
        );
        // Another move's copy over there, or none kept here: every volume is copied whole.
        assert!(usable(Some("m0"), &offered, Some(&arrival()), all, all).is_empty());
        assert!(usable(Some("m1"), &offered, None, all, all).is_empty());
        assert!(usable(None, &offered, Some(&arrival()), all, all).is_empty());
        // A volume this move leaves behind, or whose look is gone.
        assert_eq!(
            usable(
                Some("m1"),
                &offered,
                Some(&arrival()),
                |v| v != "intentic-work-s",
                all
            ),
            ["intentic-history-s"]
        );
        assert_eq!(
            usable(Some("m1"), &offered, Some(&arrival()), all, |v| v
                != "intentic-history-s"),
            ["intentic-work-s"]
        );
    }

    #[test]
    fn an_arrival_lasts_as_long_as_the_copy_it_matches_and_a_day() {
        let day = moves::DAY_MS;
        assert!(!expired(&arrival(), 1_000 + moves::KEEP_DAYS * day));
        assert!(expired(&arrival(), 1_000 + (moves::KEEP_DAYS + 1) * day));
        let text = serde_json::to_string(&arrival()).unwrap();
        assert!(text.contains("\"moveId\":\"m1\""));
        assert_eq!(serde_json::from_str::<Arrival>(&text).unwrap(), arrival());
    }
}
