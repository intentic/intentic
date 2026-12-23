//! THE FILTER LISTS (blocker.rs): the ones uBlock Origin starts with, one more for the language of the system, and one that
//! hides cookie notices where the person asked for it. They are their makers' work under their makers' terms, so none is in
//! the app: each is fetched from where it is published, kept beside the profile, and asked for again as often as it says it
//! changes. The request says nothing of this computer or its owner.
//!
//! Reading them takes a second or more, so what the engine made of them is kept too (`engine.dat`), under a name made of
//! everything it was made from, and a browser opened the next day blocks from its first page.

use adblock::lists::{FilterSet, ParseOptions, RuleTypes};
use adblock::resources::Resource;
use adblock::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum For {
    Everyone,
    /// Those who asked for cookie notices to be hidden.
    Notices,
    /// Those whose system speaks one of these.
    Speakers(&'static [&'static str]),
}

struct List {
    name: &'static str,
    url: &'static str,
    who: For,
}

const fn of(name: &'static str, url: &'static str, who: For) -> List {
    List { name, url, who }
}

macro_rules! ublock {
    ($name:literal) => {
        concat!("https://ublockorigin.github.io/uAssets/", $name)
    };
}
macro_rules! regional {
    ($name:literal) => {
        concat!("https://easylist-downloads.adblockplus.org/", $name)
    };
}

/// uBlock Origin's list of dangerous sites is not among them: a page is never stopped here, and each engine warns of those.
const LISTS: &[List] = &[
    of(
        "ublock-filters",
        ublock!("filters/filters.min.txt"),
        For::Everyone,
    ),
    of(
        "ublock-quick-fixes",
        ublock!("filters/quick-fixes.min.txt"),
        For::Everyone,
    ),
    of(
        "ublock-privacy",
        ublock!("filters/privacy.min.txt"),
        For::Everyone,
    ),
    of(
        "ublock-unbreak",
        ublock!("filters/unbreak.min.txt"),
        For::Everyone,
    ),
    of(
        "easylist",
        ublock!("thirdparties/easylist.txt"),
        For::Everyone,
    ),
    of(
        "easyprivacy",
        ublock!("thirdparties/easyprivacy.txt"),
        For::Everyone,
    ),
    of(
        "easylist-cookies",
        ublock!("thirdparties/easylist-cookies.txt"),
        For::Notices,
    ),
    of(
        "ublock-cookies",
        ublock!("filters/annoyances-cookies.txt"),
        For::Notices,
    ),
    of(
        "polish",
        regional!("easylistpolish.txt"),
        For::Speakers(&["pl"]),
    ),
    of(
        "german",
        regional!("easylistgermany.txt"),
        For::Speakers(&["de"]),
    ),
    of("french", regional!("liste_fr.txt"), For::Speakers(&["fr"])),
    of(
        "dutch",
        regional!("easylistdutch.txt"),
        For::Speakers(&["nl"]),
    ),
    of(
        "italian",
        regional!("easylistitaly.txt"),
        For::Speakers(&["it"]),
    ),
    of(
        "spanish",
        regional!("easylistspanish.txt"),
        For::Speakers(&["es"]),
    ),
    of(
        "portuguese",
        regional!("easylistportuguese.txt"),
        For::Speakers(&["pt"]),
    ),
    of(
        "chinese",
        regional!("easylistchina.txt"),
        For::Speakers(&["zh"]),
    ),
    of(
        "russian",
        regional!("ruadlist.txt"),
        For::Speakers(&["ru", "uk", "be"]),
    ),
    of(
        "czech",
        regional!("easylistczechslovak.txt"),
        For::Speakers(&["cs", "sk"]),
    ),
    of(
        "lithuanian",
        regional!("easylistlithuania.txt"),
        For::Speakers(&["lt"]),
    ),
    of(
        "latvian",
        regional!("latvianlist.txt"),
        For::Speakers(&["lv"]),
    ),
    of(
        "hungarian",
        regional!("hufilter.txt"),
        For::Speakers(&["hu"]),
    ),
    of(
        "hebrew",
        regional!("israellist.txt"),
        For::Speakers(&["he"]),
    ),
    of(
        "indonesian",
        regional!("abpindo.txt"),
        For::Speakers(&["id", "ms"]),
    ),
    of("vietnamese", regional!("abpvn.txt"), For::Speakers(&["vi"])),
    of(
        "korean",
        regional!("koreanlist.txt"),
        For::Speakers(&["ko"]),
    ),
    of(
        "nordic",
        regional!("dandelion_sprouts_nordic_filters.txt"),
        For::Speakers(&["nb", "nn", "no", "da", "sv", "is", "fi"]),
    ),
    of(
        "indian",
        regional!("indianlist.txt"),
        For::Speakers(&[
            "hi", "bn", "gu", "mr", "pa", "ta", "te", "kn", "ml", "as", "ne", "si",
        ]),
    ),
];

