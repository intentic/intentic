//! THE FILTER LISTS (blocker.rs): the ones uBlock Origin starts with, one more for each language the person reads, or that is
//! spoken where they live or where the sites they go to are from (languages.rs), and two of notices about cookies. They are
//! their makers' work under their makers' terms, so none is in the app: each is fetched from where it is published, kept
//! beside the profile, and asked for again as often as it says it changes. The request says nothing of this computer or its
//! owner.
//!
//! The lists of notices are read apart from the others, and only for what they hide: they would also keep the scripts of the
//! notices out, and a site whose notice never came was never told no (blocker/consent.rs).
//!
//! Reading them takes a second or more, so what the engine made of them is kept too (`engine.dat`, `notices.dat`), under a
//! name made of everything it was made from, and a browser opened the next day blocks from its first page.

use adblock::lists::{FilterSet, ParseOptions, RuleTypes};
use adblock::resources::Resource;
use adblock::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum For {
    Everyone,
    /// Those whose browser tells sites no where they ask about cookies: what is hidden of the notices.
    Notices,
    /// Those who read one of these, or live where it is spoken.
    Speakers(&'static [&'static str]),
}

pub struct List {
    pub name: &'static str,
    url: &'static str,
    who: For,
}

pub const fn of(name: &'static str, url: &'static str, who: For) -> List {
    List { name, url, who }
}

macro_rules! ublock {
    ($name:literal) => {
        concat!("https://ublockorigin.github.io/uAssets/", $name)
    };
}
macro_rules! adguard {
    ($name:literal) => {
        concat!(
            "https://filters.adtidy.org/extension/ublock/filters/",
            $name
        )
    };
}
macro_rules! regional {
    ($name:literal) => {
        concat!("https://easylist-downloads.adblockplus.org/", $name)
    };
}

/// uBlock Origin's list of dangerous sites is not among them: a page is never stopped here, but where it is gone to
/// (engine/dangers.rs, by lists of its own; WebView2 warns of those itself).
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
    // Those of each language, the ones uBlock Origin and Brave choose for it.
    of("polish-official", "https://raw.githubusercontent.com/MajkiIT/polish-ads-filter/master/polish-adblock-filters/adblock.txt", For::Speakers(&["pl", "szl"])),
    of("german", regional!("easylistgermany.txt"), For::Speakers(&["de", "lb", "rm"])),
    of("french", adguard!("16.txt"), For::Speakers(&["fr", "br", "oc"])),
    of("dutch", adguard!("8.txt"), For::Speakers(&["nl", "af", "fy"])),
    of("italian", regional!("easylistitaly.txt"), For::Speakers(&["it"])),
    of("spanish", regional!("easylistspanish.txt"), For::Speakers(&["es", "ca", "eu", "gl"])),
    of("portuguese", regional!("easylistportuguese.txt"), For::Speakers(&["pt"])),
    of("chinese", regional!("easylistchina.txt"), For::Speakers(&["zh"])),
    of("japanese", adguard!("7.txt"), For::Speakers(&["ja"])),
    of("korean", "https://cdn.jsdelivr.net/npm/@filteringdev/filterslists-ko@latest/dist/filterslist-uBlockOrigin-classic.txt", For::Speakers(&["ko"])),
    of("russian", regional!("ruadlist.txt"), For::Speakers(&["ru", "be", "kk", "uz"])),
    of("ukrainian", adguard!("23.txt"), For::Speakers(&["uk"])),
    of("czech", regional!("easylistczechslovak.txt"), For::Speakers(&["cs", "sk"])),
    of("lithuanian", regional!("easylistlithuania.txt"), For::Speakers(&["lt"])),
    of("latvian", regional!("latvianlist.txt"), For::Speakers(&["lv"])),
    of("estonian", "https://ubo-et.lepik.io/list.txt", For::Speakers(&["et"])),
    of("hungarian", regional!("hufilter.txt"), For::Speakers(&["hu"])),
    of("romanian", "https://raw.githubusercontent.com/tcptomato/ROad-Block/master/road-block-filters-light.txt", For::Speakers(&["ro", "mo"])),
    of("bulgarian", "https://stanev.org/abp/adblock_bg.txt", For::Speakers(&["bg", "mk"])),
    of("greek", "https://www.void.gr/kargig/void-gr-filters.txt", For::Speakers(&["el"])),
    of("serbo-croatian", "https://raw.githubusercontent.com/DandelionSprout/adfilt/master/SerboCroatianList.txt", For::Speakers(&["hr", "sr", "bs"])),
    of("slovenian", "https://raw.githubusercontent.com/betterwebleon/slovenian-list/master/filters.txt", For::Speakers(&["sl"])),
    of("turkish", adguard!("13.txt"), For::Speakers(&["tr"])),
    of("hebrew", regional!("israellist.txt"), For::Speakers(&["he"])),
    of("arabic", regional!("Liste_AR.txt"), For::Speakers(&["ar"])),
    of("indonesian", regional!("abpindo.txt"), For::Speakers(&["id", "ms"])),
    of("vietnamese", regional!("abpvn.txt"), For::Speakers(&["vi"])),
    of("thai", "https://raw.githubusercontent.com/easylist-thailand/easylist-thailand/master/subscription/easylist-thailand.txt", For::Speakers(&["th"])),
    of("nordic", regional!("dandelion_sprouts_nordic_filters.txt"), For::Speakers(&["nb", "nn", "no", "da", "is"])),
    of("swedish", "https://raw.githubusercontent.com/lassekongo83/Frellwits-filter-lists/master/Frellwits-Swedish-Filter.txt", For::Speakers(&["sv"])),
    of("finnish", "https://raw.githubusercontent.com/finnish-easylist-addition/finnish-easylist-addition/gh-pages/Finland_adb.txt", For::Speakers(&["fi"])),
    of("indian", regional!("indianlist.txt"), For::Speakers(&["hi", "bn", "gu", "mr", "pa", "ta", "te", "kn", "ml", "as", "ne", "si"])),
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
    /// The person's languages, as `pl` or `pl-PL`.
    pub languages: Vec<String>,
}

