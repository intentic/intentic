//! WHAT A SITE MAY USE OF THIS COMPUTER (2026-12-22): the camera, the microphone, where it is, notifications, reading the
//! clipboard. A page asks its engine, the engine asks here, and the person answers in a row under the address bar
//! (the web's PageAsking.vue). One place for both engines: WebKitGTK refuses what nobody answers, and WebView2 has a
//! question of its own whose answer nothing could show or take back.
//!
//! A yes or a no is kept for the site, by its origin, and shown behind the padlock. "This time" lasts until the tab
//! leaves the site. The screen is asked for each time, and what sees it says so for as long (engine/sharing.rs). A private window keeps its answers until it closes, and hears none of the others'.
//! So is a site in another account of the person's another site (accounts.rs `site`): it asks there for itself.

use super::address::origin;
use super::{accounts, Browser, Host};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Named as a sandbox's browser names them (the contract's `BrowserPermission`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Permission {
    Notifications,
    Geolocation,
    ClipboardRead,
    Camera,
    Microphone,
    /// What is on the screen, whatever that is: asked each time, and never kept. Only our own engine asks here; WebView2
    /// has a picker of its own.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    Screen,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Setting {
    Allow,
    Block,
}

/// The person's answer to one ask.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Reply {
    Allow,
    /// Until the tab leaves the site.
    Once,
    Block,
}

/// One page's ask, waiting on the person.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Asking {
    pub id: u32,
    #[serde(skip)]
    pub tab: u32,
    /// The site asking, by its origin.
    pub site: String,
    pub permissions: Vec<Permission>,
}

type Site = BTreeMap<Permission, Setting>;

/// What was decided for good, by site.
#[derive(Debug, Clone, Default)]
pub struct Permissions {
    /// None for a private window's, which are written nowhere.
    file: Option<PathBuf>,
    sites: BTreeMap<String, Site>,
}

impl Permissions {
    /// What is in `file`. One that cannot be read has decided nothing: asked again is the safe way to be wrong.
    pub fn load(file: PathBuf) -> Self {
        let sites = read(&file).unwrap_or_default();
        Permissions {
            file: Some(file),
            sites,
        }
    }

    pub fn setting(&self, site: &str, permission: Permission) -> Option<Setting> {
        self.sites.get(site)?.get(&permission).copied()
    }

    /// The sites that may show notifications and those that may not, as an engine is told them when it starts: as the person
    /// usually has them, which is all it tells apart.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub fn with(&self, permission: Permission, setting: Setting) -> Vec<String> {
        self.sites
            .iter()
            .filter(|(site, _)| accounts::parts(site).1.is_none())
            .filter(|(_, site)| site.get(&permission) == Some(&setting))
            .map(|(site, _)| site.clone())
            .collect()
    }

    /// Decides for good, on disk before it holds here; no setting is asked again next time.
    pub fn set(
        &mut self,
        site: &str,
        permission: Permission,
        setting: Option<Setting>,
    ) -> Result<(), String> {
        let mut next = self.sites.clone();
        let held = next.entry(site.to_string()).or_default();
        match setting {
            Some(setting) => held.insert(permission, setting),
            None => held.remove(&permission),
        };
        next.retain(|_, site| !site.is_empty());
        self.keep(next)
    }

    /// Forgets everything decided for `site`.
    pub fn clear(&mut self, site: &str) -> Result<(), String> {
        let mut next = self.sites.clone();
        next.remove(site);
        self.keep(next)
    }

    /// Forgets everything decided in account `id`, which was taken away.
    pub fn forget(&mut self, id: u32) -> Result<(), String> {
        let mut next = self.sites.clone();
        next.retain(|site, _| accounts::parts(site).1 != Some(id));
        self.keep(next)
    }

    fn keep(&mut self, next: BTreeMap<String, Site>) -> Result<(), String> {
        if let Some(file) = &self.file {
            let bytes = serde_json::to_vec(&next).map_err(|error| error.to_string())?;
            super::history::save(file, &bytes)
                .map_err(|error| format!("That could not be saved: {error}"))?;
        }
        self.sites = next;
        Ok(())
    }
}

fn read(file: &Path) -> Option<BTreeMap<String, Site>> {
    serde_json::from_slice(&std::fs::read(file).ok()?).ok()
}

/// The engine's own ask, answered once.
pub type Answer = Box<dyn FnOnce(bool)>;

