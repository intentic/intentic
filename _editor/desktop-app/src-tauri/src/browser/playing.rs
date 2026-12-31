//! WHAT PLAYS IN THE TABS (2026-12-28), of every window of the browser: a site's music, a film, a talk, whatever a sandbox's
//! page plays. The strip of Intentic OS's screen says it and stops it (web, local/browser/strip/PlayingSign.vue), and so do
//! the keyboard's own keys (shell/places.rs), whichever tab is in front.
//!
//! - WHAT IS HEARD OF is the browser's own knowledge, by the web's standard for it (`navigator.mediaSession`): no service is
//!   named here, and none needs an account of the app's.
//! - THE ONE BEGUN LAST comes first, and whatever is heard before what was stopped. One that was stopped stays until its
//!   page goes, for it can go on.
//! - ONE THAT BROKE OFF by itself stays too, and says so: what its page says of it may be under another window, or in a tab
//!   nobody looks at.
//! - OF A PRIVATE TAB it is said that something plays there, and never what.
//!
//! It is Chromium of our own that says so (engine/playing.rs). On Windows the system has a sign and keys of its own for it.

use super::looks::fetched::{fetched, What};
use super::{address, refused, view, Browser};
use crate::browser::view::View;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

/// What the strips hear it as, with the whole of it.
const PLAYING: &str = "browser://playing";

/// A picture larger than this is not worth its way to every strip.
const LARGEST_PICTURE: usize = 1 << 20;

/// The most of one tab's: a page of a hundred frames is no hundred players.
const MOST: usize = 8;

/// What the site can be asked for beside playing and stopping.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Hand {
    Previous,
    Next,
    Seek,
}

/// What a document says of what plays in it (`Plays`, page-looks/src/playing/playing.ts).
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Word {
    going: bool,
    title: Option<String>,
    artist: Option<String>,
    art: Option<String>,
    at: f64,
    length: Option<f64>,
    rate: f64,
    muted: bool,
    can: Vec<Hand>,
    /// It stopped in the middle, and nobody asked it to.
    #[serde(default)]
    broke: bool,
}

/// Which document of a tab's it is.
#[derive(Debug, Clone, PartialEq)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct Place {
    pub session: String,
    pub world: Value,
    pub frame: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Does {
    Play,
    Pause,
    Next,
    Previous,
    Seek {
        to: f64,
    },
    Mute {
        on: bool,
    },
    /// A film goes on in a small window, and back in its page (small.rs).
    Out,
    In,
}

#[derive(Debug, Clone)]
struct One {
    tab: u32,
    place: Place,
    said: Word,
    /// When, as the clock has it: how far it is now follows from it.
    since: u64,
    /// Its picture, once it has come.
    picture: Option<String>,
}

/// The one begun last first.
#[derive(Debug, Default)]
pub struct Playing(Vec<One>);

impl Playing {
    /// `place` in tab `tab` says `word`, or that it is over there. The picture to fetch for it, where that is another.
    fn hear(&mut self, tab: u32, place: Place, word: Option<Word>, now: u64) -> Option<String> {
        let before = self
            .0
            .iter()
            .position(|one| one.tab == tab && one.place.frame == place.frame)
            .map(|at| (at, self.0.remove(at)));
        let word = word?;
        let is_same = |one: &One| one.said.art == word.art;
        let kept = before.as_ref().filter(|(_, one)| is_same(one));
        let picture = kept.and_then(|(_, one)| one.picture.clone());
        let wanted = word.art.clone().filter(|_| kept.is_none());
        // One that goes on goes on where it was, one begun is the first, and one heard of only as it stands still the last.
        let at = match &before {
            Some((at, one)) if one.said.going || !word.going => *at,
            None if !word.going => self.0.len(),
            _ => 0,
        };
        let one = One {
            tab,
            place,
            said: word,
            since: now,
            picture,
        };
        self.0.insert(at, one);
        if self.0.iter().filter(|one| one.tab == tab).count() > MOST {
            let last = self.0.iter().rposition(|one| one.tab == tab);
            last.map(|last| self.0.remove(last));
        }
        wanted
    }

    /// The document in `frame` of tab `tab` is gone, or the whole of its page. Whether anything played there.
    fn over(&mut self, tab: u32, frame: Option<&str>) -> bool {
        let before = self.0.len();
        self.0
            .retain(|one| one.tab != tab || frame.is_some_and(|frame| one.place.frame != frame));
        self.0.len() != before
    }

