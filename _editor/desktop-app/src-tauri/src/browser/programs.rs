//! WINDOWS THAT STAND IN TABS, on Intentic OS's screen (2026-12-26): a program's that a sandbox on this computer runs, This
//! computer itself, and one of the app's on a folder. No page of the browser's can draw another program's window, but the
//! screen can put that window where the page would be (seams.rs `Screen::stands`, shell/programs.rs), so each is a tab as
//! any other: in front it has the place under the strip, or its pane of a split; behind another it is out of sight.
//!
//! What opens by itself never takes the screen from something else: it comes to the front only beside what it is of.
//!
//! An app of a sandbox on this computer is asked for by its page (editor.rs), which goes once its window is there. Asked for
//! side by side with something, that is where the window comes to stand.

use super::tabs::{Drawn, Program, Tab};
use super::{changed, focus_front, moving, screen, Browser, Host};
use crate::seams::Standing;
use tauri::{AppHandle, Manager};

/// A window the screen has, for a tab.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct Window {
    /// The screen's number for it.
    pub window: i64,
    pub program: Program,
    pub title: String,
    /// Whose app it is, by the sandbox's id where the person's list has it.
    pub sandbox: Option<String>,
}

/// Whether a window of `sandbox`'s that opened by itself may come to the front of `host`: something of the same sandbox is
/// there, or a new tab, on which it may well have been asked for. Pure.
fn may_front(host: &Host, sandbox: Option<&str>) -> bool {
    let front = host.tab().and_then(|id| host.tabs.get(id));
    front.is_none_or(|front| {
        front.url.is_empty() || (sandbox.is_some() && front.sandbox.as_deref() == sandbox)
    })
}

/// The page of an app of `sandbox`'s that stands side by side with something in front of `host`: it only waits there for the
/// window. Pure.
fn waiting(host: &Host, sandbox: Option<&str>) -> Option<u32> {
    let front = host.front();
    let is_its = |id: &u32| {
        host.tabs.get(*id).is_some_and(|tab| {
            tab.drawn == Some(Drawn::App) && sandbox.is_some() && tab.sandbox.as_deref() == sandbox
        })
    };
    front
        .iter()
        .copied()
        .find(is_its)
        .filter(|_| front.len() > 1)
}

/// Puts `window` in a tab of `host` numbered `id`, in front where it was `asked` for or may be. Whether it is. Pure.
fn put(host: &mut Host, id: u32, window: &Window, asked: bool) -> bool {
    let tab = Tab {
        sandbox: window.sandbox.clone(),
        ..Tab::standing(id, window.program, window.window, &window.title)
    };
    if let Some(page) = waiting(host, window.sandbox.as_deref()) {
        host.tabs.relieve(page, tab);
        if asked {
            host.tabs.select(id);
        }
        host.stage.turned();
        return host.tab() == Some(id);
    }
    let front = asked || may_front(host, window.sandbox.as_deref());
    let new = host.tab().and_then(|front| host.tabs.get(front));
    let new = new.filter(|new| new.url.is_empty()).map(|new| new.id);
    match (host.tab(), front) {
        (Some(_), true) if new.is_some() => {
            // The new tab it was asked for on is this.
            host.tabs.swap(new.unwrap_or(id), tab);
        }
        (Some(opener), _) => host.tabs.open_from(opener, tab, front),
        (None, _) => host.tabs.open(tab),
    }
    if front {
        host.stage.turned();
    }
    front
}

/// `window` has a tab from now on, on the strip the person is at. In front where they `asked` for it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn opened(app: &AppHandle, window: &Window, asked: bool) {
    let Some(label) = screen::label() else {
        return;
    };
    let front = {
        let browser = app.state::<Browser>();
        let id = browser.id();
        let mut hosts = browser.hosts();
        let is_there = |host: &Host| tab_with(host, window.window).is_some();
        if hosts.values().any(is_there) {
            None
        } else {
            hosts
                .get_mut(&label)
                .map(|host| put(host, id, window, asked))
        }
    };
    match front {
        // Its tab is there: come back to.
        None if asked => select(app, window.window),
        None => {}
        Some(front) => {
            changed(app, &label);
            if front {
                focus_front(app, &label);
            }
        }
    }
}

fn tab_with(host: &Host, window: i64) -> Option<u32> {
    let mut tabs = host.tabs.list().iter();
    tabs.find(|tab| tab.window == Some(window))
        .map(|tab| tab.id)
}

/// The strip `window` stands on, and its tab there.
fn at(app: &AppHandle, window: i64) -> Option<(String, u32)> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let mut there = hosts.iter();
    there.find_map(|(label, host)| Some((label.clone(), tab_with(host, window)?)))
}

/// Every window that stands in a tab, with what it is.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn all(app: &AppHandle) -> Vec<(i64, Program)> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let tabs = hosts.values().flat_map(|host| host.tabs.list());
    tabs.filter_map(|tab| tab.window.zip(tab.program)).collect()
}

/// The tab `window` stands in comes to the front, and its strip with it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn select(app: &AppHandle, window: i64) {
    if let Some((label, id)) = at(app, window) {
        super::act_on(app, &label, super::Act::Select { id });
        moving::raise(app, &label);
    }
}