thread_local! {
    /// The asks waiting on the person, by id: an engine's own objects, which only the main thread may touch.
    static WAITING: RefCell<HashMap<u32, Answer>> = RefCell::default();
}

/// What is asked and what was said for this visit alone.
#[derive(Debug, Default)]
pub struct Asks {
    waiting: Vec<Asking>,
    /// Allowed until the tab leaves the site.
    once: Vec<(u32, String, Permission)>,
}

impl Asks {
    /// The one a tab has waited on longest: one question at a time.
    pub fn of(&self, tab: u32) -> Option<&Asking> {
        self.waiting.iter().find(|ask| ask.tab == tab)
    }

    /// Takes away what `tab` was asking, and allowed for one visit, on any site but `site`.
    fn leave(&mut self, tab: u32, site: Option<&str>) -> Vec<u32> {
        let gone = |of: u32, on: &str| of == tab && Some(on) != site;
        self.once.retain(|(of, on, _)| !gone(*of, on));
        let left = self
            .waiting
            .iter()
            .filter(|ask| gone(ask.tab, &ask.site))
            .map(|ask| ask.id)
            .collect();
        self.waiting.retain(|ask| !gone(ask.tab, &ask.site));
        left
    }
}

/// What stands for `site` in the window `tab` is in: a private one has decisions of its own, gone with it.
fn standing(browser: &Browser, tab: u32, site: &str, wanted: &[Permission]) -> Option<bool> {
    let kept = |permissions: &Permissions, site: &str| -> Vec<Option<Setting>> {
        wanted
            .iter()
            .map(|one| permissions.setting(site, *one))
            .collect()
    };
    let (own, account) = browser
        .with_host_of(tab, |_, host| {
            let own = host.private.as_ref().map(|own| kept(own, site));
            (own, account_of(host, tab))
        })
        .unwrap_or_default();
    let settings =
        own.unwrap_or_else(|| kept(&browser.permissions(), &accounts::site(site, account)));
    let asks = browser.asks();
    let once = |one: &Permission| {
        asks.once
            .iter()
            .any(|(of, on, what)| *of == tab && on == site && what == one)
    };
    decided(
        settings
            .into_iter()
            .zip(wanted)
            .map(|(setting, one)| setting.or_else(|| once(one).then_some(Setting::Allow))),
    )
}

/// Whether `tab`'s page may use any of `of` already, asking nobody.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn any_allowed(app: &AppHandle, tab: u32, page: &str, of: &[Permission]) -> bool {
    let browser = app.state::<Browser>();
    origin(page).is_some_and(|site| {
        of.iter()
            .any(|one| standing(&browser, tab, &site, &[*one]) == Some(true))
    })
}

/// A page of `tab`'s asks for `wanted`, standing at `page`: answered as decided, or once the person says. On the main
/// thread.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub fn asked(app: &AppHandle, tab: u32, page: &str, wanted: Vec<Permission>, answer: Answer) {
    let browser = app.state::<Browser>();
    let Some(site) = origin(page).filter(|_| !wanted.is_empty()) else {
        return answer(false);
    };
    if let Some(allowed) = standing(&browser, tab, &site, &wanted) {
        return answer(allowed);
    }
    let Some(label) = browser.with_host_of(tab, |label, _| label.to_string()) else {
        // A window the engine opened for a page (a sign-in) has no address bar to ask under.
        return answer(false);
    };
    let id = browser.id();
    WAITING.with_borrow_mut(|waiting| waiting.insert(id, answer));
    browser.asks().waiting.push(Asking {
        id,
        tab,
        site,
        permissions: wanted,
    });
    super::tell(app, &label);
}

fn answer_all(app: &AppHandle, answers: Vec<(u32, bool)>) {
    if answers.is_empty() {
        return;
    }
    let _ = app.run_on_main_thread(move || {
        for (id, allowed) in answers {
            // Out of the map before it is called: an engine may ask the next thing from inside it.
            if let Some(answer) = WAITING.with_borrow_mut(|waiting| waiting.remove(&id)) {
                answer(allowed);
            }
        }
    });
}

