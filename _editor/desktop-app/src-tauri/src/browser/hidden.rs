//! WHAT THE PERSON TOOK OUT OF A SITE'S PAGES BY HAND (2026-12-29): a chat bubble, a banner, whatever no filter list takes for
//! an advert. They point at it (`Pick`), its page says how it is found again (`@intentic/page-looks`, hidden/naming.ts), and it
//! is out of that site's pages from then on, whether or not adverts are let through there.
//!
//! Which site it is of is the tab's to say, never the page's; a page is told of its own site alone, and is heard only while
//! the person points. What is said is a selector, which its page tries before it wears it.

use super::by_site::site_of;
use super::tabs::Tab;
use super::{history, looks, Browser};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// As much of one site, and as long a selector, as a person points at by hand.
const MOST: usize = 300;
const LONGEST: usize = 1000;

/// One thing, as `Gone` of the package has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Gone {
    at: String,
    /// It stood over the page, which could not be scrolled for it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    frees: bool,
}

impl Gone {
    pub fn new(at: String, frees: bool) -> Self {
        Gone { at, frees }
    }
}

type Sites = BTreeMap<String, Vec<Gone>>;

/// The person points at things in this tab.
#[derive(Debug, Clone, PartialEq)]
struct Picking {
    tab: u32,
    site: String,
    private: bool,
    /// How many went, which is as many as can be brought back one by one.
    taken: usize,
}

/// What is asked of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pick {
    /// Begins: a press takes what is under the pointer.
    On,
    /// The same, with what the page's menu was asked for on taken for the first.
    #[serde(skip)]
    Here,
    /// The last thing was a part of what was meant: what is around it goes in its place.
    Wider,
    Undo,
    Done,
    /// All of this site's is there again.
    All,
}

/// What the browser's page shows of it, of the site in front.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Shown {
    /// How many things are out.
    count: usize,
    /// While the person points at them: how many went since they began.
    #[serde(skip_serializing_if = "Option::is_none")]
    picking: Option<usize>,
}

pub struct Hidden {
    file: PathBuf,
    kept: Sites,
    /// What went in a private window: written nowhere, and gone with the last of them.
    private: Sites,
    picking: Option<Picking>,
}

impl Hidden {
    pub fn load(file: PathBuf) -> Self {
        let kept = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Hidden {
            file,
            kept,
            private: Sites::default(),
            picking: None,
        }
    }

    /// What is out of `site`'s pages in a window of this kind.
    fn of(&self, site: &str, private: bool) -> Vec<Gone> {
        let own = private.then(|| self.private.get(site)).flatten();
        let both = self.kept.get(site).into_iter().chain(own);
        both.flatten().cloned().collect()
    }

    pub fn shown(&self, tab: &Tab, private: bool) -> Option<Shown> {
        let site = site_of(&tab.url)?;
        let picking = self.picking.as_ref().filter(|now| now.tab == tab.id);
        Some(Shown {
            count: self.of(&site, private).len(),
            picking: picking.map(|now| now.taken),
        })
    }

    fn sites(&mut self, private: bool) -> &mut Sites {
        if private {
            &mut self.private
        } else {
            &mut self.kept
        }
    }

    /// Tab `id`'s person pointed at `gone`, which goes, `instead` of the last one where it says so. The site whose pages are
    /// others now.
    fn take(&mut self, id: u32, gone: Gone, instead: bool) -> Option<(String, bool)> {
        let picking = self.picking.as_mut().filter(|now| now.tab == id)?;
        let is_one = !gone.at.trim().is_empty() && gone.at.len() <= LONGEST;
        let is_instead = instead && picking.taken > 0;
        if !is_one || (instead && !is_instead) {
            return None;
        }
        let (site, private) = (picking.site.clone(), picking.private);
        let list = self.sites(private).entry(site.clone()).or_default();
        if is_instead {
            list.pop();
        }
        if list.contains(&gone) || list.len() >= MOST {
            return None;
        }
        list.push(gone);
        if let Some(picking) = self.picking.as_mut().filter(|_| !is_instead) {
            picking.taken += 1;
        }
        Some((site, private))
    }

    /// The last thing that went since they began is there again.
    fn undo(&mut self, id: u32) -> Option<(String, bool)> {
        let picking = self.picking.as_mut().filter(|now| now.tab == id)?;
        picking.taken = picking.taken.checked_sub(1)?;
        let (site, private) = (picking.site.clone(), picking.private);
        let sites = self.sites(private);
        let list = sites.get_mut(&site)?;
        list.pop();
        if list.is_empty() {
            sites.remove(&site);
        }
        Some((site, private))
    }

    /// Nothing is out of `site`'s pages any more; from a private window, none of what went anywhere.
    fn forget(&mut self, site: &str, private: bool) {
        self.kept.remove(site);
        if private {
            self.private.remove(site);
        }
        if let Some(picking) = self.picking.as_mut().filter(|now| now.site == site) {
            picking.taken = 0;
        }
    }

