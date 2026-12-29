use crate::docker;
use crate::record::{self, ChannelRecord};
use crate::sandbox::fix::report::DEFAULT_PLATFORM;
use crate::sandbox::{copied, desired};
use crate::shape::Shape;
use crate::ui;
use crate::util::Result;

/* ONE RECORD PER SANDBOX, WHICHEVER ic READS IT.

The channel record lives in the home directory of whoever ran ic, and one Docker engine can be driven from several: on
a Windows PC with WSL the Windows side's ic and a distro's ic see the same containers from two homes, and `sudo ic`
sees root's. Each kept its own record, so a rollback target recorded from one side was invisible from the other, and
the probation watch of one side knew nothing of a swap made from the other. A copy on the sandbox's own /history
volume travels with the sandbox instead: every flow that moves the container writes it beside the home file, and reads
whichever copy is newer. */

const DIR: &str = "/history/.ic";

/// Put the home record (and the pre-swap record, when there is one) on the sandbox's volume, through whichever of its
/// containers exists: the live one, or the one a swap parked. Best-effort: the home file is still the record.
pub fn push(slug: &str) {
    let Some(container) = holder(slug) else {
        return;
    };
    let Ok(dir) = tempfile::tempdir() else { return };
    let staged = dir.path().join(".ic");
    if std::fs::create_dir_all(&staged).is_err() {
        return;
    }
    let Ok(current) = record::read(slug) else {
        return;
    };
    if std::fs::write(staged.join("channel"), record::serialize(&current)).is_err() {
        return;
    }
    match record::read_before(slug) {
        Ok(Some(before)) => {
            let _ = std::fs::write(staged.join("channel.before"), record::serialize(&before));
        }
        // No swap in flight: an older pre-swap copy on the volume must not outlive the one at home.
        _ => {
            let _ = std::fs::write(staged.join("channel.before"), "");
        }
    }
    // `docker cp <dir> <container>:/history` lands it at /history/.ic whether or not that exists yet, and works on a
    // stopped container, which is exactly the state of the one a swap has parked.
    docker::quiet(&[
        "cp",
        &staged.to_string_lossy(),
        &format!("{container}:/history"),
    ]);
}

/// The record this machine should act on: the home copy, unless the one on the sandbox's volume is newer, in which
/// case it is adopted here first (both files), so every later read in this run agrees with it.
///
/// A shape saved for the next restart may ask for privileges or the GPUs, and only this computer's own word, or the
/// container as it was started here, grants those: the volume is the sandbox's own to write, and one that wrote itself
/// `privileged` there would be given it at the next restart.
pub fn reconcile(slug: &str) -> ChannelRecord {
    match holder(slug) {
        Some(container) => reconcile_on(slug, &container),
        None => record::read(slug).unwrap_or_default(),
    }
}

/// `reconcile` for a caller that knows which container holds the sandbox's volume.
pub fn reconcile_on(slug: &str, container: &str) -> ChannelRecord {
    let home = record::read(slug).unwrap_or_default();
    let Some(volume) = fetch(container, "channel").map(|text| record::parse(&text)) else {
        return home;
    };
    if !newer(&volume, &home) {
        return home;
    }
    let mut volume = adopted(volume, &home);
    if let Some(asked) = volume
        .desired
        .as_ref()
        .filter(|shape| shape.privileged || shape.gpus)
    {
        let runs = desired::running(container);
        let granted = held_to(asked, home.desired.as_ref(), &runs);
        if granted != *asked {
            let what = if granted.privileged != asked.privileged {
                "--privileged on"
            } else {
                "--gpus on"
            };
            ui::warn(&format!("the shape saved for {slug}'s next restart asks for more than this computer ever granted it, so that part is left out. If it is yours: ic sandbox shape {slug} {what} --when next-restart"));
            volume.desired = Some(granted);
        }
    }
    let _ = record::write_file(&record::record_path(slug), &volume);
    match fetch(container, "channel.before").filter(|text| !text.trim().is_empty()) {
        Some(before) => {
            let _ = record::write_before(slug, &record::parse(&before));
        }
        None => record::remove_before(slug),
    }
    volume
}

/// The shape the volume's copy asks for, with the privileges this computer has given or saved for it and no others. Pure.
fn held_to(asked: &Shape, saved: Option<&Shape>, runs: &Shape) -> Shape {
    let given =
        |switch: fn(&Shape) -> bool| switch(asked) && (switch(runs) || saved.is_some_and(switch));
    Shape {
        privileged: given(|shape| shape.privileged),
        gpus: given(|shape| shape.gpus),
        ..asked.clone()
    }
}