/// The person answered `id`, an ask of a tab of `label`'s.
pub fn reply(app: &AppHandle, label: &str, id: u32, reply: Reply) -> Result<(), String> {
    let browser = app.state::<Browser>();
    let ask = browser
        .asks()
        .waiting
        .iter()
        .find(|ask| ask.id == id)
        .cloned();
    let Some(ask) =
        ask.filter(|ask| browser.with_host_of(ask.tab, |held, _| held == label) == Some(true))
    else {
        // It left with its page.
        return Ok(());
    };
    if ask.permissions.contains(&Permission::Screen) {
        browser.asks().waiting.retain(|waits| waits.id != id);
        answer_all(app, vec![(id, reply != Reply::Block)]);
        super::tell(app, label);
        return Ok(());
    }
    for permission in &ask.permissions {
        match reply {
            Reply::Once => {
                browser
                    .asks()
                    .once
                    .push((ask.tab, ask.site.clone(), *permission));
            }
            Reply::Allow => decide(app, ask.tab, &ask.site, *permission, Some(Setting::Allow))?,
            Reply::Block => decide(app, ask.tab, &ask.site, *permission, Some(Setting::Block))?,
        }
    }
    settle(app);
    super::tell(app, label);
    Ok(())
}

/// Answers every ask what is decided now covers.
fn settle(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let waiting = browser.asks().waiting.clone();
    let answers: Vec<(u32, bool)> = waiting
        .iter()
        .filter_map(|ask| {
            standing(&browser, ask.tab, &ask.site, &ask.permissions).map(|yes| (ask.id, yes))
        })
        .collect();
    browser
        .asks()
        .waiting
        .retain(|ask| !answers.iter().any(|(id, _)| *id == ask.id));
    answer_all(app, answers);
}

/// The account `tab` is signed in with.
fn account_of(host: &Host, tab: u32) -> Option<u32> {
    host.tabs.get(tab)?.account
}

/// Changes what was decided where `tab` is: its private window's own, or what is kept, by what a site is called there.
fn change(
    app: &AppHandle,
    tab: u32,
    site: &str,
    make: impl Fn(&mut Permissions, &str) -> Result<(), String>,
) -> Result<(), String> {
    let browser = app.state::<Browser>();
    let own = browser.with_host_of(tab, |_, host| match host.private.as_mut() {
        Some(own) => Ok(make(own, site)),
        None => Err(account_of(host, tab)),
    });
    match own.unwrap_or(Err(None)) {
        Ok(made) => made,
        Err(account) => make(&mut browser.permissions(), &accounts::site(site, account)),
    }
}

fn decide(
    app: &AppHandle,
    tab: u32,
    site: &str,
    permission: Permission,
    setting: Option<Setting>,
) -> Result<(), String> {
    change(app, tab, site, |held, site| {
        held.set(site, permission, setting)
    })
}

/// Decided behind the padlock of `tab`, in `label` at `page`; none asks again next time.
pub fn set(
    app: &AppHandle,
    label: &str,
    (tab, page): (u32, &str),
    permission: Permission,
    setting: Option<Setting>,
) -> Result<(), String> {
    let site = origin(page).ok_or("That is not a web page.")?;
    // Taken back, it is taken back for this visit too.
    if setting != Some(Setting::Allow) {
        app.state::<Browser>()
            .asks()
            .once
            .retain(|(_, on, what)| !(*on == site && *what == permission));
    }
    decide(app, tab, &site, permission, setting)?;
    settle(app);
    super::tell(app, label);
    Ok(())
}

/// One thing a site may ask for here, and what was decided about it; asked each time with no setting.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Decided {
    permission: Permission,
    setting: Option<Setting>,
}

/// What this system's engine asks about: WebKitGTK gives no page the clipboard unasked, and has no question for it.
const KINDS: &[Permission] = &[
    Permission::Notifications,
    Permission::Geolocation,
    Permission::Camera,
    Permission::Microphone,
    #[cfg(not(target_os = "linux"))]
    Permission::ClipboardRead,
];

/// What is decided for the site of `page`, where `tab` has it.
pub fn of(app: &AppHandle, tab: u32, page: &str) -> Vec<Decided> {
    let browser = app.state::<Browser>();
    let site = origin(page).unwrap_or_default();
    KINDS
        .iter()
        .map(|permission| {
            let read = |held: &Permissions, site: &str| held.setting(site, *permission);
            let (own, account) = browser
                .with_host_of(tab, |_, host| {
                    let own = host.private.as_ref().map(|own| read(own, &site));
                    (own, account_of(host, tab))
                })
                .unwrap_or_default();
            let site = accounts::site(&site, account);
            Decided {
                permission: *permission,
                setting: own.unwrap_or_else(|| read(&browser.permissions(), &site)),
            }
        })
        .collect()
}

