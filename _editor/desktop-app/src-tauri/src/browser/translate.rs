//! A PAGE IN A LANGUAGE THE PERSON DOES NOT READ, PUT INTO THEIRS ON THIS COMPUTER (2026-12-29). Its words go to nobody: what
//! does it are Mozilla's engine and models, those of Firefox, run by the app's own page round the page (web,
//! local/browser/translate/).
//!
//! - WHO DOES WHAT. The page's script (page-looks, translate/) says what the page is written in, and once the person asked
//!   for it hands over its words, those in sight first, and puts back what they became. This file keeps what was chosen and
//!   which tab is translated, and passes the words on to the host's page, which has the engine in a worker.
//! - THE PERSON ALONE BEGINS IT, with a press or with the 'always' they said of a language. Words are taken from a page only
//!   while it is on there, and only so many of them. It is on for a site in a tab: what is followed from a page they had
//!   translated is in the same language as like as not. Another site, or the original shown again, and it is off.
//! - NOTHING IS FETCHED BEFORE THAT (files.rs), and whatever is, is fetched once.
//! - OF A PRIVATE WINDOW nothing is left: neither what was chosen in it nor what was fetched for it.
//!
//! Where WebKit draws the browser it is not there: the engine needs more of a page than that one gives.

use super::by_site::site_of;
use super::stands::same;
use super::view::{self, View};
use super::{history, looks, refused, tell, Browser};
use files::Files;
use models::{Languages, Part, With};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};

mod files;
mod models;
mod tongues;

/// What the host's page hears it is to translate by.
const EVENT: &str = "browser://translate";

/// The most a page may hand over at once, in bytes, and from one press on: about what is in five thick books.
const TEXTS: usize = 64;
const AT_ONCE: usize = 60_000;
const IN_ALL: usize = 5_000_000;
/// How much of a page is looked at for what it is written in.
const LOOKED_AT: usize = 4_000;
/// No translation is so much longer than what it is of.
const LONGER: usize = 20;

const SAID_EVERY: Duration = Duration::from_millis(250);

/// What to do with the pages in a language.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Choice {
    #[default]
    Offer,
    Always,
    Never,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Chosen {
    /// The language pages are put into; none for the app's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to: Option<String>,
    #[serde(default)]
    languages: BTreeMap<String, Choice>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Failed {
    /// What it takes could not be fetched.
    Network,
    /// What it takes is here, and did not do it.
    Engine,
    /// It is as much as one page gets, until they ask for more.
    Long,
}

/// A tab's page, as far as this goes.
#[derive(Debug, Default)]
struct Page {
    url: String,
    /// What it is written in, as it was found or as the person said.
    from: Option<String>,
    /// The person said it.
    is_told: bool,
    /// They read that.
    is_read: bool,
    on: Option<On>,
    failed: Option<Failed>,
}

#[derive(Debug, Clone, PartialEq)]
struct On {
    site: String,
    from: String,
    to: String,
    /// Which time it was turned on: what is asked for one before it is nobody's any more.
    turn: u64,
    /// How many bytes more it gets translated.
    left: usize,
}

/// Words on their way through the host's page.
struct Job {
    tab: u32,
    host: String,
    lengths: Vec<usize>,
    answer: Box<dyn FnOnce(Option<Vec<String>>) + Send>,
}

#[derive(Debug, Clone, PartialEq)]
struct Fetching {
    from: String,
    to: String,
    private: bool,
    size: u64,
    came: u64,
}

#[derive(Default)]
pub struct Translations {
    file: PathBuf,
    chosen: Chosen,
    /// What was chosen in a private window, over what is kept: written nowhere, and gone with the last of them.
    private: Chosen,
    /// The language the app itself is in, once its page said it.
    own: Option<String>,
    files: Files,
    tabs: HashMap<u32, Page>,
    fetching: Option<Fetching>,
    /// Somebody is at the fetching, until there is nothing more to fetch.
    fetches: bool,
    jobs: HashMap<u64, Job>,
    turns: u64,
}

/// A piece of a page to translate.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Text {
    text: String,
    /// It has marks in it for the links and the like in the page, and is written as HTML is.
    marked: bool,
}

/// The same for the host's page.
#[derive(Debug, Clone, Serialize)]
struct Work {
    job: u64,
    from: String,
    to: String,
    with: With,
    texts: Vec<Text>,
}

/// What the host shows of it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Shown {
    /// The page in front, where it is a site's.
    page: Option<ShownPage>,
    to: String,
    choices: BTreeMap<String, Choice>,
    /// What is on this computer for it, in bytes.
    kept: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