    /// The documents of tab `tab` that are asked for `does`: the one it is about, and which had a film out is only known there.
    fn asked(&self, tab: u32, does: Does) -> Vec<Place> {
        let its = self.0.iter().filter(|one| one.tab == tab);
        let first = self.first().into_iter().find(|one| one.tab == tab);
        match does {
            Does::In => its.map(|one| one.place.clone()).collect(),
            _ => first.map(|one| one.place.clone()).into_iter().collect(),
        }
    }

    /// Whether something is heard in tab `tab`, or seen.
    pub(super) fn is_going(&self, tab: u32) -> bool {
        self.0.iter().any(|one| one.tab == tab && one.said.going)
    }

    fn pictured(&mut self, art: &str, picture: &str) -> bool {
        let mut is_news = false;
        for one in &mut self.0 {
            if one.said.art.as_deref() == Some(art) && one.picture.is_none() {
                one.picture = Some(picture.to_string());
                is_news = true;
            }
        }
        is_news
    }

    /// One to a tab, the ones that are heard first.
    fn first(&self) -> Vec<&One> {
        let (going, still): (Vec<&One>, Vec<&One>) = self.0.iter().partition(|one| one.said.going);
        let mut shown: Vec<&One> = Vec::new();
        for one in going.into_iter().chain(still) {
            if shown.iter().all(|other| other.tab != one.tab) {
                shown.push(one);
            }
        }
        shown
    }
}

/// One of them as the strips are told it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    /// The tab.
    id: u32,
    going: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    art: Option<String>,
    /// The site it is on; none for a page that is no site's.
    #[serde(skip_serializing_if = "Option::is_none")]
    site: Option<String>,
    at: f64,
    since: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    length: Option<f64>,
    rate: f64,
    muted: bool,
    can: Vec<Hand>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    broke: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    private: bool,
}

/// `one`, in a tab at `url` called `title`. Pure.
fn shown(one: &One, url: &str, title: Option<&str>, private: bool) -> Shown {
    let said = |words: Option<&str>| words.filter(|_| !private).map(str::to_string);
    let Word {
        going,
        at,
        length,
        rate,
        muted,
        broke,
        ..
    } = one.said;
    Shown {
        id: one.tab,
        going,
        title: said(one.said.title.as_deref().or(title)),
        // Under a tab's own title there is nobody to name.
        artist: said(one.said.title.as_ref().and(one.said.artist.as_deref())),
        art: said(one.picture.as_deref()),
        site: address::web(url)
            .and_then(|url| url.host_str().map(str::to_string))
            .and_then(|host| said(Some(host.trim_start_matches("www.")))),
        at,
        since: one.since,
        length,
        rate,
        muted,
        can: one.said.can.clone(),
        broke,
        private,
    }
}

fn all(app: &AppHandle) -> Vec<Shown> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let playing = browser.playing();
    let first = playing.first().into_iter();
    first
        .filter_map(|one| {
            let host = hosts.values().find(|host| host.has(one.tab))?;
            let tab = host.tabs.get(one.tab)?;
            // A page of the editor's is at an address of the app's own, which says nothing to anybody.
            let url = if tab.drawn.is_none() { &tab.url } else { "" };
            let is_private = host.private.is_some();
            Some(shown(one, url, tab.title.as_deref(), is_private))
        })
        .collect()
}

pub(super) fn tell(app: &AppHandle) {
    let all = all(app);
    let labels: Vec<String> = app.state::<Browser>().hosts().keys().cloned().collect();
    for label in labels {
        view::say(app, &label, PLAYING, &all);
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn hear(app: &AppHandle, tab: u32, place: Place, word: Option<Word>) {
    let browser = app.state::<Browser>();
    let at = browser.with_host_of(tab, |_, host| {
        let url = host.tabs.get(tab)?.url.clone();
        Some((url, host.private.is_some()))
    });
    // A late word of a tab that is closed.
    let Some((url, private)) = at.flatten() else {
        return;
    };
    let art = browser.playing().hear(tab, place, word, super::now());
    tell(app);
    if let Some(art) = art.filter(|_| !private) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let Some(found) = fetched(What::Picture, &art, &url, false).await else {
                return;
            };
            if found.body.len() <= LARGEST_PICTURE {
                let picture = format!("data:{};base64,{}", found.kind, found.body);
                let is_news = app.state::<Browser>().playing().pictured(&art, &picture);
                if is_news {
                    tell(&app);
                }
            }
        });
    }
}

/// What played in the document in `frame` of tab `tab` is over, or in all of its page.
pub(super) fn over(app: &AppHandle, tab: u32, frame: Option<&str>) {
    let is_news = app.state::<Browser>().playing().over(tab, frame);
    if is_news {
        tell(app);
    }
}

