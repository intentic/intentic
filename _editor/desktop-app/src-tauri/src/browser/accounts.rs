//! THE PERSON'S OTHER ACCOUNTS (2026-12-29). A site they are signed in to twice, at work and at home say, is open with
//! both at once: a tab may have cookies and storage of its own, under a name the person gives. What opens from such a tab
//! stays with that account; the history, the downloads, the passwords and the ad blocker are the person's, and the same in
//! all of them.
//!
//! What a site was allowed is not: a yes to the camera, or to an agent, is a yes in one account ([`site`]). An account the
//! person takes away takes its tabs along, and all its sites kept leaves the disk.
//!
//! Our own engine alone offers it: it reads an account's profile with the first page of it and lets go of it with the last.
//! A tab of one that comes back while the system's engine draws has a folder of its own there too, so its page is signed in
//! as nobody and never as the person is elsewhere.

use super::session::KeptTab;
use super::tabs::Tab;
use super::view::{self, View};
use super::{agent_access, do_act, history, refused, save_soon, tell, Act, Browser};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Said to the page that draws the browser: an account is to be named, for a page to open with.
const NAME_EVENT: &str = "browser://account";

/// Where a page of a site is to be with no other account, said by a number, and none of them has it.
pub const USUAL: u32 = 0;

/// The longest name: it stands in the address bar.
const LONGEST: usize = 24;

/// How many colours the page that draws them has.
const COLOURS: u8 = 6;