/// The copy on the volume of `container`, read and NOT adopted here: what a verb that only needs to know what another
/// side's record names (tidy, about a sandbox it adopts while its keeper is silent) reads without making that record this
/// home's. None when the volume holds no copy; fails when it could not be read.
pub fn volume_record(container: &str) -> Result<Option<ChannelRecord>> {
    Ok(copied::text(container, &format!("{DIR}/channel"))?.map(|text| record::parse(&text)))
}

/// Whether the volume's copy should win: it was written later, or the home has none at all. Pure.
pub fn newer(volume: &ChannelRecord, home: &ChannelRecord) -> bool {
    match (volume.written, home.written) {
        (Some(volume), Some(home)) => volume > home,
        (Some(_), None) => *home == ChannelRecord::default() || home.current.is_none(),
        _ => false,
    }
}

/// The volume's copy as this machine keeps it: a report key cached here (record::remember_report) is a derived fact
/// the other side may never have derived, so it is carried over rather than lost.
///
/// (2026-10-27) The egress policy home holds always stands: the copy on the volume is the sandbox's own to write (it is
/// root in its container), so a newer-stamped copy saying `open` must not open the fence. Only a home that holds no
/// policy at all takes the volume's, which can only be tighter than none.
///
/// Where this computer posts its reports is no word of the sandbox's either: an address only the volume names is dropped
/// with its key, and the next report reads both off the container (fix/report.rs `target_of`). Pure.
pub fn adopted(volume: ChannelRecord, home: &ChannelRecord) -> ChannelRecord {
    let egress = home.egress.clone().or(volume.egress.clone());
    let known = volume.report_platform.is_none()
        || volume.report_platform == home.report_platform
        || volume.report_platform.as_deref() == Some(DEFAULT_PLATFORM);
    if volume.report_key.is_some() && known {
        return ChannelRecord { egress, ..volume };
    }
    ChannelRecord {
        report_key: home.report_key.clone(),
        report_platform: home.report_platform.clone(),
        egress,
        ..volume
    }
}

/// The container that holds the sandbox's volume: the live one, else the parked one.
fn holder(slug: &str) -> Option<String> {
    [
        crate::sandbox::container_of(slug),
        crate::sandbox::parked_of(slug),
    ]
    .into_iter()
    .find(|name| docker::container_exists(name))
}