struct ShownPage {
    from: Option<String>,
    /// They read that.
    read: bool,
    on: bool,
    /// It is in a language they do not read and said nothing against, and can be put into theirs.
    offered: bool,
    can: bool,
    /// What has yet to be fetched for it, in bytes, and how much of that came where it is on its way.
    fetch: u64,
    came: Option<u64>,
    failed: Option<Failed>,
}

/// What a page's script is to be told.
#[derive(Debug, Clone, PartialEq)]
enum Then {
    Nothing,
    Begin(On),
    End,
    Fetch,
}

impl Translations {
    pub fn load(file: PathBuf, folder: PathBuf) -> Self {
        let chosen = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Translations {
            file,
            chosen,
            files: Files::load(folder),
            ..Translations::default()
        }
    }

    /// What pages are put into, in a window of this kind.
    fn to(&self, private: bool) -> String {
        let own = private.then_some(self.private.to.as_ref()).flatten();
        let to = own.or(self.chosen.to.as_ref()).or(self.own.as_ref());
        to.cloned().unwrap_or_else(|| "en".into())
    }

    /// Whether the language the app is in, or the one they have pages put into, says that they read `language`.
    fn reads(&self, language: &str, private: bool) -> bool {
        let own = private.then_some(self.private.to.as_ref()).flatten();
        let theirs = self.own.iter().chain(&self.chosen.to).chain(own);
        tongues::reads(&theirs.cloned().collect::<Vec<_>>(), language)
    }

    fn choice(&self, language: &str, private: bool) -> Choice {
        let own = private.then(|| self.private.languages.get(language));
        let choice = own
            .flatten()
            .or_else(|| self.chosen.languages.get(language));
        choice.copied().unwrap_or_default()
    }

    fn missing(&self, from: &str, to: &str, private: bool) -> Vec<Part> {
        self.files.missing(models::parts(from, to), private)
    }

    /// What the page at `url` in tab `id` is, for whoever draws the bar.
    fn page(&self, id: u32, url: &str, private: bool) -> ShownPage {
        let page = self.tabs.get(&id);
        let site = site_of(url);
        let here = page.filter(|page| same(&page.url, url));
        let on = page
            .and_then(|page| page.on.as_ref())
            .filter(|on| Some(&on.site) == site.as_ref());
        let from = here
            .and_then(|page| page.from.as_ref())
            .or(on.map(|on| &on.from));
        let to = on.map_or_else(|| self.to(private), |on| on.to.clone());
        let can = from.is_some_and(|from| models::can(from, &to));
        // Of one whose language they said themselves nobody guesses.
        let is_told = here.is_some_and(|page| page.is_told);
        let read = !is_told
            && (here.is_some_and(|page| page.is_read)
                || from.is_some_and(|from| self.reads(from, private)));
        let is_strange =
            from.is_some_and(|from| !read && self.choice(from, private) != Choice::Never);
        let comes = self
            .fetching
            .as_ref()
            .filter(|fetching| on.is_some() && Some(&fetching.from) == from && fetching.to == to);
        let missing = from.filter(|_| can && comes.is_none()).map(|from| {
            let parts = self.missing(from, &to, private);
            parts.iter().map(|part| part.size).sum()
        });
        ShownPage {
            from: from.cloned(),
            read,
            on: on.is_some(),
            offered: can && is_strange && on.is_none(),
            can,
            fetch: comes.map(|comes| comes.size).or(missing).unwrap_or(0),
            came: comes.map(|comes| comes.came),
            failed: page.and_then(|page| page.failed),
        }
    }

    pub fn shown(&self, front: Option<(u32, &str)>, private: bool) -> Shown {
        let mut choices = self.chosen.languages.clone();
        if private {
            choices.extend(self.private.languages.clone());
        }
        choices.retain(|_, choice| *choice != Choice::Offer);
        Shown {
            page: front.map(|(id, url)| self.page(id, url, private)),
            to: self.to(private),
            choices,
            kept: self.files.size(),
        }
    }

    /// Tab `id` has a page that begins, or is another without beginning anew. `may_fetch` where nobody has to be asked first.
    fn comes(
        &mut self,
        id: u32,
        url: &str,
        found: Option<(String, bool)>,
        private: bool,
        may_fetch: bool,
    ) -> Then {
        let site = site_of(url);
        let page = self.tabs.entry(id).or_default();
        if !same(&page.url, url) {
            (page.failed, page.is_told) = (None, false);
        }
        page.url = url.to_string();
        if !page.is_told {
            page.is_read = found.as_ref().is_some_and(|(_, is_read)| *is_read);
            page.from = found.map(|(from, _)| from);
        }
        let (from, was) = (page.from.clone(), page.on.clone());
        if let Some(on) = was {
            if Some(&on.site) == site.as_ref() && from.as_ref().is_none_or(|from| *from == on.from)
            {
                let is_here = self.missing(&on.from, &on.to, private).is_empty();
                return if is_here {
                    Then::Begin(on)
                } else {
                    Then::Nothing
                };
            }
        }
        let is_over = self.off(id);
        let always = from.filter(|from| self.choice(from, private) == Choice::Always);
        let begins = always.is_some_and(|from| {
            let to = self.to(private);
            models::can(&from, &to) && (may_fetch || self.missing(&from, &to, private).is_empty())
        });
        if begins {
            return self.on(id, private);
        }
        is_over
    }