/// A folder of an account's begins with this in the engine's home (browser-engine, window/src/profiles.rs).
const FOLDER: &str = "account-";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Account {
    /// Never another's again: its folder, and what sites were allowed in it, go by this.
    pub id: u32,
    pub name: String,
    /// Which of the page's colours is its.
    colour: u8,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Written {
    next: u32,
    accounts: Vec<Account>,
}

impl Written {
    /// Without the list of them: each one that something is there of still is one, and only what it was called is gone.
    fn found(ids: BTreeSet<u32>, is_lost: bool) -> Self {
        // Those of an engine in a container are out of sight, so the next one begins where none can have come yet.
        let since = u32::try_from(super::now() / 1000).unwrap_or_default();
        let last = ids.last().copied().unwrap_or_default();
        let is_first = ids.is_empty() && !is_lost;
        let accounts = ids.into_iter().zip((0..COLOURS).cycle());
        Written {
            next: if is_first { 1 } else { last.max(since) + 1 },
            accounts: accounts
                .map(|(id, colour)| Account {
                    id,
                    name: format!("Account {id}"),
                    colour,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Default)]
pub struct Accounts {
    file: PathBuf,
    held: Written,
}

impl Accounts {
    /// What is in `file`, for a browser whose own profile is at `profile` and that has tabs of `used`. What is on the disk of
    /// an account that is not there any more goes: its engine may have been writing it still as it was taken away.
    pub fn load(file: PathBuf, profile: &Path, used: impl IntoIterator<Item = u32>) -> Self {
        let mut is_lost = false;
        let read: Option<Written> = history::read_or(&file, |_| is_lost = true);
        let folders = on_disk(profile);
        let Some(held) = read else {
            let ids = folders.iter().map(|(id, _)| *id).chain(used);
            let mut accounts = Accounts {
                file,
                held: Written::found(ids.filter(|id| *id != USUAL).collect(), is_lost),
            };
            if is_lost {
                // The next start is to know that too.
                if let Err(error) = accounts.keep(accounts.held.clone()) {
                    eprintln!("intentic: where the browser's accounts go on: {error}");
                }
            }
            return accounts;
        };
        let accounts = Accounts { file, held };
        let left = folders.into_iter().filter(|(id, _)| !accounts.knows(*id));
        clear(left.map(|(_, folder)| folder).collect());
        accounts
    }

    pub fn list(&self) -> &[Account] {
        &self.held.accounts
    }

    pub fn knows(&self, id: u32) -> bool {
        self.get(id).is_some()
    }

    pub fn get(&self, id: u32) -> Option<&Account> {
        self.held.accounts.iter().find(|account| account.id == id)
    }

    /// The account a page is to open with, said by its number: none for the usual one, and an error for one that is not
    /// there any more, which nothing opens with, least of all as the person usually is.
    pub fn chosen(&self, id: u32) -> Result<Option<u32>, ()> {
        match id {
            USUAL => Ok(None),
            id if self.knows(id) => Ok(Some(id)),
            _ => Err(()),
        }
    }

    /// Those beside `own`, each by its name, the usual one first and without.
    pub fn beside(&self, own: Option<u32>) -> Vec<(u32, Option<String>)> {
        let others = self.list().iter().filter(|held| Some(held.id) != own);
        let others = others.map(|held| (held.id, Some(held.name.clone())));
        let usual = own.map(|_| (USUAL, None));
        usual.into_iter().chain(others).collect()
    }

    /// The account of that name, however it is written.
    pub fn named(&self, name: &str) -> Option<u32> {
        let name = name.trim().to_lowercase();
        let its = |account: &&Account| account.name.to_lowercase() == name;
        self.held.accounts.iter().find(its).map(|its| its.id)
    }

    fn add(&mut self, name: &str) -> Result<u32, String> {
        let name = self.free(name, None)?;
        let mut next = self.held.clone();
        let id = next.next.max(USUAL + 1);
        let used = |colour: &u8| {
            let its = next.accounts.iter().filter(|held| held.colour == *colour);
            its.count()
        };
        // The one the fewest have, and of those the first.
        let colour = (0..COLOURS).min_by_key(used).unwrap_or_default();
        next.next = id + 1;
        next.accounts.push(Account { id, name, colour });
        self.keep(next)?;
        Ok(id)
    }

    fn rename(&mut self, id: u32, name: &str) -> Result<(), String> {
        let name = self.free(name, Some(id))?;
        let mut next = self.held.clone();
        let its = next.accounts.iter_mut().find(|account| account.id == id);
        its.ok_or("That account is not here any more.")?.name = name;
        self.keep(next)
    }

    fn remove(&mut self, id: u32) -> Result<(), String> {
        let mut next = self.held.clone();
        next.accounts.retain(|account| account.id != id);
        self.keep(next)
    }

    /// `name` as it is kept, where no account but `of` has it.
    fn free(&self, name: &str, of: Option<u32>) -> Result<String, String> {
        let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
        if name.is_empty() || name.chars().count() > LONGEST {
            return Err(format!("An account's name has 1 to {LONGEST} letters."));
        }
        match self.named(&name) {
            Some(id) if Some(id) != of => {
                Err(format!("There is an account called {name} already."))
            }
            _ => Ok(name),
        }
    }

    fn keep(&mut self, next: Written) -> Result<(), String> {
        let bytes = serde_json::to_vec(&next).map_err(|error| error.to_string())?;
        history::save(&self.file, &bytes)
            .map_err(|error| format!("That could not be saved: {error}"))?;
        self.held = next;
        Ok(())
    }
}

/* WHERE THEIR SITES KEEP THINGS. */

/// The folder of account `id` with the system's engine, beside the browser's own at `profile`. Pure.
pub fn folder(profile: &Path, id: u32) -> PathBuf {
    profile.with_file_name(format!("{}{id}", beside(profile)))
}

/// What the name of such a folder begins with. Pure.
fn beside(profile: &Path) -> String {
    let name = profile.file_name().unwrap_or_default().to_string_lossy();
    format!("{name}-{FOLDER}")
}

/// Every folder of an account's there is, with either engine, and whose.
fn on_disk(profile: &Path) -> Vec<(u32, PathBuf)> {
    let places = [
        (profile.with_file_name(""), beside(profile)),
        #[cfg(target_os = "linux")]
        (super::engine::beside(profile), FOLDER.to_string()),
    ];
    let mut found = Vec::new();
    for (place, begins) in places {
        let Ok(entries) = std::fs::read_dir(place) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let id = name.to_str().and_then(|name| name.strip_prefix(&begins));
            if let Some(id) = id.and_then(|id| id.parse().ok()) {
                found.push((id, entry.path()));
            }
        }
    }
    found
}

/// Deletes `folders`, off this thread: a site may have kept a great many files.
fn clear(folders: Vec<PathBuf>) {
    if folders.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        for folder in folders {
            if let Err(error) = std::fs::remove_dir_all(&folder) {
                eprintln!("intentic: {} stays for now: {error}", folder.display());
            }
        }
    });
}

/* WHAT A SITE IS CALLED. */

/// What the site at `origin` is called where something is allowed it: that, and signed in with another account the number
/// of that too, `https://github.com #3`. A yes to one is none to the other. No address has a space in its host: one of
/// these taken for one by mistake is nothing, and never the site as the person usually has it. Pure.
pub fn site(origin: &str, account: Option<u32>) -> String {
    account.map_or_else(|| origin.to_string(), |id| format!("{origin} #{id}"))
}

/// The origin and the account in such a name, with what that account is called behind it ([`said`]) or without. Pure.
pub fn parts(site: &str) -> (&str, Option<u32>) {
    let Some((origin, rest)) = site.split_once(" #") else {
        return (site, None);
    };
    let id = rest.split(' ').next().unwrap_or_default();
    // A number nobody can have, and so nobody's yes: never the usual account's.
    (origin, Some(id.parse().unwrap_or(u32::MAX)))
}

/// `site` with the name of its account behind it, for whoever is to read it: `https://github.com #3 Work`.
pub fn said(app: &AppHandle, site: &str) -> String {
    let browser = app.state::<Browser>();
    let accounts = browser.accounts();
    match parts(site).1.and_then(|id| accounts.get(id)) {
        Some(account) => format!("{site} {}", account.name),
        None => site.to_string(),
    }
}

/// That as a person reads it: `https://github.com (Work)`. Pure.
pub fn words(said: &str) -> String {
    let name = said
        .split_once(" #")
        .and_then(|(_, rest)| rest.split_once(' '));
    match name {
        Some((_, name)) => format!("{} ({name})", parts(said).0),
        None => parts(said).0.to_string(),
    }
}

/// The same without that name, as it is kept.
pub fn plain(site: &str) -> String {
    let (origin, account) = parts(site);
    self::site(origin, account)
}

/* THE TABS. */

/// The account tab `id` is signed in with; none for the usual one.
pub fn of(app: &AppHandle, id: u32) -> Option<u32> {
    let browser = app.state::<Browser>();
    let account = browser.with_host_of(id, |_, host| host.tabs.get(id)?.account);
    account.flatten()
}

/// Whether the window `label` can open a page with another account: never a private one, nor one of the system's engine.
pub fn offered(app: &AppHandle, label: &str) -> bool {
    #[cfg(target_os = "linux")]
    {
        super::engine::sheet(app, label).is_some()
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, label);
        false
    }
}