/// Forgets everything decided for `site`, where `tab` has it.
pub fn clear(app: &AppHandle, tab: u32, site: &str) -> Result<(), String> {
    let browser = app.state::<Browser>();
    browser.asks().once.retain(|(_, on, _)| on != site);
    change(app, tab, site, Permissions::clear)
}

/// `tab` stands at `page` now, or is gone: what it was asking elsewhere is refused.
pub fn moved(app: &AppHandle, tab: u32, page: Option<&str>) {
    let site = page.and_then(origin);
    let left = app.state::<Browser>().asks().leave(tab, site.as_deref());
    answer_all(app, left.into_iter().map(|id| (id, false)).collect());
}

/// What was decided already for everything one ask wants: no where any of it is blocked, yes where all of it is allowed,
/// and the person's to say otherwise. Pure.
pub fn decided(settings: impl IntoIterator<Item = Option<Setting>>) -> Option<bool> {
    let mut open = false;
    for setting in settings {
        match setting {
            Some(Setting::Block) => return Some(false),
            Some(Setting::Allow) => {}
            None => open = true,
        }
    }
    (!open).then_some(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_no_refuses_all_of_an_ask_and_only_every_yes_allows_it() {
        use Setting::{Allow, Block};
        assert_eq!(decided([Some(Allow), Some(Allow)]), Some(true));
        assert_eq!(decided([Some(Allow), None]), None);
        assert_eq!(decided([None, Some(Block)]), Some(false));
    }

    #[test]
    fn a_decision_is_kept_for_its_site_and_taken_back() {
        let folder = std::env::temp_dir().join(format!("intentic-permits-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("permissions.json");
        let mut kept = Permissions::load(file.clone());
        kept.set(
            "https://meet.test",
            Permission::Camera,
            Some(Setting::Allow),
        )
        .unwrap();
        kept.set(
            "https://news.test",
            Permission::Notifications,
            Some(Setting::Block),
        )
        .unwrap();
        let mut again = Permissions::load(file);
        assert_eq!(
            again.setting("https://meet.test", Permission::Camera),
            Some(Setting::Allow)
        );
        assert_eq!(
            again.setting("https://meet.test", Permission::Microphone),
            None
        );
        assert_eq!(
            again.with(Permission::Notifications, Setting::Block),
            vec!["https://news.test"]
        );
        again
            .set("https://meet.test", Permission::Camera, None)
            .unwrap();
        again.clear("https://news.test").unwrap();
        assert!(again.sites.is_empty());
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_yes_in_one_account_is_none_in_another_and_goes_with_it() {
        let mut kept = Permissions::default();
        let github = "https://github.com";
        let [work, shop] = [1, 2].map(|id| accounts::site(github, Some(id)));
        let mut allow = |site: &str| {
            kept.set(site, Permission::Notifications, Some(Setting::Allow))
                .unwrap();
        };
        allow(&work);
        allow(&shop);
        assert_eq!(kept.setting(github, Permission::Notifications), None);
        assert_eq!(
            kept.with(Permission::Notifications, Setting::Allow),
            Vec::<String>::new()
        );
        kept.forget(1).unwrap();
        assert_eq!(kept.setting(&work, Permission::Notifications), None);
        assert!(kept.setting(&shop, Permission::Notifications).is_some());
    }

    #[test]
    fn a_tab_that_leaves_a_site_takes_its_asks_and_its_one_visit_with_it() {
        let ask = |id: u32, tab: u32, site: &str| Asking {
            id,
            tab,
            site: site.into(),
            permissions: vec![Permission::Camera],
        };
        let mut asks = Asks {
            waiting: vec![
                ask(1, 7, "https://meet.test"),
                ask(2, 7, "https://meet.test"),
                ask(3, 8, "https://meet.test"),
            ],
            once: vec![(7, "https://meet.test".into(), Permission::Microphone)],
        };
        assert_eq!(asks.of(7).map(|ask| ask.id), Some(1));
        // Another page of the same site changes nothing.
        assert!(asks.leave(7, Some("https://meet.test")).is_empty());
        assert_eq!(asks.once.len(), 1);
        assert_eq!(asks.leave(7, Some("https://news.test")), vec![1, 2]);
        assert!(asks.once.is_empty() && asks.of(7).is_none());
        assert_eq!(asks.leave(8, None), vec![3]);
    }

    #[test]
    fn permissions_are_named_as_a_sandboxes_browser_names_them() {
        assert_eq!(
            serde_json::to_value([Permission::ClipboardRead, Permission::Camera]).unwrap(),
            serde_json::json!(["clipboard-read", "camera"])
        );
    }
}