    fn save(&self) -> Result<(), String> {
        let bytes = serde_json::to_vec(&self.kept).map_err(|error| error.to_string())?;
        history::save(&self.file, &bytes).map_err(|error| error.to_string())
    }

    /// Tab `id` is on `site` now, or on none: whoever points goes on where they do so on another page of the same site.
    fn goes_on(&mut self, id: u32, site: Option<&str>) -> bool {
        let its = self.picking.as_ref().filter(|now| now.tab == id);
        let goes_on = its.map(|now| Some(now.site.as_str()) == site);
        if goes_on == Some(false) {
            self.picking = None;
        }
        goes_on == Some(true)
    }

    /// The last private window closed.
    pub fn private_gone(&mut self) {
        self.private.clear();
        self.picking = self.picking.take().filter(|now| !now.private);
    }

    pub fn page_gone(&mut self, id: u32) {
        self.goes_on(id, None);
    }
}

/// The site tab `id` is on, and whether that is in a private window.
fn site_in(app: &AppHandle, id: u32) -> Option<(String, bool)> {
    let browser = app.state::<Browser>();
    let front = browser.with_host_of(id, |_, host| {
        let tab = host.tabs.get(id).filter(|tab| tab.is_site())?;
        Some((site_of(&tab.url)?, host.private.is_some()))
    });
    front.flatten()
}

fn say(app: &AppHandle, id: u32, how: &str) {
    looks::say_to(
        app,
        id,
        format!("globalThis.intenticLooksPick?.({});", json!(how)),
    );
}

/// Does `what`, asked for at tab `id`.
pub fn pick(app: &AppHandle, id: u32, what: Pick) {
    let Some((site, private)) = site_in(app, id) else {
        return;
    };
    let browser = app.state::<Browser>();
    let was = browser.hidden().picking.as_ref().map(|now| now.tab);
    let changed = match what {
        Pick::On | Pick::Here => {
            if let Some(other) = was.filter(|was| *was != id) {
                say(app, other, "off");
            }
            browser.hidden().picking = Some(Picking {
                tab: id,
                site,
                private,
                taken: 0,
            });
            say(app, id, if what == Pick::Here { "here" } else { "on" });
            None
        }
        Pick::Wider => return say(app, id, "wider"),
        Pick::Undo => browser.hidden().undo(id),
        Pick::Done => {
            say(app, id, "off");
            browser.hidden().page_gone(id);
            None
        }
        Pick::All => {
            browser.hidden().forget(&site, private);
            Some((site, private))
        }
    };
    if let Some((site, private)) = changed {
        retell(app, &site, private);
    }
    super::tell_of(app, id);
}

/// Tab `id`'s page says what the person pointed at.
pub(super) fn pointed(app: &AppHandle, id: u32, gone: Gone, instead: bool) {
    let taken = app.state::<Browser>().hidden().take(id, gone, instead);
    if let Some((site, private)) = taken {
        retell(app, &site, private);
        super::tell_of(app, id);
    }
}

/// They pressed Escape there.
pub(super) fn over(app: &AppHandle, id: u32) {
    app.state::<Browser>().hidden().page_gone(id);
    super::tell_of(app, id);
}

/// Every page of `site`'s has what is out of it now, and what is kept is written.
fn retell(app: &AppHandle, site: &str, private: bool) {
    let browser = app.state::<Browser>();
    if !private {
        if let Err(error) = browser.hidden().save() {
            eprintln!("browser: what is hidden by hand could not be saved: {error}");
        }
    }
    let its: Vec<(u32, bool)> = browser
        .hosts()
        .values()
        .flat_map(|host| {
            let is_private = host.private.is_some();
            let tabs = host.tabs.list().iter().filter(|tab| tab.is_site());
            tabs.map(move |tab| (tab.id, tab.url.clone(), is_private))
                .collect::<Vec<_>>()
        })
        .filter(|(_, url, _)| site_of(url).as_deref() == Some(site))
        .map(|(id, _, is_private)| (id, is_private))
        .collect();
    for (id, is_private) in its {
        let gone = browser.hidden().of(site, is_private);
        looks::say_to(
            app,
            id,
            format!("globalThis.intenticLooksHides?.({});", json!(gone)),
        );
    }
}

/// A page may ask before its tab is known to be on it.
const LATE: Duration = Duration::from_millis(150);