/// Whether a tab that comes back may: one of an account that was taken away is never opened as the person usually is.
pub fn stays(browser: &Browser, tab: &KeptTab) -> bool {
    tab.account.is_none_or(|id| browser.accounts().knows(id))
}

/// Has the page that draws window `label` ask for a name, and open `url` from tab `id` with the account it is given to.
pub fn name_one(app: &AppHandle, id: u32, url: &str) {
    let browser = app.state::<Browser>();
    let label = browser.with_host_of(id, |label, _| label.to_string());
    if let Some(label) = label {
        view::say(app, &label, NAME_EVENT, json!({ "tab": id, "url": url }));
    }
}

/// Told to every page that draws the browser.
fn changed(app: &AppHandle) {
    let labels: Vec<String> = app.state::<Browser>().hosts().keys().cloned().collect();
    for label in labels {
        tell(app, &label);
    }
}

/* WHAT THE PERSON DOES WITH THEM. */

/// Another account, by the name the person gives it: its number.
#[tauri::command]
pub async fn browser_account_add(webview: View, name: String) -> Result<u32, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let id = app.state::<Browser>().accounts().add(&name)?;
    // Which of its sites have other sites' cookies is said before the first of its pages is there.
    #[cfg(target_os = "linux")]
    super::engine::tell_blocker(app);
    changed(app);
    Ok(id)
}

