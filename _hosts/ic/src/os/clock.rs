use std::time::Duration;

use serde_json::{json, Value};

use super::{base, tool};
use crate::util::{bail, Result};

/* `ic os clock`: THE TIME ZONE (2026-12-22). The clock itself is set from the network and nobody sets it by hand; the zone
it is shown in is the owner's to say, since the installer gives every machine UTC. systemd's timedated keeps it, as the
/etc/localtime link every program reads, and the image's polkit rule lets the `intentic` user change the zone and
nothing else of the clock (rules.d/50-intentic.rules). A running program that watches that link follows at once: the bar's
clock and the app's own web pages do (WebKitGTK 2.54 does, measured 2026-12-22). Either edition: a server's logs and timers read it too.

The link is in /etc, so an OS rollback goes back to the zone of the image it goes back to, as the keyboard layout does. */

/// timedated answers from memory; a set rewrites one link.
const TIMEDATECTL_LIMIT: Duration = Duration::from_secs(20);

/// What a machine shows its time in until someone chooses.
const DEFAULT_ZONE: &str = "UTC";

/// What timedated says where there is no link: two letters round a slash, so a zone's name by its shape alone.
const NO_ZONE: &str = "n/a";

/// A tz database name as ic takes it, in the contract's own words (`IntenticOsTimeZoneSchema`): up to three parts of
/// letters, digits, `_`, `+` and `-`, the first beginning with a letter, so never a flag or a path. Pure.
pub fn valid_zone(zone: &str) -> bool {
    let parts: Vec<&str> = zone.split('/').collect();
    (1..=3).contains(&parts.len())
        && zone.starts_with(|c: char| c.is_ascii_alphabetic())
        && parts.iter().all(|part| {
            (1..=32).contains(&part.len())
                && part.starts_with(|c: char| c.is_ascii_alphanumeric())
                && part
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '+' | '-'))
        })
}

/// `timedatectl show --property=Timezone --property=NTPSynchronized`, read: `Timezone=Europe/Warsaw`,
/// `NTPSynchronized=yes`, in either order. Pure.
pub fn status_value(said: &str) -> Value {
    let property = |name: &str| {
        said.lines()
            .find_map(|line| line.trim().strip_prefix(name)?.strip_prefix('='))
    };
    let zone = property("Timezone").filter(|zone| *zone != NO_ZONE && valid_zone(zone));
    json!({
        "timezone": zone.unwrap_or(DEFAULT_ZONE),
        "synced": property("NTPSynchronized") == Some("yes"),
    })
}

/// The zones `timedatectl list-timezones` printed, one a line, in its order. Pure.
pub fn zones(said: &str) -> Vec<&str> {
    said.lines()
        .map(str::trim)
        .filter(|zone| valid_zone(zone))
        .collect()
}

/// A zone's city, as a person writes it: `Buenos Aires` of `America/Argentina/Buenos_Aires`. Pure.
fn city(zone: &str) -> String {
    zone.rsplit('/').next().unwrap_or(zone).replace('_', " ")
}

fn timedatectl(args: &[&str]) -> Result<String> {
    tool::capture("timedatectl", args, TIMEDATECTL_LIMIT)
}

fn read_zones() -> Result<String> {
    if base::here() {
        let file = super::Paths::here().at("/usr/share/zoneinfo/tzdata.zi");
        let database = std::fs::read_to_string(&file).map_err(|err| {
            crate::util::Fail(format!("{} cannot be read: {err}", file.display()))
        })?;
        return Ok(base::zone_names(&database).join("\n"));
    }
    timedatectl(&["list-timezones", "--no-pager"])
}

/// `ic os clock status [--json]`.
pub fn status(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    let status = if base::here() {
        base::clock()
    } else {
        status_value(&timedatectl(&[
            "show",
            "--property=Timezone",
            "--property=NTPSynchronized",
        ])?)
    };
    if json {
        super::emit_json(&status);
        return Ok(());
    }
    crate::ui::done(&format!(
        "The time zone is {}.",
        status["timezone"].as_str().unwrap_or(DEFAULT_ZONE)
    ));
    if status["synced"] != true {
        crate::ui::quiet("The clock is not set from the network right now.");
    }
    Ok(())
}

/// `ic os clock zones [--json]`.
pub fn list(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    let said = read_zones()?;
    let zones = zones(&said);
    if json {
        super::emit_json(&json!({ "zones": zones }));
        return Ok(());
    }
    crate::ui::report("Time zones", None);
    let fields: Vec<(String, String)> = zones
        .into_iter()
        .map(|zone| (zone.to_string(), city(zone)))
        .collect();
    crate::ui::fields(&fields);
    Ok(())
}

/// `ic os clock set-timezone <zone>`: one of the zones this machine knows, from now on.
pub fn set_timezone(zone: &str) -> Result<()> {
    if !valid_zone(zone) || !zones(&read_zones()?).contains(&zone) {
        bail!(
            "{}",
            crate::ui::explain(
                &format!("There is no time zone called {zone:?}."),
                None,
                Some("ic os clock zones"),
            )
        );
    }
    if base::here() {
        base::tell(&json!({ "TimeZone": { "name": zone } }), TIMEDATECTL_LIMIT)?;
    } else {
        timedatectl(&["--no-ask-password", "set-timezone", zone])?;
    }
    crate::ui::done(&format!("The time is shown in {zone} now."));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn golden() -> Value {
        serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .expect("the golden file is JSON")
    }

    #[test]
    fn a_zone_is_said_by_its_city() {
        assert_eq!(city("America/Argentina/Buenos_Aires"), "Buenos Aires");
        assert_eq!(city("UTC"), "UTC");
    }

    #[test]
    fn every_clock_status_the_contract_shows_is_what_the_mapping_makes() {
        let golden = golden();
        let statuses = golden["clockStatus"].as_array().expect("examples");
        assert_eq!(
            status_value("Timezone=Europe/Warsaw\nNTPSynchronized=yes\n"),
            statuses[0]
        );
        // The installer's machine, and one whose zone timedated cannot name.
        assert_eq!(
            status_value("NTPSynchronized=no\nTimezone=UTC"),
            statuses[1]
        );
        assert_eq!(
            status_value("Timezone=n/a\nNTPSynchronized=no"),
            statuses[1]
        );
        assert_eq!(status_value(""), statuses[1]);
    }

    #[test]
    fn the_zones_are_timedateds_own_in_its_order() {
        let said = "Africa/Abidjan\nAmerica/Argentina/Buenos_Aires\nEurope/Warsaw\nUTC\n\n";
        assert_eq!(json!({ "zones": zones(said) }), golden()["timeZones"][0]);
    }

    #[test]
    fn a_zone_is_a_name_never_a_flag_or_a_path() {
        for zone in [
            "UTC",
            "Europe/Warsaw",
            "America/Argentina/Buenos_Aires",
            "Etc/GMT+5",
            "America/Port-au-Prince",
        ] {
            assert!(valid_zone(zone), "{zone}");
        }
        for zone in [
            "",
            "--help",
            "../../etc/passwd",
            "Europe/../UTC",
            "/etc/localtime",
            "Europe/",
            "Europe Warsaw",
            "n/a/b/c",
        ] {
            assert!(!valid_zone(zone), "{zone}");
        }
    }
}