    /// Tab `id`'s page is put into the person's language.
    fn on(&mut self, id: u32, private: bool) -> Then {
        let to = self.to(private);
        let Some(page) = self.tabs.get_mut(&id) else {
            return Then::Nothing;
        };
        let (Some(from), Some(site)) = (page.from.clone(), site_of(&page.url)) else {
            return Then::Nothing;
        };
        if !models::can(&from, &to) {
            return Then::Nothing;
        }
        self.turns += 1;
        let on = On {
            site,
            from,
            to,
            turn: self.turns,
            left: IN_ALL,
        };
        page.failed = None;
        page.on = Some(on.clone());
        if self.missing(&on.from, &on.to, private).is_empty() {
            Then::Begin(on)
        } else {
            Then::Fetch
        }
    }

    fn off(&mut self, id: u32) -> Then {
        self.jobs.retain(|_, job| job.tab != id);
        let was = self.tabs.get_mut(&id).and_then(|page| page.on.take());
        was.map_or(Then::Nothing, |_| Then::End)
    }

    /// Another language than the page was in or was to be in: at once where it is translated and what that takes is here.
    fn anew(&mut self, id: u32, private: bool) -> Then {
        let was = self.off(id);
        if was == Then::Nothing {
            return was;
        }
        let to = self.to(private);
        let from = self.tabs.get(&id).and_then(|page| page.from.clone());
        let is_here = from.is_some_and(|from| {
            models::can(&from, &to) && self.missing(&from, &to, private).is_empty()
        });
        if is_here {
            self.on(id, private)
        } else {
            was
        }
    }

    fn choose(
        &mut self,
        front: Option<u32>,
        language: &str,
        choice: Choice,
        private: bool,
    ) -> Result<Then, String> {
        self.keep(private, |chosen| {
            // Over what is kept, a private window has to say so of one that is as any other.
            if choice == Choice::Offer && !private {
                chosen.languages.remove(language);
            } else {
                chosen.languages.insert(language.to_string(), choice);
            }
        })?;
        let front = front.and_then(|id| {
            let page = self.tabs.get(&id)?;
            (page.from.as_deref() == Some(language)).then_some((id, page.on.is_some()))
        });
        Ok(match (choice, front) {
            (Choice::Always, Some((id, false))) => self.on(id, private),
            (Choice::Never, Some((id, true))) => self.off(id),
            _ => Then::Nothing,
        })
    }

    fn keep(&mut self, private: bool, change: impl FnOnce(&mut Chosen)) -> Result<(), String> {
        if private {
            change(&mut self.private);
            return Ok(());
        }
        let mut next = self.chosen.clone();
        change(&mut next);
        let bytes = serde_json::to_vec(&next).map_err(|error| error.to_string())?;
        history::save(&self.file, &bytes)
            .map_err(|error| format!("That could not be saved: {error}"))?;
        self.chosen = next;
        Ok(())
    }

    /// Takes the words tab `id`'s page hands over, for host `host` to translate; none where they are not to be. What becomes
    /// of them goes to `answer`, which hears of nothing where it is nobody's any more.
    fn takes(
        &mut self,
        id: u32,
        turn: u64,
        texts: Vec<Text>,
        host: &str,
        answer: impl FnOnce(Option<Vec<String>>) + Send + 'static,
    ) -> Option<Work> {
        let lengths: Vec<usize> = texts.iter().map(|text| text.text.len()).collect();
        let size: usize = lengths.iter().sum();
        let page = self.tabs.get_mut(&id)?;
        let on = page.on.as_mut().filter(|on| on.turn == turn)?;
        if texts.is_empty() || texts.len() > TEXTS || size > AT_ONCE {
            return None;
        }
        let Some(left) = on.left.checked_sub(size) else {
            page.failed = Some(Failed::Long);
            return None;
        };
        on.left = left;
        let (from, to) = (on.from.clone(), on.to.clone());
        // One at a time of a tab: the one before it was given up.
        self.jobs.retain(|_, job| job.tab != id);
        self.turns += 1;
        let work = Work {
            job: self.turns,
            with: models::with(&from, &to)?,
            from,
            to,
            texts,
        };
        let job = Job {
            tab: id,
            host: host.to_string(),
            lengths,
            answer: Box::new(answer),
        };
        self.jobs.insert(work.job, job);
        Some(work)
    }