pub(super) fn act(app: &AppHandle, tab: u32, does: Does) {
    let places = app.state::<Browser>().playing().asked(tab, does);
    #[cfg(target_os = "linux")]
    for place in places {
        super::engine::act_on_playing(app, tab, &place, does);
    }
    #[cfg(not(target_os = "linux"))]
    drop(places);
}

/* THE KEYBOARD'S OWN KEYS, and a headset's, which come as those. */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Press {
    Toggle,
    Stop,
    Next,
    Previous,
}

impl Press {
    /// As the image words it (sway.conf). Pure.
    pub fn of(asked: &str) -> Option<Press> {
        Some(match asked {
            "toggle" => Press::Toggle,
            "stop" => Press::Stop,
            "next" => Press::Next,
            "previous" => Press::Previous,
            _ => return None,
        })
    }
}

/// What follows from `press`, tab by tab: quiet means all of it, and going on means the one heard last. Pure.
fn following(playing: &Playing, press: Press) -> Vec<(u32, Does)> {
    let first = playing.first();
    let going = first.iter().filter(|one| one.said.going);
    let quiet: Vec<(u32, Does)> = going.map(|one| (one.tab, Does::Pause)).collect();
    let asks = |does: Does, hand: Hand| {
        let one = first.first().filter(|one| one.said.can.contains(&hand));
        one.map(|one| (one.tab, does)).into_iter().collect()
    };
    match press {
        Press::Stop => quiet,
        Press::Toggle if !quiet.is_empty() => quiet,
        Press::Toggle => first
            .first()
            .map(|one| (one.tab, Does::Play))
            .into_iter()
            .collect(),
        Press::Next => asks(Does::Next, Hand::Next),
        Press::Previous => asks(Does::Previous, Hand::Previous),
    }
}

pub fn pressed(app: &AppHandle, press: Press) {
    let asked = following(&app.state::<Browser>().playing(), press);
    for (tab, does) in asked {
        act(app, tab, does);
    }
}

/* WHAT THE STRIP ASKS. */

#[tauri::command]
pub async fn browser_playing(webview: View) -> Result<Vec<Shown>, String> {
    refused(&webview)?;
    Ok(all(webview.app_handle()))
}

