//! Whose cookies and storage a page has: one folder each, and none for a private window's.

use crate::assets;
use crate::ui::{later, on_ui, text};
use crate::wire::Profile;
use cef::*;
use serde_json::json;
use std::cell::RefCell;
use std::collections::HashMap;
use std::net::IpAddr;
use std::path::PathBuf;

type Then = Box<dyn FnOnce(&mut RequestContext)>;

enum Held {
    /// Still being read from its folder: a page made on it now would come up blank.
    Loading(Vec<Then>),
    Ready(RequestContext),
}

thread_local! {
    static HELD: RefCell<HashMap<Profile, Held>> = RefCell::default();
    static FOLDER: RefCell<PathBuf> = RefCell::default();
    /// Which sites' pages have other sites' cookies, in each profile something was said of.
    static OTHERS: RefCell<HashMap<Profile, Option<Vec<String>>>> = RefCell::default();
    /// The folders of those the person has done with, whose numbers never come again.
    static FORGOTTEN: RefCell<Vec<PathBuf>> = RefCell::default();
}

wrap_request_context_handler! {
    struct Loads {
        profile: Profile,
    }

    impl RequestContextHandler {
        fn on_request_context_initialized(&self, context: Option<&mut RequestContext>) {
            let (Some(context), profile) = (context.cloned(), self.profile) else {
                return;
            };
            on_ui(move || ready(profile, context));
        }
    }
}

/// Where the profiles are kept.
pub fn at(folder: PathBuf) {
    FOLDER.set(folder);
}

pub fn home() -> PathBuf {
    FOLDER.with_borrow(PathBuf::clone)
}

fn folder(profile: Profile) -> Option<PathBuf> {
    let name = match profile {
        Profile::App => "app",
        Profile::Web => "web",
        Profile::Workspace => "workspace",
        Profile::Files => "files",
        Profile::Account(number) => &format!("account-{number}"),
        Profile::Private | Profile::FilesPrivate => return None,
    };
    Some(FOLDER.with_borrow(|folder| folder.join(name)))
}

/// Whether what the pages of `profile` keep outlives them. Pure but for where the profiles are.
pub fn is_kept(profile: Profile) -> bool {
    folder(profile).is_some()
}

/// Whether `profile` is held with no page of it open, so that the next has not to wait. An account's is not: a person may
/// have many, and one that is not open costs no memory. Pure.
pub fn stays(profile: Profile) -> bool {
    !matches!(
        profile,
        Profile::Private | Profile::FilesPrivate | Profile::Account(_)
    )
}

/// Whether the app's own pages are at their address in `profile`. Pure.
pub fn has_own(profile: Profile) -> bool {
    matches!(
        profile,
        Profile::App | Profile::Files | Profile::FilesPrivate
    )
}

fn ready(profile: Profile, mut context: RequestContext) {
    if has_own(profile) {
        assets::serve(&context);
    } else {
        begin_in_downloads(&context);
    }
    if let Some(open) = OTHERS.with_borrow(|others| others.get(&profile).cloned()) {
        keep_out(&context, open.as_deref());
    }
    let waiting = HELD.with_borrow_mut(|held| match held.get_mut(&profile) {
        Some(Held::Loading(waiting)) => {
            let waiting = std::mem::take(waiting);
            held.insert(profile, Held::Ready(context.clone()));
            waiting
        }
        // Let go of while it was read.
        _ => Vec::new(),
    });
    for then in waiting {
        then(&mut context);
    }
}

/// Keeps other sites' cookies out of every page of `profile` but those of the sites in `open`; out of none where that is
/// none.
pub fn others(profile: Profile, open: Option<Vec<String>>) {
    let context = HELD.with_borrow(|held| match held.get(&profile) {
        Some(Held::Ready(context)) => Some(context.clone()),
        _ => None,
    });
    if let Some(context) = context {
        keep_out(&context, open.as_deref());
    }
    OTHERS.with_borrow_mut(|others| others.insert(profile, open));
}

