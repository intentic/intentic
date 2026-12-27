//! WHICH LANGUAGES A PERSON READS (lists.rs): the ones they told the system, the ones spoken where they live, and the ones of
//! the countries whose sites they go to. The language of the system's own windows says too little: many a Pole's Windows is
//! in English, and the pages they read are not. Intentic OS says nothing at all: its own is `C`, and it asks nobody.

use std::collections::{BTreeMap, BTreeSet};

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

/// From how many countries' sites it is taken: a list is some megabytes to read, and one page is soon looked at anywhere.
const COUNTRIES: usize = 3;
/// The end of a name that is a country's by right and anyone's in use.
const ANYONES: &[&str] = &["ME"];

/// The country the page at `url` is from, by the end of its name; none where that says nothing. Pure.
pub fn country_at(url: &str) -> Option<&'static str> {
    let url = tauri::Url::parse(url).ok()?;
    let (_, end) = url.host_str()?.rsplit_once('.')?;
    SPOKEN
        .iter()
        .map(|(code, _)| *code)
        .find(|code| code.eq_ignore_ascii_case(end) && !ANYONES.contains(code))
}

/// The countries most of `visits` were to, addresses and how often each was gone to. Pure.
pub fn countries<'a>(visits: impl Iterator<Item = (&'a str, u32)>) -> Vec<&'static str> {
    let mut each: BTreeMap<&'static str, u32> = BTreeMap::new();
    for (url, times) in visits {
        if let Some(country) = country_at(url) {
            *each.entry(country).or_default() += times;
        }
    }
    let mut most: Vec<(&str, u32)> = each.into_iter().collect();
    most.sort_by_key(|(_, times)| std::cmp::Reverse(*times));
    most.into_iter()
        .take(COUNTRIES)
        .map(|(country, _)| country)
        .collect()
}

/// The languages of the person, whose pages are from `countries`, as `pl` or `en-US`: each once and in one order, so the same
/// ones make the same lists.
pub fn languages(countries: &[&str]) -> Vec<String> {
    let (told, country) = said();
    let from: Vec<&str> = std::iter::once(country.as_str())
        .chain(countries.iter().copied())
        .collect();
    with_spoken(told, &from)
}

/// Pure.
fn with_spoken(told: Vec<String>, countries: &[&str]) -> Vec<String> {
    let languages: BTreeSet<String> = told
        .into_iter()
        .filter(|one| !one.is_empty())
        .chain(countries.iter().flat_map(|country| spoken_in(country)))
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
        assert_eq!(with_spoken(told.clone(), &["PL"]), ["en-US", "pl"]);
        assert_eq!(with_spoken(told.clone(), &["US"]), ["en-US"]);
        assert_eq!(with_spoken(told, &["", "DE"]), ["de", "en-US"]);
    }

    #[test]
    fn a_system_that_says_nothing_learns_from_where_its_person_goes() {
        let visits = [
            ("https://www.onet.pl/", 1),
            ("https://github.io/", 90),
            ("https://t.me/a", 50),
            ("https://wp.pl/a", 4),
            ("https://a.cz/", 1),
            ("https://a.de/", 3),
            ("https://a.fr/", 2),
            ("https://10.0.0.1/", 9),
            ("about:blank", 9),
        ];
        assert_eq!(countries(visits.into_iter()), ["PL", "DE", "FR"]);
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