/// The most one of them may weigh: a site that answers with something else is not read to its end.
const LIMIT: usize = 16 << 20;
/// One that says nothing of when it changes, or something odd, is asked for again within these hours.
const HOURS: std::ops::RangeInclusive<u16> = 8..=96;
const HOURS_UNSAID: u16 = 24;

/// What the person's choices and system make of them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Wanted {
    pub notices: bool,
    /// The system's languages, as `pl` or `pl-PL`.
    pub languages: Vec<String>,
}

impl Wanted {
    fn lists(&self) -> impl Iterator<Item = &'static List> + '_ {
        LISTS.iter().filter(|list| match list.who {
            For::Everyone => true,
            For::Notices => self.notices,
            For::Speakers(of) => self.languages.iter().any(|language| {
                let language = language.split(['-', '_']).next().unwrap_or_default();
                of.iter().any(|one| one.eq_ignore_ascii_case(language))
            }),
        })
    }
}

/* WHAT IS KEPT. */

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Kept {
    /// When it was last asked for, in seconds since 1970.
    asked: u64,
    hours: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    etag: Option<String>,
}

/// The folder they are kept in, and what is known of each.
pub struct Shelf {
    folder: PathBuf,
    kept: BTreeMap<String, Kept>,
}

fn now() -> u64 {
    super::super::now() / 1000
}