    /// Host `host` did job `job`, or could not. The job, and whether what came can be what it was asked for.
    fn made(&mut self, job: u64, host: &str, texts: Option<&Vec<String>>) -> Option<(Job, bool)> {
        if self.jobs.get(&job)?.host != host {
            return None;
        }
        let job = self.jobs.remove(&job)?;
        let is_like = texts.is_some_and(|texts| {
            texts.len() == job.lengths.len()
                && texts
                    .iter()
                    .zip(&job.lengths)
                    .all(|(text, length)| text.len() <= (length + 100) * LONGER)
        });
        if !is_like {
            if let Some(page) = self.tabs.get_mut(&job.tab) {
                page.failed = Some(Failed::Engine);
            }
        }
        Some((job, is_like))
    }

    /// What some tab waits for next, with whose it is; none where nothing is to be fetched any more.
    fn wants(&mut self, is_private: impl Fn(u32) -> Option<bool>) -> Option<(Fetching, Vec<Part>)> {
        self.fetching = self.tabs.iter().find_map(|(id, page)| {
            let (on, private) = (page.on.as_ref()?, is_private(*id)?);
            let parts = self.missing(&on.from, &on.to, private);
            let size = parts.iter().map(|part| part.size).sum();
            (size > 0).then(|| Fetching {
                from: on.from.clone(),
                to: on.to.clone(),
                private,
                size,
                came: 0,
            })
        });
        self.fetches = self.fetching.is_some();
        let fetching = self.fetching.clone()?;
        let parts = self.missing(&fetching.from, &fetching.to, fetching.private);
        Some((fetching, parts))
    }

    /// The tabs that wait for `fetching`.
    fn wait_for(&self, fetching: &Fetching) -> Vec<u32> {
        let waits = |page: &Page| {
            let on = page.on.as_ref();
            on.is_some_and(|on| on.from == fetching.from && on.to == fetching.to)
        };
        let tabs = self.tabs.iter().filter(|(_, page)| waits(page));
        tabs.map(|(id, _)| *id).collect()
    }

    /// `came` bytes of what is being fetched are here. Whether somebody waits for the rest.
    fn came(&mut self, came: u64) -> bool {
        let Some(fetching) = &mut self.fetching else {
            return false;
        };
        fetching.came = came;
        let fetching = fetching.clone();
        !self.wait_for(&fetching).is_empty()
    }

    /// Tab `id` closed.
    pub fn page_gone(&mut self, id: u32) {
        self.off(id);
        self.tabs.remove(&id);
    }

    /// The last private window closed.
    pub fn private_gone(&mut self) {
        self.private = Chosen::default();
        self.files.private_gone();
    }
}

/// Whether the pages of host `label` can be translated: drawn by the browser's own engine, or by Windows'.
fn able(app: &AppHandle, label: &str) -> bool {
    #[cfg(target_os = "linux")]
    {
        matches!(view::of(app, label), Some(View::Engine(_)))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, label);
        cfg!(windows)
    }
}

/// What host `label` shows of it, with the site's page `front` in front; none where it cannot be done there.
pub fn of(
    app: &AppHandle,
    label: &str,
    front: Option<(u32, &str)>,
    private: bool,
) -> Option<Shown> {
    able(app, label).then(|| {
        let browser = app.state::<Browser>();
        let shown = browser.translations().shown(front, private);
        shown
    })
}

/// Where a tab's page is.
struct At {
    host: String,
    url: String,
    private: bool,
}

/// Where tab `id` is, as long as a site is what it shows and that can be translated.
fn at(app: &AppHandle, id: u32) -> Option<At> {
    let at = app.state::<Browser>().with_host_of(id, |label, host| {
        let tab = host.tabs.get(id).filter(|tab| tab.is_site())?;
        site_of(&tab.url)?;
        Some(At {
            host: label.to_string(),
            url: tab.url.clone(),
            private: host.private.is_some(),
        })
    });
    at.flatten().filter(|at| able(app, &at.host))
}

fn tell_all(app: &AppHandle) {
    let labels: Vec<String> = app.state::<Browser>().hosts().keys().cloned().collect();
    for label in labels {
        tell(app, &label);
    }
}

/// Tells tab `id`'s page what it is to do now, and its host.
fn go_on(app: &AppHandle, id: u32, then: Then) {
    let told = match then {
        Then::Nothing => None,
        Then::Begin(on) => {
            let On { turn, from, to, .. } = on;
            Some(json!({ "turn": turn, "from": from, "to": to }))
        }
        Then::End => Some(json!(null)),
        Then::Fetch => {
            // The page is as it was until what it takes is here.
            fetch(app);
            Some(json!(null))
        }
    };
    if let Some(told) = told {
        looks::say_to(
            app,
            id,
            format!("globalThis.intenticLooksTranslate?.({told});"),
        );
    }
    if let Some(at) = at(app, id) {
        tell(app, &at.host);
    }
}

