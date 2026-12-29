//! A FILM GOES ON IN A SMALL WINDOW WHEN ITS TAB IS LEFT (2026-12-29), and is back in its page when that is looked at again.
//! The window is the engine's own picture-in-picture; which film is one the person was watching, its page knows
//! (`@intentic/page-looks`, playing/small.ts). On Intentic OS it is in the corner of its strip, over whichever tab is in front
//! (shell/programs.rs).
//!
//! One they close stays closed for as long as its tab is on that page, and all of it can be turned off, in the sign of what
//! plays and by name in the address bar. Of the engine's own windows alone: the system's engines have none to ask for.

use super::playing::{self, Does};
use super::{history, view, Act, Browser};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// What became of a film (`Turn`, playing/small.ts).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Turn {
    Out,
    /// The person wants its page.
    Back,
    Closed,
    In,
}

#[derive(Serialize, Deserialize)]
struct Kept {
    on: bool,
}

pub struct Small {
    file: PathBuf,
    on: bool,
    /// What was in front in each window when it was last drawn.
    fronts: HashMap<String, Vec<u32>>,
    /// The tab whose film is in the window: there is one.
    out: Option<u32>,
    /// The pages whose film was put away, by their tabs.
    closed: HashMap<u32, String>,
}

impl Small {
    pub fn load(file: PathBuf) -> Self {
        let kept = std::fs::read(&file).ok();
        let kept = kept.and_then(|kept| serde_json::from_slice::<Kept>(&kept).ok());
        Small {
            file,
            on: kept.is_none_or(|kept| kept.on),
            fronts: HashMap::new(),
            out: None,
            closed: HashMap::new(),
        }
    }

    /// `now` is in front in window `label`: the tabs that were and are no more, and those that came.
    fn turned(&mut self, label: &str, now: &[u32]) -> (Vec<u32>, Vec<u32>) {
        let was = self.fronts.insert(label.to_string(), now.to_vec());
        let was = was.unwrap_or_default();
        let without = |these: &[u32], those: &[u32]| {
            let rest = these.iter().filter(|id| !those.contains(id));
            rest.copied().collect::<Vec<u32>>()
        };
        (without(&was, now), without(now, &was))
    }

    /// Whether the film of tab `id`, on `page`, goes on in the small window.
    fn may(&self, id: u32, page: &str) -> bool {
        self.on && self.closed.get(&id).map(String::as_str) != Some(page)
    }

    pub fn page_gone(&mut self, id: u32) {
        self.closed.remove(&id);
        self.out.take_if(|out| *out == id);
    }

    pub fn window_gone(&mut self, label: &str) {
        self.fronts.remove(label);
    }
}

/// Whether it is turned on, for a window that can have it.
pub fn shown(app: &AppHandle, label: &str) -> Option<bool> {
    #[cfg(target_os = "linux")]
    if matches!(view::of(app, label), Some(view::View::Engine(_))) {
        return Some(app.state::<Browser>().small().on);
    }
    let _ = (app, label);
    None
}

/// Window `label` is drawn with these tabs in front.
pub(super) fn drawn(app: &AppHandle, label: &str, fronts: &[u32]) {
    let browser = app.state::<Browser>();
    let (left, came) = browser.small().turned(label, fronts);
    for id in came {
        if browser.small().out == Some(id) {
            playing::act(app, id, Does::In);
        }
    }
    for id in left {
        // One that is another window's by now is in front there.
        let page = browser.hosts().get(label).and_then(|host| {
            let tab = host.tabs.get(id).filter(|tab| tab.is_site())?;
            Some(tab.url.clone())
        });
        let Some(page) = page else { continue };
        let (may, before) = {
            let small = browser.small();
            (small.may(id, &page), small.out)
        };
        if !may || !browser.playing().is_going(id) {
            continue;
        }
        if let Some(before) = before.filter(|before| *before != id) {
            playing::act(app, before, Does::In);
        }
        playing::act(app, id, Does::Out);
    }
}

/// Tab `id`'s page says what became of its film.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn turned(app: &AppHandle, id: u32, turn: Turn) {
    let browser = app.state::<Browser>();
    let at = browser.with_host_of(id, |label, host| {
        let page = host.tabs.get(id).map(|tab| tab.url.clone());
        (label.to_string(), page.unwrap_or_default(), host.shows(id))
    });
    let Some((label, page, is_seen)) = at else {
        return;
    };
    {
        let mut small = browser.small();
        match turn {
            Turn::Out => small.out = Some(id),
            _ => drop(small.out.take_if(|out| *out == id)),
        }
        if turn == Turn::Closed {
            small.closed.insert(id, page);
        }
    }
    match turn {
        // It was looked at again before the film had left it.
        Turn::Out if is_seen => playing::act(app, id, Does::In),
        Turn::Back if !is_seen => {
            super::act_on(app, &label, Act::Select { id });
            super::moving::raise(app, &label);
        }
        _ => {}
    }
}

/// Turned on or off, which stays.
pub fn turn(app: &AppHandle, on: bool) {
    let browser = app.state::<Browser>();
    let out = {
        let mut small = browser.small();
        small.on = on;
        let kept = serde_json::to_vec(&Kept { on }).unwrap_or_default();
        if let Err(error) = history::save(&small.file, &kept) {
            eprintln!("browser: whether films go on in a small window could not be saved: {error}");
        }
        small.out
    };
    if let Some(out) = out.filter(|_| !on) {
        playing::act(app, out, Does::In);
    }
    let labels: Vec<String> = browser.hosts().keys().cloned().collect();
    for label in labels {
        super::tell(app, &label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn small() -> (Small, PathBuf) {
        let folder = std::env::temp_dir().join(format!("intentic-small-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        (Small::load(folder.join("small.json")), folder)
    }

    #[test]
    fn a_tab_is_left_and_looked_at_again_in_its_own_window() {
        let (mut small, folder) = small();
        assert_eq!(small.turned("a", &[1]), (vec![], vec![1]));
        assert_eq!(small.turned("a", &[1, 2]), (vec![], vec![2]));
        assert_eq!(small.turned("b", &[3]), (vec![], vec![3]));
        assert_eq!(small.turned("a", &[4]), (vec![1, 2], vec![4]));
        assert_eq!(small.turned("a", &[4]), (vec![], vec![]));
        small.window_gone("a");
        assert_eq!(small.turned("a", &[1]), (vec![], vec![1]));
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_film_put_away_stays_away_on_that_page_and_none_goes_out_once_it_is_off() {
        let (mut small, folder) = small();
        assert!(small.may(1, "https://a.test/film"));
        small.closed.insert(1, "https://a.test/film".into());
        assert!(!small.may(1, "https://a.test/film") && small.may(1, "https://a.test/next"));
        small.page_gone(1);
        assert!(small.may(1, "https://a.test/film"));
        small.on = false;
        assert!(!small.may(1, "https://a.test/film"));
        std::fs::write(&small.file, r#"{"on":false}"#).unwrap();
        assert!(!Small::load(small.file.clone()).on);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