/// By the engine's own settings, as a person would choose them in Chrome.
fn keep_out(context: &RequestContext, open: Option<&[String]>) {
    let exceptions: serde_json::Map<String, serde_json::Value> = open
        .unwrap_or_default()
        .iter()
        .map(|site| (let_in(site), json!({ "setting": 1 })))
        .collect();
    let settings = [
        (
            "profile.cookie_controls_mode",
            json!(i32::from(open.is_some())),
        ),
        (
            "profile.content_settings.exceptions.cookies",
            exceptions.into(),
        ),
    ];
    for (name, value) in settings {
        prefer(context, name, &value);
    }
}

fn prefer(context: &RequestContext, name: &str, value: &serde_json::Value) {
    let text = CefString::from(value.to_string().as_str());
    let mut value = parse_json(Some(&text), JsonParserOptions::RFC);
    // Not the default, which is no text at all: the engine then does nothing.
    let mut error = CefString::from("");
    let name_of = CefString::from(name);
    if context.set_preference(Some(&name_of), value.as_mut(), Some(&mut error)) == 0 {
        eprintln!("intentic-browser: {name} is not as chosen: {error}");
    }
}

/// A page that asks for a file is given one of the person's downloads, most often: the folder it is picked from is theirs
/// until they have picked one from another.
fn begin_in_downloads(context: &RequestContext) {
    const GROUP: &str = "selectfile";
    // What the engine says of it without being asked to leave its own default out is that default, their documents.
    let picked = context.all_preferences(0);
    let is_picked = picked.is_some_and(|picked| picked.has_key(Some(&CefString::from(GROUP))) == 1);
    let downloads = std::env::home_dir().map(|home| home.join("Downloads"));
    if let Some(folder) = downloads.filter(|folder| folder.is_dir() && !is_picked) {
        prefer(context, &format!("{GROUP}.last_directory"), &json!(folder));
    }
}

/// Anybody's cookies in a page of `site`'s, or of a host under it, as the engine writes that down. An address of numbers
/// has none under it. Pure.
fn let_in(site: &str) -> String {
    let is_number = site.parse::<IpAddr>().is_ok() || site.starts_with('[');
    if is_number {
        format!("*,{site}")
    } else {
        format!("*,[*.]{site}")
    }
}

/// `then` with `profile`, as soon as it is read.
pub fn with(profile: Profile, then: impl FnOnce(&mut RequestContext) + 'static) {
    let mut then: Option<Then> = Some(Box::new(then));
    let (ready, is_new) = HELD.with_borrow_mut(|held| match held.get_mut(&profile) {
        Some(Held::Ready(context)) => (Some(context.clone()), false),
        Some(Held::Loading(waiting)) => {
            waiting.extend(then.take());
            (None, false)
        }
        None => {
            held.insert(profile, Held::Loading(then.take().into_iter().collect()));
            (None, true)
        }
    });
    if let (Some(mut context), Some(then)) = (ready, then) {
        then(&mut context);
    }
    if is_new {
        let settings = RequestContextSettings {
            cache_path: folder(profile).map_or_else(CefString::default, |folder| {
                CefString::from(folder.to_string_lossy().as_ref())
            }),
            // Of one that is let go of with its last page, a tab that slept would be signed out where a site means its
            // cookie to last until the browser ends.
            persist_session_cookies: i32::from(is_kept(profile) && !stays(profile)),
            ..Default::default()
        };
        // Held by `ready` from then on; the engine holds it until it says it is.
        request_context_create_context(Some(&settings), Some(&mut Loads::new(profile)));
    }
}