/* WHAT A PAGE SAYS. */

/// Tab `id`'s page `page` says it is in `lang`, and has `text` in it.
pub(super) fn written(app: &AppHandle, id: u32, page: String, lang: Option<String>, text: String) {
    if at(app, id).is_none() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let text: String = text.chars().take(LOOKED_AT).collect();
        let from = tongues::found(&text, lang.as_deref());
        let browser = app.state::<Browser>();
        let found = from.map(|from| {
            let person = tongues::of_person(browser.history().visits());
            let is_read = tongues::reads(&person, &from);
            (from, is_read)
        });
        let Some(at) = at(&app, id).filter(|at| same(&at.url, &page)) else {
            return;
        };
        // What was said of a language always holds: nobody waits for it, so not at a price.
        let is_always = found.as_ref().is_some_and(|(from, _)| {
            browser.translations().choice(from, at.private) == Choice::Always
        });
        let may_fetch = is_always && !crate::onboarding::metered();
        let mut translations = browser.translations();
        let then = translations.comes(id, &at.url, found, at.private, may_fetch);
        drop(translations);
        go_on(&app, id, then);
    });
}

/// Tab `id`'s page hands over words of its own to have them translated.
pub(super) fn asked(
    app: &AppHandle,
    id: u32,
    turn: u64,
    texts: Vec<Text>,
    answer: impl FnOnce(Option<Vec<String>>) + Send + 'static,
) {
    let Some(at) = at(app, id) else {
        return;
    };
    let browser = app.state::<Browser>();
    let work = browser
        .translations()
        .takes(id, turn, texts, &at.host, answer);
    match work {
        Some(work) => view::say(app, &at.host, EVENT, work),
        None => tell(app, &at.host),
    }
}

/* FETCHING WHAT IT TAKES. */

fn fetch(app: &AppHandle) {
    let browser = app.state::<Browser>();
    if std::mem::replace(&mut browser.translations().fetches, true) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some((fetching, parts)) = wants(&app) {
            let made = bring(&app, &fetching, parts).await;
            if let (Err(why), false) = (&made, fetching.private) {
                eprintln!("intentic: what pages are translated with was not fetched: {why}");
            }
            fetched(&app, &fetching, made.is_ok());
        }
        tell_all(&app);
    });
}

fn wants(app: &AppHandle) -> Option<(Fetching, Vec<Part>)> {
    let browser = app.state::<Browser>();
    let private: HashMap<u32, bool> = {
        let hosts = browser.hosts();
        let tabs = hosts.values().flat_map(|host| {
            let private = host.private.is_some();
            host.tabs.list().iter().map(move |tab| (tab.id, private))
        });
        tabs.collect()
    };
    let wants = browser.translations().wants(|id| private.get(&id).copied());
    wants
}

async fn bring(app: &AppHandle, fetching: &Fetching, parts: Vec<Part>) -> Result<(), String> {
    let browser = app.state::<Browser>();
    let folder = browser.translations().files.folder_of(fetching.private);
    let (mut before, mut said) = (0, Instant::now());
    for part in parts {
        let size = files::fetched(&part, &folder, |had| {
            let is_wanted = browser.translations().came(before + had);
            if said.elapsed() > SAID_EVERY {
                said = Instant::now();
                tell_all(app);
            }
            is_wanted
        })
        .await?;
        before += part.size;
        let mut translations = browser.translations();
        translations.files.came(part.name, size, fetching.private);
    }
    Ok(())
}

/// What `fetching` was is here, or could not be had: each tab that waits for it goes on, or does without.
fn fetched(app: &AppHandle, fetching: &Fetching, is_here: bool) {
    let browser = app.state::<Browser>();
    let waiting = browser.translations().wait_for(fetching);
    for id in waiting {
        let private = at(app, id).is_some_and(|at| at.private);
        let mut translations = browser.translations();
        let then = if is_here {
            translations.on(id, private)
        } else {
            let then = translations.off(id);
            if let Some(page) = translations.tabs.get_mut(&id) {
                page.failed = Some(Failed::Network);
            }
            then
        };
        drop(translations);
        go_on(app, id, then);
    }
}

/* WHAT THE HOST'S PAGE ASKS FOR. */

