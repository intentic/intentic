use std::time::Duration;

use serde_json::json;

use super::base;
use crate::util::{bail, Fail, Result};

/* `ic os clock`: THE TIME ZONE (2026-12-22). The clock itself is set from the network and nobody sets it by hand; the zone
it is shown in is the owner's to say, since every machine starts out in UTC. The base (base.rs) keeps both, and ic reads
the zones there are out of the image's database. A running program that watches /etc/localtime follows at once. Either
edition: a server's logs read it too. */

/// Setting the zone rewrites one link.
const SET_LIMIT: Duration = Duration::from_secs(20);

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

/// A zone's city, as a person writes it: `Buenos Aires` of `America/Argentina/Buenos_Aires`. Pure.
fn city(zone: &str) -> String {
    zone.rsplit('/').next().unwrap_or(zone).replace('_', " ")
}

fn read_zones() -> Result<Vec<String>> {
    let file = super::Paths::here().at("/usr/share/zoneinfo/tzdata.zi");
    let database = std::fs::read_to_string(&file)
        .map_err(|err| Fail(format!("{} cannot be read: {err}", file.display())))?;
    let mut zones = base::zone_names(&database);
    zones.retain(|zone| valid_zone(zone));
    Ok(zones)
}

/// `ic os clock status [--json]`.
pub fn status(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    let status = base::clock();
    if json {
        super::emit_json(&status);
        return Ok(());
    }
    crate::ui::done(&format!(
        "The time zone is {}.",
        status["timezone"].as_str().unwrap_or(base::DEFAULT_ZONE)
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
    let zones = read_zones()?;
    if json {
        super::emit_json(&json!({ "zones": zones }));
        return Ok(());
    }
    crate::ui::report("Time zones", None);
    let fields: Vec<(String, String)> = zones
        .into_iter()
        .map(|zone| {
            let city = city(&zone);
            (zone, city)
        })
        .collect();
    crate::ui::fields(&fields);
    Ok(())
}

/// `ic os clock set-timezone <zone>`: one of the zones this machine knows, from now on.
pub fn set_timezone(zone: &str) -> Result<()> {
    if !valid_zone(zone) || !read_zones()?.iter().any(|known| known == zone) {
        bail!(
            "{}",
            crate::ui::explain(
                &format!("There is no time zone called {zone:?}."),
                None,
                Some("ic os clock zones"),
            )
        );
    }
    base::tell(&json!({ "TimeZone": { "name": zone } }), SET_LIMIT)?;
    crate::ui::done(&format!("The time is shown in {zone} now."));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_zone_is_said_by_its_city() {
        assert_eq!(city("America/Argentina/Buenos_Aires"), "Buenos Aires");
        assert_eq!(city("UTC"), "UTC");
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