/// `window` is called `title` now, or is of `sandbox`, which was not known as it opened.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn called(app: &AppHandle, window: i64, title: &str, sandbox: Option<&str>) {
    let Some((label, id)) = at(app, window) else {
        return;
    };
    let is_news = {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        let host = hosts.get_mut(&label);
        host.and_then(|host| host.tabs.get_mut(id))
            .is_some_and(|tab| {
                let was = (tab.title.clone(), tab.sandbox.clone());
                tab.title = Some(title.to_string());
                if let Some(sandbox) = sandbox {
                    tab.sandbox = Some(sandbox.to_string());
                }
                was != (tab.title.clone(), tab.sandbox.clone())
            })
    };
    if is_news {
        super::tell(app, &label);
    }
}

/// `window` is gone, and its tab with it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn gone(app: &AppHandle, window: i64) {
    let Some((label, id)) = at(app, window) else {
        return;
    };
    {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        let Some(host) = hosts.get_mut(&label) else {
            return;
        };
        let was = host.tab();
        host.tabs.close(id);
        if host.tab().is_none() {
            host.tabs.open(Tab::new(browser.id(), ""));
        }
        if host.tab() != was {
            host.stage.turned();
        }
    }
    changed(app, &label);
    focus_front(app, &label);
}

/// The person is in `window`: in a split, the bar is about it from now on.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn has_keys(app: &AppHandle, window: i64) {
    if let Some((_, id)) = at(app, window) {
        super::keys_in_pane(app, id);
    }
}

/// What the screen is to put where on the strip of `label`, of what its stage has for windows.
pub(super) fn laid(
    host: &Host,
    programs: &[(u32, super::stage::Place)],
    width: f64,
) -> Vec<Standing> {
    let standing = |(id, place): &(u32, super::stage::Place)| {
        let window = host.tabs.get(*id)?.window?;
        let place = place.over(width);
        Some(Standing {
            window,
            x: place.x,
            y: place.y,
            width: place.width,
            height: place.height,
        })
    };
    programs.iter().filter_map(standing).collect()
}

#[cfg(test)]
mod tests {
    use super::super::tabs::Side;
    use super::*;

    fn game(sandbox: Option<&str>) -> Window {
        Window {
            window: 41,
            program: Program::App,
            title: "SuperTuxKart".into(),
            sandbox: sandbox.map(str::to_string),
        }
    }

    fn on(url: &str, sandbox: Option<&str>) -> Host {
        let mut host = Host::default();
        host.tabs.open(Tab {
            sandbox: sandbox.map(str::to_string),
            ..Tab::new(1, url)
        });
        host
    }

    #[test]
    fn a_window_that_opens_by_itself_comes_up_beside_its_own_sandbox_alone() {
        let mut host = on("https://app.test/", Some("box-a"));
        assert!(put(&mut host, 2, &game(Some("box-a")), false));
        assert_eq!(host.tab(), Some(2));
        // Over somebody's reading it does not.
        let mut host = on("https://news.test/", None);
        assert!(!put(&mut host, 2, &game(Some("box-a")), false));
        assert!(
            !put(&mut host, 3, &game(None), false),
            "nobody's in particular"
        );
        assert_eq!((host.tab(), host.tabs.list().len()), (Some(1), 3));
        assert!(put(&mut host, 4, &game(None), true), "asked for");
        // A new tab it may have been asked for on is it.
        let mut host = on("", None);
        assert!(put(&mut host, 2, &game(Some("box-a")), false));
        assert_eq!((host.tab(), host.tabs.list().len()), (Some(2), 1));
        assert_eq!(tab_with(&host, 41), Some(2));
    }

    #[test]
    fn an_app_asked_for_side_by_side_has_its_window_there() {
        let app = |id: u32| {
            let its = Some("box-a".to_string());
            Tab::drawn(id, "https://app.test/", Drawn::App, its)
        };
        let mut host = on("https://news.test/", None);
        host.tabs.open(app(2));
        host.tabs.join(2, 1, Side::Right, 90);
        assert!(put(&mut host, 3, &game(Some("box-a")), false));
        assert_eq!((host.tab(), host.front()), (Some(3), vec![1, 3]));
        // Back to reading meanwhile, the person is not taken from it.
        let mut host = on("https://news.test/", None);
        host.tabs.open(app(2));
        host.tabs.join(2, 1, Side::Right, 90);
        host.tabs.select(1);
        assert!(!put(&mut host, 3, &game(Some("box-a")), false));
        assert_eq!((host.tab(), host.front()), (Some(1), vec![1, 3]));
        // One of another sandbox's has nothing waiting there.
        assert!(!put(&mut host, 4, &game(Some("box-b")), false));
        assert_eq!(host.front(), vec![1, 3]);
    }

    #[test]
    fn a_window_is_laid_in_the_pixels_of_the_strips_own_window() {
        let mut host = Host::default();
        host.tabs.open(Tab::standing(1, Program::App, 41, "GIMP"));
        let place = super::super::stage::Place {
            x: 0.0,
            y: 80.0,
            width: 1000.0,
            height: 520.0,
            viewport: 1000.0,
            tall: 600.0,
        };
        let laid = laid(&host, &[(1, place), (9, place)], 2000.0);
        assert_eq!(laid.len(), 1);
        assert_eq!(
            (laid[0].window, laid[0].y, laid[0].width),
            (41, 160.0, 2000.0)
        );
    }
}