impl Shelf {
    pub fn open(folder: PathBuf) -> Self {
        let kept = std::fs::read(folder.join("lists.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Shelf { folder, kept }
    }

    fn file(&self, list: &List) -> PathBuf {
        self.folder.join(format!("{}.txt", list.name))
    }

    /// The ones to ask for now: not here, or here for longer than they say they hold. Pure but for the files being there.
    fn stale(&self, wanted: &Wanted) -> Vec<&'static List> {
        wanted
            .lists()
            .filter(|list| {
                let age = self
                    .kept
                    .get(list.name)
                    .map(|kept| (now().saturating_sub(kept.asked), kept.hours));
                age.is_none_or(|(age, hours)| age >= u64::from(hours) * 3600)
                    || !self.file(list).exists()
            })
            .collect()
    }

    /// Asks for what is due, and says whether any of it is new. One that does not answer leaves what was kept of it.
    pub async fn refresh(&mut self, wanted: &Wanted) -> bool {
        let due = self.stale(wanted);
        if due.is_empty() || std::fs::create_dir_all(&self.folder).is_err() {
            return false;
        }
        let mut asking = tokio::task::JoinSet::new();
        for list in due {
            let etag = self
                .kept
                .get(list.name)
                .and_then(|kept| kept.etag.clone())
                .filter(|_| self.file(list).exists());
            asking.spawn(async move { (list, ask(list.url, etag).await) });
        }
        let mut is_new = false;
        while let Some(answered) = asking.join_next().await {
            let Ok((list, answer)) = answered else {
                continue;
            };
            match answer {
                Some(Answer::Same) => {
                    if let Some(kept) = self.kept.get_mut(list.name) {
                        kept.asked = now();
                    }
                }
                Some(Answer::New { text, etag })
                    if super::super::history::save(&self.file(list), text.as_bytes()).is_ok() =>
                {
                    let kept = Kept {
                        asked: now(),
                        hours: hours(&text),
                        etag,
                    };
                    self.kept.insert(list.name.to_string(), kept);
                    is_new = true;
                }
                // Not written is not had: asked for again next time.
                Some(Answer::New { .. }) | None => {}
            }
        }
        if let Ok(bytes) = serde_json::to_vec(&self.kept) {
            let _ = super::super::history::save(&self.folder.join("lists.json"), &bytes);
        }
        is_new
    }

    /// The texts of those that are here, in their order.
    fn texts(&self, wanted: &Wanted) -> Vec<String> {
        wanted
            .lists()
            .filter_map(|list| std::fs::read_to_string(self.file(list)).ok())
            .collect()
    }

    /// What blocks by all that is here; none before the first of them has come. Slow where it was not made before.
    pub fn build(&self, wanted: &Wanted, resources: Vec<Resource>) -> Option<Built> {
        let texts = self.texts(wanted);
        if texts.is_empty() {
            return None;
        }
        let key = key(&texts);
        let engine = kept_engine(&self.folder, &key).unwrap_or_else(|| {
            let engine = engine(&texts);
            keep_engine(&self.folder, &key, &engine);
            engine
        });
        let mut engine = engine;
        engine.use_resources(resources);
        Some(Built { engine, key, texts })
    }
}

pub struct Built {
    pub engine: Engine,
    /// A name for exactly these lists, read by this version.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub key: String,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    texts: Vec<String>,
}

impl Built {
    /// The same rules of what may be asked for, as WebKit takes them: it judges requests itself.
    #[cfg(target_os = "linux")]
    pub fn webkit(&self) -> Option<String> {
        let mut set = FilterSet::new(true);
        let options = ParseOptions {
            rule_types: RuleTypes::NetworkOnly,
            ..ParseOptions::default()
        };
        for text in &self.texts {
            set.add_filter_list(conditions(text, holds), options);
        }
        let (mut rules, _) = set.into_content_blocking().ok()?;
        // What takes a block back stands at the end, and is what keeps sites working: it is the blocks that are cut.
        let over = rules.len().saturating_sub(WEBKIT_RULES);
        rules.drain(..over);
        serde_json::to_string(&rules).ok()
    }
}

/// The most rules WebKit reads.
#[cfg(target_os = "linux")]
const WEBKIT_RULES: usize = 150_000;

fn engine(texts: &[String]) -> Engine {
    let mut set = FilterSet::new(false);
    let options = ParseOptions {
        rule_types: RuleTypes::All,
        ..ParseOptions::default()
    };
    for text in texts {
        set.add_filter_list(conditions(text, holds), options);
    }
    Engine::new_with_filter_set(set)
}

/// The engine's version is in it: what one version wrote another may not read.
fn key(texts: &[String]) -> String {
    let mut hash = Sha256::new();
    hash.update(b"adblock 0.14.0, 1\n");
    for text in texts {
        hash.update(text.len().to_le_bytes());
        hash.update(text.as_bytes());
    }
    hash.finalize()
        .iter()
        .take(12)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn kept_engine(folder: &Path, key: &str) -> Option<Engine> {
    let bytes = std::fs::read(folder.join("engine.dat")).ok()?;
    let bytes = bytes.strip_prefix(key.as_bytes())?;
    let mut engine = Engine::default();
    engine.deserialize(bytes).ok()?;
    Some(engine)
}

fn keep_engine(folder: &Path, key: &str, engine: &Engine) {
    let mut bytes = key.as_bytes().to_vec();
    bytes.extend(engine.serialize());
    let _ = super::super::history::save(&folder.join("engine.dat"), &bytes);
}

/* A LIST'S TEXT. */

/// How long it says it holds, in hours. Pure.
fn hours(text: &str) -> u16 {
    use adblock::lists::{read_list_metadata, ExpiresInterval};
    let said = match read_list_metadata(text).expires {
        Some(ExpiresInterval::Hours(hours)) => hours,
        Some(ExpiresInterval::Days(days)) => u16::from(days) * 24,
        None => HOURS_UNSAID,
    };
    said.clamp(*HOURS.start(), *HOURS.end())
}

/// What a list may ask about the blocker that reads it (`!#if env_chromium`).
fn holds(word: &str) -> bool {
    match word {
        "true" | "ext_ublock" => true,
        "env_chromium" => cfg!(windows),
        "env_safari" => cfg!(not(windows)),
        _ => false,
    }
}

/// `text` without the parts for other blockers: each line between `!#if` and `!#endif` is kept or not by what `holds`. Pure.
fn conditions(text: &str, holds: fn(&str) -> bool) -> String {
    let mut kept = String::with_capacity(text.len());
    // For each `!#if` around a line: whether its part holds.
    let mut open: Vec<bool> = Vec::new();
    for line in text.lines() {
        if let Some(asked) = line.strip_prefix("!#if") {
            open.push(is_so(asked, holds));
        } else if line.starts_with("!#else") {
            if let Some(last) = open.last_mut() {
                *last = !*last;
            }
        } else if line.starts_with("!#endif") {
            open.pop();
        } else if open.iter().all(|part| *part) {
            kept.push_str(line);
            kept.push('\n');
        }
    }
    kept
}

/// `a && !b || c`, as lists write it: no brackets, `&&` before `||`. Pure.
fn is_so(asked: &str, holds: fn(&str) -> bool) -> bool {
    asked.split("||").any(|any| {
        any.split("&&").all(|word| {
            let word = word.trim();
            match word.strip_prefix('!') {
                Some(word) => !holds(word.trim()),
                None => holds(word),
            }
        })
    })
}

/* WHERE THEY COME FROM. */

enum Answer {
    Same,
    New { text: String, etag: Option<String> },
}

async fn ask(url: &str, etag: Option<String>) -> Option<Answer> {
    use reqwest::header::{ETAG, IF_NONE_MATCH};
    crate::tls::install_provider();
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(120))
        .https_only(true)
        .build()
        .ok()?;
    let mut request = client.get(url);
    if let Some(etag) = etag {
        request = request.header(IF_NONE_MATCH, etag);
    }
    let mut answer = request.send().await.ok()?;
    if answer.status() == reqwest::StatusCode::NOT_MODIFIED {
        return Some(Answer::Same);
    }
    answer = answer.error_for_status().ok()?;
    let etag = answer
        .headers()
        .get(ETAG)
        .and_then(|etag| etag.to_str().ok())
        .map(str::to_string);
    let mut bytes = Vec::new();
    while let Some(part) = answer.chunk().await.ok()? {
        bytes.extend_from_slice(&part);
        if bytes.len() > LIMIT {
            return None;
        }
    }
    let text = String::from_utf8(bytes).ok()?;
    is_list(&text).then_some(Answer::New { text, etag })
}

/// Whether it is a list at all: a network that asks for a sign-in answers everything with its own page. Pure.
fn is_list(text: &str) -> bool {
    let start = text.trim_start_matches('\u{feff}').trim_start();
    (start.starts_with('!') || start.starts_with("[Adblock")) && text.lines().count() > 20
}

/// The languages the system speaks to its person.
pub fn languages() -> Vec<String> {
    let mut languages = BTreeSet::new();
    #[cfg(windows)]
    {
        use windows::Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME};
        let (mut count, mut length) = (0u32, 0u32);
        // SAFETY: asked first for how much it has to say, then given that much room.
        unsafe {
            let _ = GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, None, &mut length);
            let mut names = vec![0u16; length as usize];
            let room = windows::core::PWSTR(names.as_mut_ptr());
            if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, Some(room), &mut length)
                .is_ok()
            {
                languages.extend(
                    names
                        .split(|unit| *unit == 0)
                        .filter(|name| !name.is_empty())
                        .map(String::from_utf16_lossy),
                );
            }
        }
    }
    #[cfg(not(windows))]
    for name in ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"] {
        let said = std::env::var(name).unwrap_or_default();
        languages.extend(
            said.split(':')
                .filter(|one| !one.is_empty())
                .map(str::to_string),
        );
    }
    languages.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(notices: bool, languages: &[&str]) -> Vec<&'static str> {
        let languages = languages.iter().map(ToString::to_string).collect();
        let wanted = Wanted { notices, languages };
        wanted.lists().map(|list| list.name).skip(6).collect()
    }

    #[test]
    fn a_list_is_for_everyone_or_for_who_asked_or_speaks_its_language() {
        assert_eq!(names(false, &["en-US"]), Vec::<&str>::new());
        assert_eq!(names(false, &["pl-PL", "en-US"]), ["polish"]);
        assert_eq!(names(false, &["de_AT.UTF-8"]), ["german"]);
        assert_eq!(names(true, &["C"]), ["easylist-cookies", "ublock-cookies"]);
    }

    #[test]
    fn parts_for_other_blockers_are_left_out() {
        let text = "a\n!#if env_firefox\nb\n!#if ext_ublock\nc\n!#endif\n!#else\nd\n!#endif\n!#if ext_ublock && !env_mobile\ne\n!#endif\n!#if adguard || ext_ublock\nf\n!#endif\ng";
        assert_eq!(
            conditions(text, |word| word == "ext_ublock"),
            "a\nd\ne\nf\ng\n"
        );
    }

    #[test]
    fn a_list_says_when_to_ask_again() {
        assert_eq!(hours("! Title: x\n! Expires: 1 day\n"), 24);
        assert_eq!(hours("! Title: x\n! Expires: 1 hours\n"), 8);
        assert_eq!(hours("! Title: x\n"), 24);
    }

    #[test]
    fn a_sign_in_page_is_no_list() {
        assert!(!is_list(&"<!doctype html>\n<p>Sign in</p>\n".repeat(20)));
        assert!(is_list(&format!(
            "! Title: x\n{}",
            "||ads.test^\n".repeat(30)
        )));
    }

    #[test]
    fn what_was_made_of_the_lists_is_read_again_and_only_for_them() {
        let folder = std::env::temp_dir().join(format!("intentic-lists-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let texts = vec!["||ads.test^\n".to_string()];
        keep_engine(&folder, &key(&texts), &engine(&texts));
        let blocks = |engine: &Engine| {
            let asked = adblock::request::Request::new(
                "https://ads.test/a.js",
                "https://site.test/",
                "script",
                "GET",
            );
            engine.check_network_request(&asked.unwrap()).should_block()
        };
        assert!(blocks(&kept_engine(&folder, &key(&texts)).unwrap()));
        assert!(kept_engine(&folder, &key(&["||other.test^\n".to_string()])).is_none());
        std::fs::remove_dir_all(folder).unwrap();
    }
}
