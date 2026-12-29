//! THE TRAY'S MENU, where the app lives once its window is closed: the × hides a face (the workspace or the main window)
//! rather than ending the app, so `Open Intentic` here is the way back to whichever face was last in use. That is a lot
//! of weight on an icon the reader may never have seen, which is why the × asks the first time and names this tray in the
//! asking (windows.rs), and why `Quit` is offered there too, rather than only here.
//!
//! IT HOLDS WHAT IS DONE FROM IT, AND NOTHING THAT IS ONLY SAID OR SET THERE (2026-12-29: seventeen rows on a PC with
//! sandboxes). Three groups: the ways in; what there is to do right now; what is needed once in a while. A row of the
//! middle one is in the menu while it can be pressed and out of it otherwise ([`offer`]): an update once it is
//! downloaded, the machine agent once it does not answer, listening while it listens. What used to be stated there has a
//! page (This computer), and so has what was set there: when the engine runs (This computer ▸ Runs in the background)
//! and the wake word (Settings ▸ Voice). Starting at login has none, and stays.

use std::sync::Mutex;

use tauri::menu::{
    CheckMenuItemBuilder, IsMenuItem, Menu, MenuItemBuilder, MenuItemKind, PredefinedMenuItem,
    SubmenuBuilder,
};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};

use crate::windows::present::{Asked, Press};
use crate::{
    activation, agent_status, autostart, badge, commands, engine_keeper, local, state, update,
    wake, windows,
};

/// A row of the menu: the reader's press, naming where it goes (windows/present.rs).
const TRAY: Press = Press::by(Asked::Tray);

/// The rows that come and go while the app runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Row {
    /// Once an account has been seen (state.rs `account_seen`).
    Workspace,
    /// Once there is one to restart onto, or to download by hand.
    Update,
    /// While the machine agent does not answer.
    Agent,
    /// While the workspace's page listens, or would.
    Wake,
}

/// A place in the menu, in its order: a row that is always wanted, one of [`Row`]'s, or a line between groups.
struct Slot {
    row: Option<Row>,
    is_line: bool,
    is_wanted: bool,
    /// In the menu as it stands.
    stands: bool,
    item: MenuItemKind<Wry>,
}

/// A way into a layer over this one, which lib.rs brings: its words, and what a press on it does.
pub struct Way {
    pub name: &'static str,
    pub open: fn(&AppHandle),
}

/// The menu and its places. Rows are put in and taken out rather than the menu rebuilt: a rebuilt tray menu flickers on
/// Windows and loses whatever the reader has open.
struct Tray {
    menu: Menu<Wry>,
    browser: Way,
    slots: Mutex<Vec<Slot>>,
}

/// Which places are in the menu, from whether each is a line and whether it is wanted: a line stands only between two
/// rows that do, so none is first, none last and no two are together. Pure.
fn standing(places: &[(bool, bool)]) -> Vec<bool> {
    let mut stands = vec![false; places.len()];
    let mut above = false;
    let mut line = None;
    for (at, (is_line, is_wanted)) in places.iter().enumerate() {
        if *is_line {
            line = line.or(above.then_some(at));
        } else if *is_wanted {
            if let Some(line) = line.take() {
                stands[line] = true;
            }
            stands[at] = true;
            above = true;
        }
    }
    stands
}

impl Tray {
    /// The menu made to hold what is wanted. On the main thread, where a menu is changed at once.
    fn settle(&self, change: impl FnOnce(&mut Vec<Slot>)) {
        let mut slots = self
            .slots
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        change(&mut slots);
        let places: Vec<(bool, bool)> = slots
            .iter()
            .map(|slot| (slot.is_line, slot.is_wanted))
            .collect();
        let wanted = standing(&places);
        let said = |done: tauri::Result<()>| match done {
            Ok(()) => true,
            Err(error) => {
                eprintln!("intentic: the tray's menu could not be changed: {error}");
                false
            }
        };
        // What goes first, so a place counted from the top is the place it has.
        for (slot, stays) in slots.iter_mut().zip(&wanted) {
            if slot.stands && !stays {
                slot.stands = !said(self.menu.remove(&slot.item));
            }
        }
        let mut at = 0;
        for (slot, is_due) in slots.iter_mut().zip(&wanted) {
            if *is_due && !slot.stands {
                slot.stands = said(self.menu.insert(&slot.item, at));
            }
            at += usize::from(slot.stands);
        }
    }
}

/// `row` put in the menu, or taken out of it. From any thread; before the tray is up, nothing.
pub fn offer(app: &AppHandle, row: Row, is_wanted: bool) {
    let on_main = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(tray) = on_main.try_state::<Tray>() {
            tray.settle(|slots| {
                for slot in slots.iter_mut().filter(|slot| slot.row == Some(row)) {
                    slot.is_wanted = is_wanted;
                }
            });
        }
    });
}

/// "Open workspace" and the wake word's row, once an account has been seen (a sign-in, or the workspace shown):
/// listening is the workspace page's, and an install with no account has no workspace to listen in.
pub fn offer_workspace(app: &AppHandle) {
    if app.state::<state::AppState>().account_seen() {
        offer(app, Row::Workspace, true);
        wake::refresh_tray(app);
    }
}

/// A row that is always there.
fn always(item: &dyn IsMenuItem<Wry>) -> Slot {
    Slot {
        row: None,
        is_line: false,
        is_wanted: true,
        stands: false,
        item: item.kind(),
    }
}