#[tauri::command]
pub async fn browser_account_rename(webview: View, id: u32, name: String) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    app.state::<Browser>().accounts().rename(id, &name)?;
    changed(app);
    agent_access::tell(app);
    Ok(())
}

/// Takes account `id` away: its tabs, open and closed, what its sites kept, and what they and agents were allowed there.
#[tauri::command]
pub async fn browser_account_remove(webview: View, id: u32) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let browser = app.state::<Browser>();
    // From here on none of it comes back, whatever becomes of the rest.
    browser.accounts().remove(id)?;
    let open: Vec<(String, u32)> = {
        let mut hosts = browser.hosts();
        let mut open = Vec::new();
        for (label, host) in hosts.iter_mut() {
            let is_its = |tab: &Tab| tab.account == Some(id);
            // A window that would go with the last of them is one the person may be looking at.
            if host.tabs.list().iter().all(is_its) && !host.tabs.list().is_empty() {
                host.tabs.open_behind(Tab::new(browser.id(), ""));
            }
            let its = host.tabs.list().iter().filter(|tab| is_its(tab));
            open.extend(its.map(|tab| (label.clone(), tab.id)));
        }
        open
    };
    for (label, tab) in open {
        do_act(app, &label, Act::Close { id: tab });
    }
    for host in browser.hosts().values_mut() {
        host.tabs.without_closed(id);
    }
    browser.session().without(|tab| tab.account == Some(id));
    let asked_again = browser.permissions().forget(id);
    let asked_again = asked_again.and(agent_access::forget(app, id));
    // An engine that runs writes there still, and takes its own away itself once the pages are gone.
    #[cfg(target_os = "linux")]
    let theirs = super::engine::forgets(app, id).then(|| super::engine::beside(&browser.profile));
    #[cfg(not(target_os = "linux"))]
    let theirs: Option<PathBuf> = None;
    let is_ours = |folder: &PathBuf| !theirs.as_ref().is_some_and(|home| folder.starts_with(home));
    let folders = on_disk(&browser.profile).into_iter();
    let folders = folders.filter(|(its, _)| *its == id).map(|(_, its)| its);
    clear(folders.filter(is_ours).collect());
    save_soon(app);
    changed(app);
    asked_again
}

#[cfg(test)]
mod tests {
    use super::*;