impl Wanted {
    /// All there is to have.
    fn lists(&self) -> impl Iterator<Item = &'static List> + '_ {
        self.of(LISTS)
    }

    /// Those of `lists` that are for this person.
    pub fn of(&self, lists: &'static [List]) -> impl Iterator<Item = &'static List> + '_ {
        lists.iter().filter(|list| match list.who {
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

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    fn file(&self, list: &List) -> PathBuf {
        self.folder.join(format!("{}.txt", list.name))
    }

    /// The ones to ask for now: not here, or here for longer than they say they hold. Pure but for the files being there.
    fn stale(&self, wanted: impl Iterator<Item = &'static List>) -> Vec<&'static List> {
        wanted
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
        self.refresh_of(wanted.lists()).await
    }

    pub async fn refresh_of(&mut self, wanted: impl Iterator<Item = &'static List>) -> bool {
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

    /// What was kept of `list`, where anything was.
    pub fn text(&self, list: &List) -> Option<String> {
        std::fs::read_to_string(self.file(list)).ok()
    }

    /// The texts of those that are here, in their order: the ones of notices, or all the others.
    fn texts(&self, wanted: &Wanted, of_notices: bool) -> Vec<String> {
        wanted
            .lists()
            .filter(|list| (list.who == For::Notices) == of_notices)
            .filter_map(|list| self.text(list))
            .collect()
    }

    /// What blocks by all that is here, on pages `webkit` draws or our own engine does; none before the first of them has
    /// come. Slow where it was not made before.
    pub fn build(&self, wanted: &Wanted, resources: Vec<Resource>, webkit: bool) -> Option<Built> {
        let texts = self.texts(wanted, false);
        if texts.is_empty() {
            return None;
        }
        let made = |file: &str, texts: &[String], types| {
            let file = self.folder.join(file);
            let key = key(texts, webkit);
            let mut engine = kept_engine(&file, &key).unwrap_or_else(|| {
                let engine = engine(texts, types, webkit);
                keep_engine(&file, &key, &engine);
                engine
            });
            engine.use_resources(resources.clone());
            (engine, key)
        };
        let (engine, key) = made("engine.dat", &texts, RuleTypes::All);
        let of_notices = self.texts(wanted, true);
        let notices = (!of_notices.is_empty())
            .then(|| made("notices.dat", &of_notices, RuleTypes::CosmeticOnly).0);
        Some(Built {
            engine,
            notices,
            key,
            texts,
        })
    }
}

pub struct Built {
    pub engine: Engine,
    /// What hides the notices about cookies.
    pub notices: Option<Engine>,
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
            set.add_filter_list(conditions(text, |word| holds(word, true)), options);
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

fn engine(texts: &[String], rule_types: RuleTypes, webkit: bool) -> Engine {
    let mut set = FilterSet::new(false);
    let options = ParseOptions {
        rule_types,
        ..ParseOptions::default()
    };
    for text in texts {
        set.add_filter_list(conditions(text, |word| holds(word, webkit)), options);
    }
    Engine::new_with_filter_set(set)
}

/// The engine's version is in it: what one version wrote another may not read.
fn key(texts: &[String], webkit: bool) -> String {
    let mut hash = Sha256::new();
    hash.update(b"adblock 0.14.0, 2\n");
    hash.update([u8::from(webkit)]);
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

fn kept_engine(file: &Path, key: &str) -> Option<Engine> {
    let bytes = std::fs::read(file).ok()?;
    let bytes = bytes.strip_prefix(key.as_bytes())?;
    let mut engine = Engine::default();
    engine.deserialize(bytes).ok()?;
    Some(engine)
}

fn keep_engine(file: &Path, key: &str, engine: &Engine) {
    let mut bytes = key.as_bytes().to_vec();
    bytes.extend(engine.serialize());
    let _ = super::super::history::save(file, &bytes);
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

/// What a list may ask about the blocker that reads it (`!#if env_chromium`): Linux has pages of either engine.
fn holds(word: &str, webkit: bool) -> bool {
    match word {
        "true" | "ext_ublock" => true,
        "env_chromium" => !webkit,
        "env_safari" => webkit,
        _ => false,
    }
}

/// `text` without the parts for other blockers: each line between `!#if` and `!#endif` is kept or not by what `holds`. Pure.
fn conditions(text: &str, holds: impl Fn(&str) -> bool) -> String {
    let mut kept = String::with_capacity(text.len());
    // For each `!#if` around a line: whether its part holds.
    let mut open: Vec<bool> = Vec::new();
    for line in text.lines() {
        if let Some(asked) = line.strip_prefix("!#if") {
            open.push(is_so(asked, &holds));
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
fn is_so(asked: &str, holds: impl Fn(&str) -> bool) -> bool {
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
    (start.starts_with(['!', '#']) || start.starts_with("[Adblock")) && text.lines().count() > 20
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
        assert_eq!(names(false, &["en-US", "pl"]), ["polish-official"]);
        assert_eq!(names(false, &["de_AT.UTF-8"]), ["german"]);
        assert_eq!(names(true, &["C"]), ["easylist-cookies", "ublock-cookies"]);
    }

    #[test]
    fn each_list_is_kept_under_a_name_of_its_own_and_fetched_privately() {
        let names: std::collections::BTreeSet<&str> = LISTS.iter().map(|list| list.name).collect();
        assert_eq!(names.len(), LISTS.len());
        assert!(LISTS.iter().all(|list| list.url.starts_with("https://")));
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
    fn a_list_is_read_for_the_engine_that_draws() {
        let text = "a\n!#if env_chromium\nb\n!#endif\n!#if env_safari\nc\n!#endif\n";
        let read = |webkit| conditions(text, |word| holds(word, webkit));
        assert_eq!(
            (read(false), read(true)),
            ("a\nb\n".into(), "a\nc\n".into())
        );
    }

    #[test]
    fn a_list_of_notices_hides_them_and_keeps_none_of_their_scripts_out() {
        let folder = std::env::temp_dir().join(format!("intentic-lists-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("easylist.txt"), "||ads.test^\n").unwrap();
        let text = "||cmp.test^\nsite.test##.cmp\n";
        std::fs::write(folder.join("easylist-cookies.txt"), text).unwrap();
        let shelf = Shelf::open(folder.clone());
        let wanted = |notices| Wanted {
            notices,
            languages: Vec::new(),
        };
        let built = shelf.build(&wanted(true), Vec::new(), false).unwrap();
        let notices = built.notices.unwrap();
        let hides = |engine: &Engine| {
            let found = engine.url_cosmetic_resources("https://site.test/");
            found.hide_selectors.contains(".cmp")
        };
        assert!(hides(&notices) && !hides(&built.engine));
        for engine in [&notices, &built.engine] {
            let (cmp, site) = ("https://cmp.test/a.js", "https://site.test/");
            let asked = adblock::request::Request::new(cmp, site, "script", "GET").unwrap();
            assert!(!engine.check_network_request(&asked).should_block());
        }
        let without = shelf.build(&wanted(false), Vec::new(), false).unwrap();
        assert!(without.notices.is_none());
        std::fs::remove_dir_all(folder).unwrap();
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
        let file = folder.join("engine.dat");
        let made = engine(&texts, RuleTypes::All, false);
        keep_engine(&file, &key(&texts, false), &made);
        let blocks = |engine: &Engine| {
            let asked = adblock::request::Request::new(
                "https://ads.test/a.js",
                "https://site.test/",
                "script",
                "GET",
            );
            engine.check_network_request(&asked.unwrap()).should_block()
        };
        assert!(blocks(&kept_engine(&file, &key(&texts, false)).unwrap()));
        assert!(kept_engine(&file, &key(&texts, true)).is_none());
        let others = ["||other.test^\n".to_string()];
        assert!(kept_engine(&file, &key(&others, false)).is_none());
        std::fs::remove_dir_all(folder).unwrap();
    }
}