/// One that is there once it is offered.
fn at_times(row: Row, item: &dyn IsMenuItem<Wry>) -> Slot {
    Slot {
        row: Some(row),
        is_wanted: false,
        ..always(item)
    }
}

fn line(app: &AppHandle) -> tauri::Result<Slot> {
    Ok(Slot {
        is_line: true,
        ..always(&PredefinedMenuItem::separator(app)?)
    })
}

/// Build the tray, with a way to the `browser` in a window of its own. Its rows are held by what they are about, so their
/// words follow it.
pub fn create(app: &AppHandle, browser: Way) -> tauri::Result<()> {
    let plain = |id: &str, text: &str| MenuItemBuilder::with_id(id, text).build(app);
    // A folder or a document of this computer, in a window of its own (local.rs): no sandbox, no sign-in.
    let local_things = SubmenuBuilder::with_id(app, "open-local", "Open file or folder")
        .item(&plain("open-folder", "Folder…")?)
        .item(&plain("open-file", "File…")?)
        .build()?;
    let update = plain("update", "")?;
    // The machine agent has no window because it runs headlessly at logon.
    let agent = plain("agent", agent_status::NOT_RESPONDING)?;
    let wake = plain(wake::ROW, "")?;
    let mut slots = vec![
        always(&plain("open", "Open Intentic")?),
        at_times(Row::Workspace, &plain("workspace", "Open workspace")?),
        // "This computer", as the workspace's sandbox switcher names the same place: the main window, on this
        // computer's folder, with This device beside it. The id is the one the row has always had.
        always(&plain("manager", "This computer")?),
        always(&plain("browser", browser.name)?),
        always(&local_things),
        line(app)?,
        at_times(Row::Update, &update),
        at_times(Row::Agent, &agent),
        at_times(Row::Wake, &wake),
    ];
    app.manage(update::TrayUpdate(update));
    app.manage(wake::TrayWake(wake));
    // The running build's number is the first thing asked when helping with a problem, and readable here when no window
    // will draw (This device's foot says it too, `AppBuild.vue`).
    let repair = plain("repair", &format!("Repair Intentic {}…", commands::VERSION))?;
    // On a PC whose sandboxes run on Intentic's engine, what decides what starts at sign-in is the engine's setting, this
    // app included (engine_keeper.rs), and the row here stops or starts them. Read once, as the menu is built.
    if cfg!(windows) && engine_keeper::ours() {
        let engine = plain(engine_keeper::ROW, engine_keeper::STOP)?;
        slots.extend([always(&engine), line(app)?, always(&repair)]);
        app.manage(engine_keeper::TrayEngine(engine));
        engine_keeper::refresh_tray(app);
    } else {
        // Ticked as the system has it, read off this thread (autostart.rs).
        let login = CheckMenuItemBuilder::with_id(autostart::ROW, "Start Intentic at login")
            .checked(false)
            .build(app)?;
        slots.extend([line(app)?, always(&repair), always(&login)]);
        app.manage(autostart::TrayLogin(login));
        autostart::refresh(app);
    }
    slots.push(always(&plain("quit", "Quit")?));

    let menu = Menu::new(app)?;
    app.manage(Tray {
        menu: menu.clone(),
        browser,
        slots: Mutex::new(slots),
    });
    app.state::<Tray>().settle(|_| {});
    let mut tray = TrayIconBuilder::with_id(badge::TRAY)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .tooltip("Intentic")
        // The pointer on the icon, or a press on it: its menu may open next, so the agent is asked again.
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                tauri::tray::TrayIconEvent::Enter { .. } | tauri::tray::TrayIconEvent::Click { .. }
            ) {
                agent_status::about_to_look(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| pressed(app, event.id().as_ref()));
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    // A press on a row brings a minimised window back on Wayland only with the desktop's token for it (activation.rs).
    activation::hear_tray_tokens();
    offer_workspace(app);
    Ok(())
}

fn pressed(app: &AppHandle, id: &str) {
    match id {
        "open" => windows::show_last_face(app, TRAY),
        "manager" => windows::show_home(app, TRAY),
        "workspace" => windows::show_workspace(app, TRAY),
        "browser" => (app.state::<Tray>().browser.open)(app),
        "agent" => windows::show_device(app, TRAY),
        "open-folder" => local::pick(app, true),
        "open-file" => local::pick(app, false),
        "repair" => windows::show_home_route(app, TRAY, "/repair?from=tray"),
        "update" => update::act(app),
        wake::ROW => wake::pressed(app),
        autostart::ROW => autostart::pressed(app),
        engine_keeper::ROW => engine_keeper::tray_pressed(app),
        "quit" => app.exit(0),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::standing;

    const LINE: (bool, bool) = (true, true);
    const IN: (bool, bool) = (false, true);
    const OUT: (bool, bool) = (false, false);

    #[test]
    fn a_line_stands_only_between_two_rows_that_do() {
        // Nothing to do right now: the ways in and the foot, one line between them.
        assert_eq!(
            standing(&[IN, LINE, OUT, OUT, LINE, IN]),
            [true, true, false, false, false, true]
        );
        // Something to do: a group of its own.
        assert_eq!(
            standing(&[IN, LINE, OUT, IN, LINE, IN]),
            [true, true, false, true, true, true]
        );
        // None first, none last.
        assert_eq!(
            standing(&[OUT, LINE, IN, LINE, OUT]),
            [false, false, true, false, false]
        );
        assert_eq!(standing(&[LINE, OUT]), [false, false]);
    }
}