    fn there(name: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("intentic-accounts-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn names(accounts: &Accounts) -> Vec<(u32, &str, u8)> {
        let list = accounts.list().iter();
        list.map(|held| (held.id, held.name.as_str(), held.colour))
            .collect()
    }

    #[test]
    fn after_a_list_that_was_lost_no_number_is_one_of_before() {
        let home = there("lost");
        let (file, profile) = (home.join("accounts.json"), home.join("profile"));
        let mut accounts = Accounts::load(file.clone(), &profile, []);
        assert_eq!(accounts.add("Work"), Ok(1));
        std::fs::write(&file, "{").unwrap();
        Accounts::load(file.clone(), &profile, []);
        let mut accounts = Accounts::load(file.clone(), &profile, []);
        let next = accounts.add("Personal").unwrap();
        assert!(next > 1_000_000, "{next}");
        assert_eq!(Accounts::load(file, &profile, []).add("Shop"), Ok(next + 1));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn a_number_is_never_given_twice_and_a_colour_only_once_all_are_taken() {
        let home = there("numbers");
        let (file, profile) = (home.join("accounts.json"), home.join("profile"));
        let mut accounts = Accounts::load(file.clone(), &profile, []);
        assert_eq!(accounts.add("  Work "), Ok(1));
        assert_eq!(accounts.add("Shop"), Ok(2));
        accounts.remove(2).unwrap();
        assert_eq!(accounts.add("Club"), Ok(3));
        assert_eq!(names(&accounts), [(1, "Work", 0), (3, "Club", 1)]);
        let mut accounts = Accounts::load(file, &profile, []);
        accounts.remove(3).unwrap();
        assert_eq!(accounts.add("Club"), Ok(4), "not after a restart either");
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_name_is_one_accounts_alone() {
        let home = there("names");
        let mut accounts = Accounts::load(home.join("accounts.json"), &home.join("profile"), []);
        accounts.add("Work").unwrap();
        for name in ["work", " WORK ", "", "  ", &"a".repeat(LONGEST + 1)] {
            assert!(accounts.add(name).is_err(), "{name}");
        }
        accounts.add("Home").unwrap();
        assert!(accounts.rename(2, "work").is_err());
        accounts.rename(2, "HOME").unwrap();
        assert_eq!(accounts.named("home"), Some(2));
        assert!(accounts.rename(9, "Nobody").is_err());
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn what_is_left_of_an_account_that_is_gone_goes_from_the_disk() {
        let home = there("left");
        let (file, profile) = (home.join("accounts.json"), home.join("profile"));
        let mut accounts = Accounts::load(file.clone(), &profile, []);
        accounts.add("Work").unwrap();
        let engines = crate::browser::engine::beside(&profile);
        let kept = [folder(&profile, 1), engines.join("account-1")];
        let gone = [folder(&profile, 2), engines.join("account-2")];
        let others = [profile.clone(), engines.join("web")];
        for folder in kept.iter().chain(&gone).chain(&others) {
            std::fs::create_dir_all(folder.join("Network")).unwrap();
        }
        assert_eq!(on_disk(&profile).len(), 4);
        // Unreadable, it says nothing of whose they are: all are somebody's, at the next start too, and so are those of tabs.
        std::fs::write(&file, "{").unwrap();
        let found = [
            (1, "Account 1", 0),
            (2, "Account 2", 1),
            (7, "Account 7", 2),
        ];
        let spoilt = Accounts::load(file.clone(), &profile, [7, 1, USUAL]);
        assert_eq!(names(&spoilt), found);
        let mut spoilt = Accounts::load(file.clone(), &profile, []);
        assert_eq!(names(&spoilt), found);
        assert!(spoilt.add("New").unwrap() > 1_000_000);
        assert_eq!(on_disk(&profile).len(), 4);
        accounts.keep(accounts.held.clone()).unwrap();
        Accounts::load(file, &profile, []);
        for _ in 0..100 {
            if on_disk(&profile).len() == 2 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(kept.iter().chain(&others).all(|folder| folder.exists()));
        assert!(gone.iter().all(|folder| !folder.exists()));
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_yes_to_a_site_is_to_one_account_of_it() {
        let github = "https://github.com";
        assert_eq!(site(github, None), github);
        assert_eq!(site(github, Some(3)), "https://github.com #3");
        assert_eq!(parts(github), (github, None));
        for named in ["https://github.com #3", "https://github.com #3 Work #4"] {
            assert_eq!(parts(named), (github, Some(3)), "{named}");
            assert_eq!(plain(named), "https://github.com #3");
            assert!(words(named).starts_with("https://github.com"));
            // Nor is it an address anywhere it might be taken for one, which would be the usual account's.
            assert!(tauri::Url::parse(named).is_err());
            assert_eq!(crate::browser::address::origin(named), None);
        }
        assert_ne!(parts("https://github.com #work").1, None);
        assert_eq!(words(github), github);
        assert_eq!(
            words("https://github.com #3 Work #4"),
            "https://github.com (Work #4)"
        );
    }
}