#[derive(Debug, Deserialize)]
#[serde(tag = "does", rename_all = "lowercase")]
pub enum Does {
    /// Translates the page of tab `id`, and fetches what that takes.
    On { id: u32 },
    /// Shows it as it was.
    Off { id: u32 },
    /// It is in this language, whatever was found.
    From { id: u32, language: String },
    /// Pages are put into this one.
    To { id: u32, language: String },
    /// What to do with the pages in a language, the one in front among them.
    Choose { language: String, choice: Choice },
    /// Takes what was fetched off this computer.
    Forget,
}

/// The app's page is up, and in `language`: the languages there are, where it can translate.
#[tauri::command]
pub async fn browser_translation(webview: View, language: String) -> Result<Languages, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let own = tongues::named(&language);
    let browser = app.state::<Browser>();
    if std::mem::replace(&mut browser.translations().own, own.clone()) != own {
        tell(app, webview.label());
    }
    Ok(models::languages())
}

#[tauri::command]
pub async fn browser_translate(webview: View, act: Does) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let own = |id: u32| {
        let at = at(app, id).filter(|at| at.host == webview.label());
        at.ok_or("There is no page to translate.")
    };
    let browser = app.state::<Browser>();
    let (id, then) = match act {
        Does::On { id } => {
            let at = own(id)?;
            (id, browser.translations().on(id, at.private))
        }
        Does::Off { id } => {
            own(id)?;
            (id, browser.translations().off(id))
        }
        Does::From { id, language } => {
            let at = own(id)?;
            if !models::knows(&language) {
                return Err("There is nothing to translate that with.".into());
            }
            let mut translations = browser.translations();
            let page = translations.tabs.entry(id).or_default();
            (page.url, page.from) = (at.url, Some(language));
            page.is_told = true;
            (id, translations.anew(id, at.private))
        }
        Does::To { id, language } => {
            let at = own(id)?;
            if !models::makes(&language) {
                return Err("There is nothing to translate into that with.".into());
            }
            let mut translations = browser.translations();
            translations.keep(at.private, |chosen| chosen.to = Some(language))?;
            (id, translations.anew(id, at.private))
        }
        Does::Choose { language, choice } => {
            if !models::knows(&language) {
                return Err("There is nothing to translate that with.".into());
            }
            let front = browser.hosts().get(webview.label()).map(|host| {
                let site = host.site().map(|tab| tab.id);
                (site, host.private.is_some())
            });
            let (front, private) = front.unwrap_or_default();
            let mut translations = browser.translations();
            let then = translations.choose(front, &language, choice, private)?;
            (front.unwrap_or_default(), then)
        }
        Does::Forget => return forget(app),
    };
    go_on(app, id, then);
    tell_all(app);
    Ok(())
}

/// Off the disk with it all, and out of every page: 'always' is no word for fetching it again.
fn forget(app: &AppHandle) -> Result<(), String> {
    let browser = app.state::<Browser>();
    let ends: Vec<(u32, Then)> = {
        let mut translations = browser.translations();
        translations.keep(false, |chosen| {
            chosen
                .languages
                .retain(|_, choice| *choice != Choice::Always);
        })?;
        let private = &mut translations.private.languages;
        private.retain(|_, choice| *choice != Choice::Always);
        translations.files.forget();
        let tabs: Vec<u32> = translations.tabs.keys().copied().collect();
        tabs.into_iter()
            .map(|id| (id, translations.off(id)))
            .collect()
    };
    for (id, then) in ends {
        go_on(app, id, then);
    }
    tell_all(app);
    Ok(())
}

/// The file called `name`, for the page's worker.
#[tauri::command]
pub async fn browser_translation_part(webview: View, name: String) -> Result<Response, String> {
    refused(&webview)?;
    let browser = webview.app_handle().state::<Browser>();
    let private = browser
        .hosts()
        .get(webview.label())
        .is_some_and(|host| host.private.is_some());
    let path = browser.translations().files.path(&name, private);
    let path = path.ok_or("There is no such file.")?;
    let read = tauri::async_runtime::spawn_blocking(move || std::fs::read(path)).await;
    let bytes = read.map_err(|error| error.to_string())?;
    Ok(Response::new(bytes.map_err(|error| error.to_string())?))
}