#[tauri::command]
pub async fn browser_play(webview: View, id: u32, does: Does) -> Result<(), String> {
    refused(&webview)?;
    act(webview.app_handle(), id, does);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(title: &str, going: bool) -> Word {
        Word {
            going,
            title: Some(title.into()),
            artist: Some("Somebody".into()),
            art: Some(format!("https://a.test/{title}.jpg")),
            at: 1.0,
            length: Some(60.0),
            rate: 1.0,
            muted: false,
            can: vec![Hand::Next],
            broke: false,
        }
    }

    fn place(frame: &str) -> Place {
        Place {
            session: String::new(),
            world: Value::from(1),
            frame: frame.into(),
        }
    }

    fn tabs(playing: &Playing) -> Vec<u32> {
        playing.first().iter().map(|one| one.tab).collect()
    }

    #[test]
    fn the_one_begun_last_is_first_and_what_is_heard_before_what_was_stopped() {
        let mut playing = Playing::default();
        playing.hear(1, place("a"), Some(word("one", true)), 1);
        playing.hear(2, place("b"), Some(word("two", true)), 2);
        assert_eq!(tabs(&playing), [2, 1]);
        playing.hear(1, place("a"), Some(word("one, further on", true)), 3);
        assert_eq!(tabs(&playing), [2, 1], "it goes on, and did not begin");
        playing.hear(2, place("b"), Some(word("two", false)), 4);
        assert_eq!(tabs(&playing), [1, 2]);
        playing.hear(2, place("b"), Some(word("two", true)), 5);
        assert_eq!(tabs(&playing), [2, 1]);
        playing.hear(3, place("c"), Some(word("three", false)), 6);
        assert_eq!(tabs(&playing), [2, 1, 3]);
    }

    #[test]
    fn what_is_asked_goes_to_the_one_it_is_about_and_a_film_is_asked_back_of_all() {
        let mut playing = Playing::default();
        playing.hear(1, place("page"), Some(word("film", false)), 1);
        playing.hear(1, place("frame"), Some(word("advert", true)), 2);
        let asked = |does| {
            let places = playing.asked(1, does).into_iter();
            places.map(|place| place.frame).collect::<Vec<_>>()
        };
        assert_eq!(asked(Does::Out), ["frame"]);
        assert_eq!(asked(Does::In).len(), 2);
        assert!(playing.is_going(1) && !playing.is_going(2));
    }

    #[test]
    fn a_tab_has_one_and_loses_it_with_its_document() {
        let mut playing = Playing::default();
        playing.hear(1, place("page"), Some(word("one", true)), 1);
        playing.hear(1, place("frame"), Some(word("advert", true)), 2);
        assert_eq!(tabs(&playing), [1]);
        assert!(playing.over(1, Some("frame")));
        assert_eq!(playing.first()[0].said.title.as_deref(), Some("one"));
        assert!(!playing.over(2, None));
        assert!(playing.over(1, None));
        assert!(playing.first().is_empty());
        for frame in 0..20 {
            playing.hear(1, place(&frame.to_string()), Some(word("x", true)), 1);
        }
        assert_eq!(playing.0.len(), MOST);
    }

    #[test]
    fn its_picture_is_fetched_once_and_goes_with_its_track() {
        let mut playing = Playing::default();
        let mut hear = |title| playing.hear(1, place("a"), Some(word(title, true)), 1);
        assert_eq!(hear("one").as_deref(), Some("https://a.test/one.jpg"));
        assert_eq!(hear("one"), None);
        assert!(playing.pictured("https://a.test/one.jpg", "data:1"));
        assert_eq!(playing.first()[0].picture.as_deref(), Some("data:1"));
        assert!(playing
            .hear(1, place("a"), Some(word("two", true)), 2)
            .is_some());
        assert_eq!(playing.first()[0].picture, None);
        assert!(!playing.pictured("https://a.test/one.jpg", "data:1"));
    }

    #[test]
    fn one_that_broke_off_stays_as_what_it_was_and_says_so() {
        let mut playing = Playing::default();
        playing.hear(1, place("a"), Some(word("one", true)), 1);
        playing.pictured("https://a.test/one.jpg", "data:1");
        let said = r#"{"going":false,"title":"one","artist":null,"art":"https://a.test/one.jpg","at":46,"length":60,"rate":1,"muted":false,"can":["next"],"broke":true}"#;
        let broke: Word = serde_json::from_str(said).unwrap();
        assert_eq!(playing.hear(1, place("a"), Some(broke), 2), None);
        let one = playing.first()[0];
        assert_eq!(one.picture.as_deref(), Some("data:1"));
        let told = serde_json::to_value(shown(one, "https://a.test/x", None, false)).unwrap();
        assert_eq!((&told["broke"], &told["at"]), (&true.into(), &46.0.into()));
        playing.hear(1, place("a"), Some(word("one", true)), 3);
        let told = serde_json::to_value(shown(playing.first()[0], "", None, false)).unwrap();
        assert!(told.get("broke").is_none());
    }

    #[test]
    fn of_a_private_tab_nothing_is_said_but_that_it_plays() {
        let mut playing = Playing::default();
        playing.hear(1, place("a"), Some(word("one", true)), 1);
        playing.pictured("https://a.test/one.jpg", "data:1");
        let one = playing.first()[0];
        let open = shown(one, "https://www.a.test/x", Some("A tab"), false);
        assert_eq!(open.site.as_deref(), Some("a.test"));
        assert_eq!(open.title.as_deref(), Some("one"));
        let private = shown(one, "https://www.a.test/x", Some("A tab"), true);
        assert!(private.private && private.going);
        let words = [&private.title, &private.artist, &private.art, &private.site];
        assert!(words.iter().all(|word| word.is_none()));
    }

    #[test]
    fn a_track_with_no_name_goes_by_its_tab() {
        let mut playing = Playing::default();
        let nameless = Word {
            title: None,
            ..word("", true)
        };
        playing.hear(1, place("a"), Some(nameless), 1);
        let shown = shown(playing.first()[0], "", Some("A talk"), false);
        assert_eq!(shown.title.as_deref(), Some("A talk"));
        assert_eq!((shown.artist, shown.site), (None, None));
    }

    #[test]
    fn the_key_quiets_all_that_is_heard_and_goes_on_with_the_last() {
        let mut playing = Playing::default();
        assert!(following(&playing, Press::Toggle).is_empty());
        playing.hear(1, place("a"), Some(word("one", true)), 1);
        playing.hear(2, place("b"), Some(word("two", true)), 2);
        let both = vec![(2, Does::Pause), (1, Does::Pause)];
        assert_eq!(following(&playing, Press::Toggle), both);
        assert_eq!(following(&playing, Press::Stop), both);
        assert_eq!(following(&playing, Press::Next), [(2, Does::Next)]);
        assert!(
            following(&playing, Press::Previous).is_empty(),
            "nobody there answers to it"
        );
        for (tab, frame) in [(1, "a"), (2, "b")] {
            playing.hear(tab, place(frame), Some(word("still", false)), 3);
        }
        assert_eq!(following(&playing, Press::Toggle), [(2, Does::Play)]);
        assert!(following(&playing, Press::Stop).is_empty());
    }
}
