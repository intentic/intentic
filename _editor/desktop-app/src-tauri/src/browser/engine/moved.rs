//! THE SIGN-INS OF BEFORE (2026-12-25). Until this engine was on a computer its browser was drawn by the system's, which
//! keeps its cookies in a file of its own, and the day this one took over a person would be signed out of every site. So
//! they come along, once, before the first page of theirs is sent on its way. What a site keeps beside its cookies stays
//! where it is: one that has its sign-in there asks for it again.

use super::super::view::View;
use super::super::{accounts, cookies, Browser};
use super::page::Kind;
use super::{container, Sheet};
use crate::state::AppState;
use crate::windows::hosted;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use tokio::sync::OnceCell;

/// The profiles that had one before, each asked about once in a run.
#[derive(Default)]
pub struct Moved {
    web: OnceCell<()>,
    workspace: OnceCell<()>,
}

/// The file WebKitGTK writes a profile's cookies in, as wry has it do.
const JAR: &str = "cookies";

const WEB: &str = "web";
const WORKSPACE: &str = "workspace";

/// Has the cookies of before in the profile of page `id` before it goes anywhere, and holds every other page of it as long.
/// They are the person's as they usually are, and no other account's.
pub async fn with(app: &AppHandle, id: u32, kind: Kind) {
    let browser = app.state::<Browser>();
    let moved = &browser.engine.moved;
    if accounts::of(app, id).is_some() {
        return;
    }
    let (once, name) = match kind {
        Kind::Web { private: false } => (&moved.web, WEB),
        Kind::Editor => (&moved.workspace, WORKSPACE),
        Kind::Web { .. } | Kind::File { .. } => return,
    };
    once.get_or_init(|| async {
        let mark = mark(app, name);
        if mark.exists() {
            return;
        }
        let its = before(app, kind);
        if !its.is_empty() {
            let sheet = Sheet {
                app: app.clone(),
                label: super::page::label(id, kind),
                id: Some(id),
            };
            let of = its.len();
            match cookies::keep(&View::Engine(sheet), its).await {
                Ok(kept) => println!("intentic: {kept} of {of} cookies came along to {name}"),
                Err(why) => eprintln!("intentic: no cookies came along to {name}: {why}"),
            }
        }
        // Not tried again: by then the person has signed in anew, and older ones would take the place of those.
        let _ = std::fs::write(mark, "");
    })
    .await;
}

/// What says they came along to the profile `name`: beside what the engine keeps, or where that is another account's, among
/// what the app does.
fn mark(app: &AppHandle, name: &str) -> PathBuf {
    let home = super::process::home(app);
    if container::is_wanted() {
        home.with_file_name(format!("engine-moved-{name}"))
    } else {
        home.join(format!("moved-{name}"))
    }
}

/// What the engine kept in `home` goes to another account, and what came along to it before does not again.
pub fn along(app: &AppHandle, home: &Path) {
    for name in [WEB, WORKSPACE] {
        if home.join(format!("moved-{name}")).exists() {
            let _ = std::fs::write(mark(app, name), "");
        }
    }
}

fn before(app: &AppHandle, kind: Kind) -> Vec<cookies::Cookie> {
    let read = |jar: PathBuf| {
        let jar = std::fs::read_to_string(jar).unwrap_or_default();
        cookies::of_webkit(&jar, super::super::now() / 1000)
    };
    if kind != Kind::Editor {
        return read(app.state::<Browser>().profile.join(JAR));
    }
    // The app's own windows had the workspace there, and more than it.
    let origin = hosted::app_origin(&app.state::<AppState>());
    let own = app.path().app_local_data_dir().map(|dir| dir.join(JAR));
    let mut its = own.map(read).unwrap_or_default();
    its.retain(|cookie| cookies::sent_to(&origin, cookie));
    its
}