/// Whose `context` is.
pub fn of(context: &RequestContext) -> Option<Profile> {
    let held = HELD.with_borrow(|held| {
        held.iter().find_map(|(profile, held)| match held {
            Held::Ready(theirs) => {
                (context.is_same(Some(&mut theirs.clone())) == 1).then_some(*profile)
            }
            Held::Loading(_) => None,
        })
    });
    // The engine reads an account's by itself for a notification of its that is pressed with no page of it open.
    held.or_else(|| account_in(&text(&context.cache_path())))
}

/// The account whose cookies and storage are in `folder`. Pure.
fn account_in(folder: &str) -> Option<Profile> {
    let (_, name) = folder.rsplit_once('/')?;
    let number = name.strip_prefix("account-")?.parse().ok()?;
    Some(Profile::Account(number))
}

/// Lets go of `profile`, whose last page closed. Of one in memory nothing is left then; one on the disk is read again for
/// the next page.
pub fn let_go(profile: Profile) {
    HELD.with_borrow_mut(|held| held.remove(&profile));
}

/// The person has done with `profile`: what its pages kept goes from the disk. The app has closed them.
pub fn forget(profile: Profile) {
    let_go(profile);
    OTHERS.with_borrow_mut(|others| others.remove(&profile));
    FORGOTTEN.with_borrow_mut(|forgotten| forgotten.extend(folder(profile)));
    page_went();
}

/// How long after a page went the engine is through with writing down what it kept, most often and on a slow disk.
const WRITTEN: [i64; 2] = [1000, 6000];

/// A page went, maybe the last one that held on to a profile the person has done with: one that was still fetching holds
/// on for as long, and the engine puts the folder back as it lets go.
pub fn page_went() {
    if FORGOTTEN.with_borrow(Vec::is_empty) {
        return;
    }
    for after in WRITTEN {
        later(after, || {
            let forgotten = FORGOTTEN.with_borrow(Vec::clone);
            // Off the thread that draws: a site may have kept a great many files.
            std::thread::spawn(move || sweep(&forgotten));
        });
    }
}

/// The engine is about to end, and wants nothing of its own held by then.
pub fn ends() {
    drop(HELD.take());
}

/// The engine has ended, and writes nothing any more.
pub fn ended() {
    sweep(&FORGOTTEN.take());
}

fn sweep(forgotten: &[PathBuf]) {
    for folder in forgotten.iter().filter(|folder| folder.exists()) {
        if let Err(error) = std::fs::remove_dir_all(folder) {
            eprintln!(
                "intentic-browser: {} stays for now: {error}",
                folder.display()
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_account_has_a_folder_of_its_own_and_is_let_go_of_with_its_last_page() {
        at(PathBuf::from("/home"));
        assert_eq!(
            folder(Profile::Account(3)),
            Some(PathBuf::from("/home/account-3"))
        );
        assert_eq!(account_in("/home/account-3"), Some(Profile::Account(3)));
        assert_eq!(account_in("/home/web"), None);
        assert!(is_kept(Profile::Account(3)) && !stays(Profile::Account(3)));
        assert!(is_kept(Profile::Web) && stays(Profile::Web));
        assert!(!is_kept(Profile::Private) && !stays(Profile::Private));
    }

    #[test]
    fn what_was_forgotten_is_gone_from_the_disk_and_nothing_else() {
        let home = std::env::temp_dir().join(format!("engine-forgets-{}", std::process::id()));
        let [gone, stays] = ["account-1", "account-2"].map(|name| home.join(name));
        for folder in [&gone, &stays] {
            std::fs::create_dir_all(folder.join("Network")).unwrap();
            std::fs::write(folder.join("Network/Cookies"), "kept").unwrap();
        }
        FORGOTTEN.set(vec![gone.clone()]);
        ended();
        assert!(!gone.exists() && stays.join("Network/Cookies").exists());
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_site_let_have_them_is_so_with_all_under_it() {
        assert_eq!(let_in("a.test"), "*,[*.]a.test");
        assert_eq!(let_in("127.0.0.1"), "*,127.0.0.1");
        assert_eq!(let_in("[::1]"), "*,[::1]");
    }
}