fn fetch(container: &str, name: &str) -> Option<String> {
    copied::text(container, &format!("{DIR}/{name}"))
        .ok()
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{Reply, World};

    fn at(written: Option<u64>, current: Option<&str>) -> ChannelRecord {
        ChannelRecord {
            written,
            current: current.map(str::to_string),
            ..ChannelRecord::default()
        }
    }

    #[test]
    fn the_later_copy_wins_and_a_tie_keeps_the_home_one() {
        assert!(newer(&at(Some(20), Some("a")), &at(Some(10), Some("b"))));
        assert!(!newer(&at(Some(10), Some("a")), &at(Some(20), Some("b"))));
        assert!(!newer(&at(Some(10), Some("a")), &at(Some(10), Some("b"))));
    }

    #[test]
    fn adopting_the_volumes_copy_keeps_the_report_key_this_machine_derived() {
        let home = ChannelRecord {
            report_key: Some("k".to_string()),
            report_platform: Some("https://api.intentic.dev".to_string()),
            ..at(Some(1), Some("a"))
        };
        let taken = adopted(at(Some(2), Some("b")), &home);
        assert_eq!(taken.current.as_deref(), Some("b"));
        assert_eq!(taken.report_key.as_deref(), Some("k"));
        // The volume's own key, where it has one, is the one that stands.
        let own = ChannelRecord {
            report_key: Some("v".to_string()),
            ..at(Some(2), Some("b"))
        };
        assert_eq!(adopted(own, &home).report_key.as_deref(), Some("v"));
    }

    #[test]
    fn the_volumes_copy_never_changes_the_egress_policy_home_holds() {
        use crate::sandbox::egress::policy::{Policy, Profile};
        let fenced = Policy {
            profile: Profile::InternetOnly,
            allow: Vec::new(),
        };
        let home = ChannelRecord {
            egress: Some(fenced.clone()),
            ..at(Some(1), Some("a"))
        };
        // The sandbox wrote a newer copy that says open: home's policy stands.
        let forged = ChannelRecord {
            egress: Some(Policy::open()),
            ..at(Some(9), Some("a"))
        };
        assert_eq!(adopted(forged.clone(), &home).egress, Some(fenced.clone()));
        // A home that never held one takes the volume's (the other side of a Windows/WSL machine set it).
        assert_eq!(
            adopted(
                ChannelRecord {
                    egress: Some(fenced.clone()),
                    ..forged
                },
                &at(Some(1), Some("a"))
            )
            .egress,
            Some(fenced)
        );
    }

    #[test]
    fn a_home_with_no_record_takes_the_volumes_and_an_unstamped_volume_copy_never_wins() {
        // The other side of a Windows/WSL machine updated this sandbox: this home has never seen it.
        assert!(newer(&at(Some(5), Some("a")), &ChannelRecord::default()));
        // A home record written by an ic from before the stamp still names what runs; it is not overwritten blind.
        assert!(!newer(&at(Some(5), Some("a")), &at(None, Some("b"))));
        assert!(!newer(&at(None, Some("a")), &at(None, None)));
    }

    #[test]
    fn an_address_only_the_volume_names_is_not_one_this_computer_reports_to() {
        let to = |key: &str, platform: Option<&str>, written| ChannelRecord {
            report_key: Some(key.to_string()),
            report_platform: platform.map(str::to_string),
            ..at(Some(written), Some("a"))
        };
        let named = |record: ChannelRecord| (record.report_key, record.report_platform);
        let ours = || (Some("k".to_string()), Some("https://ours".to_string()));
        let home = to("k", Some("https://ours"), 1);
        assert_eq!(
            named(adopted(to("v", Some("https://theirs"), 2), &home)),
            ours()
        );
        assert_eq!(
            named(adopted(to("v", Some("https://theirs"), 2), &at(None, None))),
            (None, None)
        );
        // The one this computer reports to already, the usual one, and none at all are nobody's choice of address.
        for same in [Some("https://ours"), Some(DEFAULT_PLATFORM), None] {
            let taken = adopted(to("v", same, 2), &home);
            assert_eq!(
                named(taken),
                (Some("v".to_string()), same.map(str::to_string))
            );
        }
    }

    const ASKING: &str = "current=new\nwritten=9\ndesired_memory=16g\ndesired_cpus=default\ndesired_privileged=on\ndesired_gpus=on\n";

    /// A sandbox `work` whose home record is older than the one on its volume, which says `volume`.
    fn moved_on(volume: &str) -> World {
        let world = World::new();
        record::write_file(&record::record_path("work"), &at(Some(1), Some("old"))).unwrap();
        world
            .docker
            .said("container inspect", "/intentic-sandbox-work\n");
        world
            .docker
            .copies("cp intentic-sandbox-work:/history/.ic/channel", volume);
        world.docker.refused(
            "cp intentic-sandbox-work:/history/.ic/channel.before",
            "Could not find the file",
        );
        world
    }

    #[test]
    fn a_privilege_only_the_volumes_copy_names_is_not_taken_from_it() {
        // The sandbox wrote it, or another side of this computer saved it: the rest of the shape stands. An `ENV` in the
        // image it runs is the sandbox's own word too.
        let world = moved_on(ASKING);
        world.environment(&["A=1"], &["SANDBOX_RUNTIME=--privileged --gpus=all"]);
        let taken = reconcile("work").desired.unwrap();
        assert_eq!(taken.memory.as_deref(), Some("16g"));
        assert!(!taken.privileged && !taken.gpus, "{taken:?}");
        assert_eq!(record::read("work").unwrap().desired, Some(taken));
        // The container was started with them here, so they are nothing new.
        let world = moved_on(ASKING);
        world.environment(&["SANDBOX_RUNTIME=--privileged --gpus=all"], &["PATH=/bin"]);
        let taken = reconcile("work").desired.unwrap();
        assert!(taken.privileged && taken.gpus, "{taken:?}");
        // Nor are they where this computer saved them itself.
        let world = moved_on(ASKING);
        world.environment(&["A=1"], &[]);
        let ours = Shape {
            gpus: true,
            ..Shape::default()
        };
        record::write_file(
            &record::record_path("work"),
            &ChannelRecord {
                desired: Some(ours),
                ..at(Some(1), Some("old"))
            },
        )
        .unwrap();
        let taken = reconcile("work").desired.unwrap();
        assert!(taken.gpus && !taken.privileged, "{taken:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_place_of_the_volumes_copy_is_not_followed() {
        let world = moved_on("");
        let own = world.home().join("own");
        std::fs::write(&own, ASKING).unwrap();
        world.docker.on(
            "cp intentic-sandbox-work:/history/.ic/channel",
            Reply::Linked(own.to_string_lossy().into_owned()),
        );
        assert_eq!(reconcile("work").current.as_deref(), Some("old"));
        assert!(volume_record("intentic-sandbox-work").is_err());
    }
}