/// What the page tab `id` has begun, at `address`, is told as it asks: what is out of it, and whether the person points at
/// more. None where it is of another site than its tab.
pub(super) async fn begins(app: &AppHandle, id: u32, address: &str) -> Option<String> {
    let asks = site_of(address)?;
    let mut on = site_in(app, id);
    if on.as_ref().map(|(site, _)| site) != Some(&asks) {
        tokio::time::sleep(LATE).await;
        on = site_in(app, id);
    }
    let (site, private) = on.filter(|(site, _)| *site == asks)?;
    let browser = app.state::<Browser>();
    let mut hidden = browser.hidden();
    let was = hidden.picking.is_some();
    let picks = hidden.goes_on(id, Some(&site));
    let gone = hidden.of(&site, private);
    let ended = was && hidden.picking.is_none();
    drop(hidden);
    if ended {
        super::tell_of(app, id);
    }
    Some(json!({ "gone": gone, "picks": picks }).to_string())
}

/// Whether things can be pointed at in tab `id`'s page.
pub fn can(app: &AppHandle, id: u32) -> bool {
    site_in(app, id).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hidden() -> (Hidden, PathBuf) {
        let folder = std::env::temp_dir().join(format!("intentic-hidden-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        (Hidden::load(folder.join("hidden.json")), folder)
    }

    fn points(hidden: &mut Hidden, tab: u32, site: &str, private: bool) {
        hidden.picking = Some(Picking {
            tab,
            site: site.into(),
            private,
            taken: 0,
        });
    }

    fn at(name: &str) -> Gone {
        Gone::new(name.into(), false)
    }

    fn names(hidden: &Hidden, site: &str, private: bool) -> Vec<String> {
        let gone = hidden.of(site, private).into_iter();
        gone.map(|gone| gone.at).collect()
    }

    #[test]
    fn what_is_pointed_at_goes_and_comes_back_one_by_one() {
        let (mut hidden, folder) = hidden();
        assert_eq!(hidden.take(3, at("#chat"), false), None, "nobody points");
        points(&mut hidden, 3, "a.test", false);
        assert_eq!(hidden.take(4, at("#chat"), false), None, "another tab's");
        assert!(hidden.take(3, at("#chat"), false).is_some());
        assert!(hidden.take(3, at("#chat"), false).is_none(), "twice");
        assert!(hidden.take(3, at("b"), false).is_some());
        assert!(hidden.take(3, at("p > b"), true).is_some());
        assert_eq!(names(&hidden, "a.test", false), ["#chat", "p > b"]);
        assert!(hidden.take(3, at(" "), false).is_none());
        assert!(hidden.take(3, at(&"a".repeat(1001)), false).is_none());
        hidden.save().unwrap();
        let again = Hidden::load(folder.join("hidden.json"));
        assert_eq!(names(&again, "a.test", false), ["#chat", "p > b"]);
        assert!(hidden.undo(3).is_some() && hidden.undo(3).is_some());
        assert!(hidden.undo(3).is_none(), "nothing more went this time");
        assert_eq!(serde_json::to_string(&hidden.kept).unwrap(), "{}");
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn what_went_before_is_not_undone_one_by_one_but_all_of_it_can_come_back() {
        let (mut hidden, folder) = hidden();
        points(&mut hidden, 3, "a.test", false);
        hidden.take(3, at("#old"), false);
        points(&mut hidden, 3, "a.test", false);
        assert!(hidden.take(3, at("#x"), true).is_none(), "in place of none");
        assert!(hidden.undo(3).is_none());
        hidden.forget("a.test", false);
        assert_eq!(names(&hidden, "a.test", false), Vec::<String>::new());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_private_window_has_its_own_beside_what_is_kept_and_leaves_nothing() {
        let (mut hidden, folder) = hidden();
        points(&mut hidden, 3, "a.test", false);
        hidden.take(3, at("#kept"), false);
        points(&mut hidden, 5, "a.test", true);
        hidden.take(5, at("#secret"), false);
        assert_eq!(names(&hidden, "a.test", true), ["#kept", "#secret"]);
        assert_eq!(names(&hidden, "a.test", false), ["#kept"]);
        hidden.save().unwrap();
        let file = std::fs::read_to_string(folder.join("hidden.json")).unwrap();
        assert!(!file.contains("secret"));
        hidden.private_gone();
        assert_eq!(names(&hidden, "a.test", true), ["#kept"]);
        assert_eq!(hidden.picking, None);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn whoever_points_goes_on_within_the_site_alone() {
        let (mut hidden, folder) = hidden();
        points(&mut hidden, 3, "a.test", false);
        assert!(hidden.goes_on(3, Some("a.test")));
        assert!(!hidden.goes_on(4, Some("a.test")));
        let tab = Tab::new(3, "https://a.test/b");
        assert_eq!(hidden.shown(&tab, false).unwrap().picking, Some(0));
        assert!(!hidden.goes_on(3, Some("b.test")));
        assert_eq!(hidden.shown(&tab, false).unwrap(), Shown::default());
        assert_eq!(hidden.shown(&Tab::new(3, "file:///a.pdf"), false), None);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