/// What the page's worker made of the words of job `job`; none where it could not.
#[tauri::command]
pub async fn browser_translated(
    webview: View,
    job: u64,
    texts: Option<Vec<String>>,
) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let browser = app.state::<Browser>();
    let made = browser
        .translations()
        .made(job, webview.label(), texts.as_ref());
    let Some((job, is_like)) = made else {
        return Ok(());
    };
    (job.answer)(texts.filter(|_| is_like));
    if !is_like {
        let then = browser.translations().off(job.tab);
        go_on(app, job.tab, then);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = "https://www.zeitung.test/politik/wohnen";

    /// Somebody who reads Polish, with what it takes to translate German into it, or with nothing here.
    fn pole(is_here: bool) -> (Translations, PathBuf) {
        let folder = std::env::temp_dir().join(format!("translate-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let mut translations =
            Translations::load(folder.join("translate.json"), folder.join("translate"));
        translations.own = Some("pl".into());
        if is_here {
            for part in models::parts("de", "pl") {
                translations.files.came(part.name, part.size, false);
            }
        }
        (translations, folder)
    }

    fn found(language: &str) -> Option<(String, bool)> {
        Some((language.into(), language == "pl"))
    }

    fn text(words: &str) -> Vec<Text> {
        vec![Text {
            text: words.into(),
            marked: false,
        }]
    }

    fn turn(then: &Then) -> u64 {
        match then {
            Then::Begin(on) => on.turn,
            then => panic!("{then:?}"),
        }
    }

    #[test]
    fn a_page_in_another_language_is_offered_with_what_it_takes_and_nothing_is_done() {
        let (mut all, folder) = pole(false);
        assert_eq!(all.comes(1, PAGE, found("de"), false, true), Then::Nothing);
        let page = all.page(1, PAGE, false);
        assert!(page.offered && page.can && !page.on);
        // Two models, by way of English, and the engine.
        assert!(
            (40_000_000..60_000_000).contains(&page.fetch),
            "{}",
            page.fetch
        );
        assert_eq!(all.shown(Some((1, PAGE)), false).to, "pl");
        assert_eq!(all.comes(1, PAGE, found("pl"), false, true), Then::Nothing);
        assert!(!all.page(1, PAGE, false).offered);
        assert_eq!(all.comes(1, PAGE, None, false, true), Then::Nothing);
        let page = all.page(1, PAGE, false);
        assert!(!page.offered && !page.can && page.fetch == 0);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn who_has_pages_put_into_a_language_is_not_offered_those_in_it() {
        let (mut all, folder) = pole(false);
        let unread = |language: &str| Some((language.to_string(), false));
        // The app is in Polish, whatever the system says.
        all.comes(1, PAGE, unread("pl"), false, true);
        assert!(all.page(1, PAGE, false).read);
        all.comes(1, PAGE, unread("de"), false, true);
        assert!(all.page(1, PAGE, false).offered);
        all.keep(true, |chosen| chosen.to = Some("de".into()))
            .unwrap();
        assert!(!all.page(1, PAGE, true).offered);
        assert!(
            all.page(1, PAGE, false).offered,
            "a private window's is its own"
        );
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn it_is_on_for_the_site_in_the_tab_until_the_original_is_shown() {
        let (mut all, folder) = pole(true);
        all.comes(1, PAGE, found("de"), false, true);
        let first = turn(&all.on(1, false));
        let next = "https://zeitung.test/wirtschaft";
        assert_eq!(turn(&all.comes(1, next, found("de"), false, true)), first);
        // One of its pages with too little on it to tell.
        assert_eq!(turn(&all.comes(1, next, None, false, true)), first);
        assert!(all.page(1, next, false).on);
        assert!(!all.page(1, "https://b.test/", false).on);
        assert_eq!(
            all.comes(1, "https://b.test/", found("de"), false, true),
            Then::End
        );
        assert!(all.page(1, "https://b.test/", false).offered);

        all.comes(1, PAGE, found("de"), false, true);
        assert!(turn(&all.on(1, false)) > first);
        assert_eq!(all.off(1), Then::End);
        assert_eq!(all.comes(1, next, found("de"), false, true), Then::Nothing);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_page_gets_its_words_translated_only_while_that_is_on_and_only_so_many() {
        let (mut all, folder) = pole(true);
        let ask =
            |all: &mut Translations, turn, texts| all.takes(1, turn, texts, "browser-1", |_| {});
        all.comes(1, PAGE, found("de"), false, true);
        assert!(ask(&mut all, 0, text("Hallo")).is_none());
        let first = turn(&all.on(1, false));
        let work = ask(&mut all, first, text("Hallo")).unwrap();
        assert_eq!((&*work.from, &*work.to), ("de", "pl"));
        assert!(ask(&mut all, first + 1, text("Hallo")).is_none());
        assert!(ask(&mut all, first, text(&"a".repeat(AT_ONCE + 1))).is_none());
        assert!(ask(&mut all, first, Vec::new()).is_none());
        assert!(all.page(1, PAGE, false).failed.is_none());

        all.tabs.get_mut(&1).unwrap().on.as_mut().unwrap().left = 3;
        assert!(ask(&mut all, first, text("Hallo")).is_none());
        assert_eq!(all.page(1, PAGE, false).failed, Some(Failed::Long));
        let more = turn(&all.on(1, false));
        assert!(ask(&mut all, more, text("Hallo")).is_some());
        assert!(all.page(1, PAGE, false).failed.is_none());
        all.off(1);
        assert!(ask(&mut all, more, text("Hallo")).is_none());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn what_comes_back_is_only_taken_from_the_page_that_was_asked_and_where_it_can_be_it() {
        let (mut all, folder) = pole(true);
        all.comes(1, PAGE, found("de"), false, true);
        let turn = turn(&all.on(1, false));
        let mut job = || {
            all.takes(1, turn, text("Hallo"), "browser-1", |_| {})
                .unwrap()
                .job
        };
        let (old, new) = (job(), job());
        let made = |words: &str| vec![words.to_string()];
        assert!(all.made(old, "browser-1", Some(&made("Cześć"))).is_none());
        assert!(all.made(new, "browser-2", Some(&made("Cześć"))).is_none());
        let is_it = all.made(new, "browser-1", Some(&made("Cześć"))).unwrap().1;
        assert!(is_it);
        for bad in [None, Some(Vec::new()), Some(made(&"a".repeat(9000)))] {
            let job = all
                .takes(1, turn, text("Hallo"), "browser-1", |_| {})
                .unwrap()
                .job;
            assert!(!all.made(job, "browser-1", bad.as_ref()).unwrap().1);
            assert_eq!(all.page(1, PAGE, false).failed, Some(Failed::Engine));
        }
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn always_and_never_hold_from_then_on_and_a_private_windows_only_there() {
        let (mut all, folder) = pole(true);
        all.comes(1, PAGE, found("de"), false, true);
        let then = all.choose(Some(1), "de", Choice::Always, false).unwrap();
        turn(&then);
        turn(&all.comes(2, "https://b.test/", found("de"), false, true));
        assert_eq!(
            all.choose(Some(2), "de", Choice::Never, true).unwrap(),
            Then::End
        );
        assert_eq!(
            all.comes(3, "https://c.test/", found("de"), true, true),
            Then::Nothing
        );
        assert!(!all.page(3, "https://c.test/", true).offered);
        turn(&all.comes(4, "https://c.test/", found("de"), false, true));

        let again = Translations::load(folder.join("translate.json"), folder.join("translate"));
        assert_eq!(again.choice("de", true), Choice::Always);
        assert!(again.shown(None, false).choices.contains_key("de"));
        all.choose(Some(4), "de", Choice::Offer, true).unwrap();
        assert!(!all.shown(None, true).choices.contains_key("de"));
        all.private_gone();
        assert!(all.shown(None, true).choices.contains_key("de"));
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn always_fetches_what_it_takes_but_for_a_line_that_is_paid_by_what_it_carries() {
        let (mut all, folder) = pole(false);
        all.keep(false, |chosen| {
            chosen.languages.insert("de".into(), Choice::Always);
        })
        .unwrap();
        assert_eq!(all.comes(1, PAGE, found("de"), false, false), Then::Nothing);
        assert!(all.page(1, PAGE, false).offered);
        assert_eq!(all.comes(1, PAGE, found("de"), false, true), Then::Fetch);
        let (fetching, parts) = all.wants(|_| Some(false)).unwrap();
        assert_eq!(all.wait_for(&fetching), [1]);
        assert_eq!(all.page(1, PAGE, false).came, Some(0));
        assert!(all.came(7));
        assert_eq!(all.page(1, PAGE, false).came, Some(7));
        for part in parts {
            all.files.came(part.name, part.size, false);
        }
        assert!(all.wants(|_| Some(false)).is_none() && !all.fetches);
        turn(&all.comes(1, PAGE, found("de"), false, true));
        // Shown as it was meanwhile, nobody waits any more.
        all.off(1);
        assert!(!all.came(8));
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn the_language_the_person_says_holds_while_they_are_on_the_page() {
        let (mut all, folder) = pole(true);
        all.comes(1, PAGE, found("nl"), false, true);
        let page = all.tabs.get_mut(&1).unwrap();
        (page.from, page.is_told) = (Some("de".into()), true);
        all.comes(1, PAGE, found("nl"), false, true);
        assert_eq!(all.page(1, PAGE, false).from.as_deref(), Some("de"));
        let german = turn(&all.on(1, false));
        // Put into another language there is nothing here for: as it was, with what that would take.
        all.chosen.to = Some("fr".into());
        assert_eq!(all.anew(1, false), Then::End);
        let page = all.page(1, PAGE, false);
        assert!(page.offered && page.fetch > 0);
        all.chosen.to = None;
        assert!(turn(&all.on(1, false)) > german);
        all.comes(1, "https://b.test/", found("nl"), false, true);
        assert_eq!(
            all.page(1, "https://b.test/", false).from.as_deref(),
            Some("nl")
        );
        std::fs::remove_dir_all(folder).unwrap();
    }
}
