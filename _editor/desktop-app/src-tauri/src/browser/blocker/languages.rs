//! WHICH LANGUAGES A PERSON READS (lists.rs): the ones they told the system, and the ones spoken where they live. The language
//! of the system's own windows says too little: many a Pole's Windows is in English, and the pages they read are not.

use std::collections::BTreeSet;

/// What is spoken where, by the country's two letters: enough of each to choose lists by, not a register.
const SPOKEN: &[(&str, &[&str])] = &[
    ("AT", &["de"]),
    ("BA", &["bs"]),
    ("BE", &["nl", "fr"]),
    ("BG", &["bg"]),
    ("BR", &["pt"]),
    ("BY", &["be"]),
    ("CH", &["de", "fr", "it"]),
    ("CN", &["zh"]),
    ("CY", &["el"]),
    ("CZ", &["cs"]),
    ("DE", &["de"]),
    ("DK", &["da"]),
    ("EE", &["et"]),
    ("EG", &["ar"]),
    ("ES", &["es"]),
    ("FI", &["fi", "sv"]),
    ("FR", &["fr"]),
    ("GR", &["el"]),
    ("HK", &["zh"]),
    ("HR", &["hr"]),
    ("HU", &["hu"]),
    ("ID", &["id"]),
    ("IL", &["he"]),
    ("IN", &["hi"]),
    ("IS", &["is"]),
    ("IT", &["it"]),
    ("JP", &["ja"]),
    ("KR", &["ko"]),
    ("KZ", &["kk"]),
    ("LI", &["de"]),
    ("LT", &["lt"]),
    ("LU", &["lb", "fr"]),
    ("LV", &["lv"]),
    ("MD", &["ro"]),
    ("ME", &["sr"]),
    ("MK", &["mk"]),
    ("MX", &["es"]),
    ("MY", &["ms"]),
    ("NL", &["nl"]),
    ("NO", &["no"]),
    ("PL", &["pl"]),
    ("PT", &["pt"]),
    ("RO", &["ro"]),
    ("RS", &["sr"]),
    ("RU", &["ru"]),
    ("SA", &["ar"]),
    ("SE", &["sv"]),
    ("SI", &["sl"]),
    ("SK", &["sk"]),
    ("TH", &["th"]),
    ("TR", &["tr"]),
    ("TW", &["zh"]),
    ("UA", &["uk"]),
    ("VN", &["vi"]),
];

fn spoken_in(country: &str) -> impl Iterator<Item = String> + '_ {
    SPOKEN
        .iter()
        .filter(move |(code, _)| code.eq_ignore_ascii_case(country))
        .flat_map(|(_, languages)| languages.iter().map(ToString::to_string))
}

/// The languages of the person, as `pl` or `en-US`, each once and in one order, so the same ones make the same lists.
pub fn languages() -> Vec<String> {
    let (told, country) = said();
    with_spoken(told, &country)
}

/// Pure.
fn with_spoken(told: Vec<String>, country: &str) -> Vec<String> {
    let languages: BTreeSet<String> = told
        .into_iter()
        .filter(|one| !one.is_empty())
        .chain(spoken_in(country))
        .collect();
    languages.into_iter().collect()
}

/// What Windows was told: Settings, Time & language, both its list of languages and its country.
#[cfg(windows)]
fn said() -> (Vec<String>, String) {
    use windows::System::UserProfile::GlobalizationPreferences;
    let told = GlobalizationPreferences::Languages()
        .map(|languages| languages.into_iter().map(|one| one.to_string()).collect())
        .unwrap_or_default();
    let country = GlobalizationPreferences::HomeGeographicRegion()
        .map(|country| country.to_string())
        .unwrap_or_default();
    (told, country)
}

/// What the environment says: the languages in the order they are wanted, and the country its money and its paper are of,
/// which stays the person's own where they read the system in another language.
#[cfg(not(windows))]
fn said() -> (Vec<String>, String) {
    let of = |name| std::env::var(name).unwrap_or_default();
    let told = ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"]
        .into_iter()
        .flat_map(|name| of(name).split(':').map(str::to_string).collect::<Vec<_>>())
        .collect();
    let country = ["LC_ALL", "LC_MONETARY", "LC_PAPER", "LC_TIME", "LANG"]
        .into_iter()
        .map(of)
        .find(|said| !said.is_empty())
        .map(|said| country_of(&said).to_string())
        .unwrap_or_default();
    (told, country)
}

/// `PL` of `pl_PL.UTF-8`. Pure.
#[cfg_attr(windows, allow(dead_code))]
fn country_of(locale: &str) -> &str {
    let after = locale.split_once('_').map_or("", |(_, after)| after);
    after.split(['.', '@']).next().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_system_in_english_is_still_a_poles() {
        let told = vec!["en-US".to_string()];
        assert_eq!(with_spoken(told.clone(), "PL"), ["en-US", "pl"]);
        assert_eq!(with_spoken(told.clone(), "US"), ["en-US"]);
        assert_eq!(with_spoken(told, ""), ["en-US"]);
    }

    #[test]
    fn the_country_is_the_one_of_the_locale() {
        assert_eq!(country_of("pl_PL.UTF-8"), "PL");
        assert_eq!(country_of("de_DE@euro"), "DE");
        assert_eq!(country_of("C.UTF-8"), "");
    }

    #[test]
    fn every_language_of_a_country_is_written_as_the_lists_have_it() {
        assert!(SPOKEN
            .iter()
            .flat_map(|(_, languages)| languages.iter())
            .all(|one| one.len() == 2 && one.chars().all(|char| char.is_ascii_lowercase())));
    }
}
