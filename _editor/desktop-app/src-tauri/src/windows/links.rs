use super::ask_card::Asks;
use super::chrome::work_the_window;
use super::mode::announced;
use super::present::{Asked, Press};
use super::{show_device, show_home_at, AGENTS_ROUTE, FILES_ROUTE, HOME};
use crate::setup_link::{
    parse_link, LauncherTo, Link, NoticeVerb, ProcessLink, SetupArgs, Source, WindowVerb,
};
use crate::state::AppState;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// Links land here from three directions: the workspace webview's intercepted navigation, the second-instance
/// argv, and the OS handler. A setup is this app's own to run (handed_setup.rs); a recreate, a fix or a sync parks its
/// request for the main window to pick up and run out of sight. Either way the run is a process both faces draw where the
/// reader already is (processes.rs); an auth
/// handoff is told to the workspace's page, the only place it means anything, without putting it in the frame. Only
/// the three links that name where the reader asked to go (This computer, This device, this computer's sandboxes)
/// change what is on screen (present.rs).
///
/// `source` separates the first direction from the other two: only the webview's own navigation is a link
/// this app watched its own window ask for. See [`Source`] for what an external one loses, and
/// [`confirm_setup`] for what it has to answer first.
pub fn handle_link(app: &AppHandle, link: &str, source: Source) {
    match parse_link(link, source) {
        Some(Link::Shell(target)) => crate::shell::open(app, target),
        // A page that draws the system bar has started listening: the status as it stands (shell/status.rs).
        Some(Link::ShellStatus) => crate::shell::status_hello(app),
        // The sign in that bar that a sandbox hears or sees this computer, pressed (shell/recording.rs).
        Some(Link::ShellStop { slug }) => crate::shell::recording::stop(slug),
        // `stay` (Home drawing the run itself) is every setup's way now, so it is read and needs nothing more.
        Some(Link::Setup { args, stay: _ }) => match source {
            // A project's setup gets the folder this app parked for it, and only here (project.rs).
            Source::App { window } => {
                let asks = Asks::SetUp {
                    name: args.name.clone(),
                    sync_dir: args.sync_dir.clone(),
                };
                vouched(app, window, asks, move |app| {
                    crate::handed_setup::app::hand_over(app, crate::project::bind(app, *args));
                });
            }
            Source::External => confirm_setup(app, *args),
            // Never parsed from a local window (setup_link.rs); named so a new source is a decision here too.
            Source::Files { .. } => {}
        },
        Some(Link::Recreate(args)) => {
            *app.state::<crate::state::AppState>()
                .pending_recreate
                .lock()
                .unwrap() = Some(args);
            to_main_window(app, "desktop://pending-recreate");
        }
        // The recovery panel's button: `ic sandbox fix`, run and drawn on This device (fix.rs). A link while one
        // runs brings that run forward instead of starting a second.
        Some(Link::Fix(args)) => crate::fix::requested(app, args),
        // "Ask an agent on this computer", from the offline page or the recovery panel: a window on Intentic's own
        // folder here with a first message waiting in it (host_agents.rs). Nothing is sent for the reader.
        Some(Link::AgentHere { slug }) => crate::host_agents::requested(app, slug),
        // A device's card pairing this very computer with nothing to paste (device_pair.rs): run out of sight, since
        // the card watches the device come online and keeps its command for a run that fails.
        Some(Link::DevicePair(args)) => {
            let Some(window) = source.window() else {
                return;
            };
            let asks = Asks::Control {
                host: host_of(&args.url),
            };
            vouched(app, window, asks, move |app| {
                crate::device_pair::requested(app, args)
            });
        }
        // A sandbox whose agents would work in Intentic Browser: asked about there, whoever sent it (browser/asking.rs).
        Some(Link::BrowserPair(sandbox)) => {
            // Off this thread, which may be the one that draws: asking looks at every window.
            let app = app.clone();
            std::thread::spawn(move || crate::browser::asking::offered(&app, &sandbox));
        }
        // The page asked the platform to wake its sandbox: one asleep on this computer is started now rather than on
        // the keeper's next poll (sandbox_wakes.rs). Nothing is shown; the page draws the wake itself.
        Some(Link::SandboxWakes) => crate::sandbox_wakes::requested(),
        // A folder of this computer becoming a project of a hosted sandbox: bound to the folder this app parked
        // for it and run here, with no screen of the app's in between (project.rs `sync_project`).
        Some(Link::Sync(args)) if args.project.is_some() => {
            crate::project::sync_project(app, args);
        }
        // The sync dialog's enrollment, handed over so the folder can be picked in a system dialog
        // rather than typed into a one-liner. App-source only by construction (setup_link.rs), so unlike a
        // setup there is nothing to confirm here: the SPA's own button said what it does, and the picker
        // and its confirmation are still ahead (This device, src/device/useDevice.ts).
        Some(Link::Sync(args)) => {
            *app.state::<crate::state::AppState>()
                .pending_sync
                .lock()
                .unwrap() = Some(args);
            to_main_window(app, "desktop://pending-sync");
        }
        // Asked for by link rather than by a window's press: the page's own road back in, so it ends there, the
        // workspace's or the one in Intentic Browser's window (browser/editor.rs).
        Some(Link::SignIn { switch_account }) => {
            let asked_in = source
                .window()
                .filter(|label| crate::browser::editor::is(label))
                .map(str::to_string);
            if let Err(error) = crate::auth::start(app, switch_account, asked_in) {
                eprintln!("{error}");
            }
        }
        Some(Link::Auth(args)) => crate::auth::complete(app, &args),
        // The banner's button. Nothing is parked and no face is swapped: the bytes are already on this machine
        // (update.rs), so this either installs and comes back, or opens the download page for a copy that
        // cannot install anything.
        Some(Link::Update) => crate::update::act(app),
        Some(Link::AnalyticsConsent(allow)) => {
            crate::launch::set_analytics_consent(if allow { "allow" } else { "deny" });
            let _ = tauri::Emitter::emit(app, "desktop://analytics-consent", allow);
        }
        // The workspace's way back to this computer: This device (a setup page's way back to the run it handed over,
        // a sandbox's "restart in the app"), the folder itself (the sandbox switcher's "This computer"), or its Agents
        // (Home's first run's "Open This computer"). Wearing the rail the workspace had at the press, when it says it
        // (the web's local/railArrival.ts).
        Some(Link::Launcher {
            to: to @ (LauncherTo::Files { .. } | LauncherTo::Agents { .. }),
        }) => show_home_at(app, Press::by(Asked::Page), launcher_route(to).as_deref()),
        Some(Link::Launcher {
            to: LauncherTo::Device,
        }) => show_device(app, Press::by(Asked::Page)),
        // A sign-in that began on a folder, redeemed (auth.rs `complete_path`): a folder waiting on the sign-in finds it
        // now. The reader stays where they are: the folder's own card and both faces' rails say what its setup does next.
        // _(2026-10-26) This put the main window back in front on its folder's way to a sandbox, whatever the reader was
        // looking at, and a folder window over it._
        Some(Link::Launcher {
            to: LauncherTo::Agent,
        }) => crate::folder_setup::kick(),
        // The workspace's own runs and answers (processes.rs): runs only it holds, told so This computer draws them too,
        // and the reader's answer to a run, given on the page it is drawn on.
        Some(Link::Process(ProcessLink::Report(report))) => {
            crate::processes::report_from_workspace(app, *report)
        }
        Some(Link::Process(ProcessLink::Clear(id))) => {
            crate::processes::clear_from_workspace(app, &id)
        }
        Some(Link::Process(ProcessLink::Hello)) => crate::processes::hello(app),
        Some(Link::ProcessAct { id, act, need }) => {
            crate::processes::act(app, &id, &act, need.as_deref())
        }
        // The setup page took this sandbox to a machine of ours, or its reader called the install off there. Nothing is
        // shown or swapped: the reader stays on that page. Off this thread, since a stop ends the run's whole tree.
        Some(Link::SetupStop { sandbox_id }) => {
            let setups = app
                .state::<crate::handed_setup::HandedSetups>()
                .inner()
                .clone();
            std::thread::spawn(move || setups.stop_for_page(&sandbox_id));
        }
        // The workspace's account and sandboxes, for the local windows to show (state.rs `remember_roster`). Nothing
        // is shown now: the page sends it whenever either changes, not because the reader asked for anything.
        Some(Link::Roster(told)) => {
            // A sandbox the account lists no more: its folders' records and this machine's sync of it go (project.rs).
            // An empty list for the account already named is no proof of that, and keeps the rows held, in the file
            // and in every window (project.rs `roster_to_keep`).
            let before = app.state::<AppState>().roster();
            let was = before.account.as_ref().map(|account| account.email.clone());
            let roster = crate::project::roster_to_keep(&before, told);
            let listed_before = before.clone();
            crate::project::roster_changed(app, before, roster.clone());
            app.state::<AppState>().remember_roster(roster.clone());
            // Which of them are the account's own is what Passwords gives them a password by (keyring.rs).
            crate::keyring::told_sandboxes(&roster);
            // A pinned sandbox the account lists for the first time here has its tab (browser/pinned.rs).
            crate::browser::pinned::listed(app, &listed_before);
            let _ = tauri::Emitter::emit(app, "desktop://roster", &roster);
            // Signed out, nobody's sandboxes stand any way at all (presence.rs).
            if roster.account.is_none() {
                crate::presence::heard(app, Vec::new());
                crate::browser::pinned_apps::keep_only(app, &[]);
                crate::browser::own_folders::forget(app);
            }
            // Whose each folder's sandbox is follows who is signed in (local.rs).
            crate::local::holders_changed(app);
            // Who is signed in is what a folder's sandbox waits for (folder_setup.rs).
            crate::folder_setup::account_changed();
            // Intentic Browser's strips draw the same list, and its editor's pages are signed in as this one is.
            if was != roster.account.as_ref().map(|account| account.email.clone()) {
                crate::browser::editor::account_changed(app, source.window());
            }
            crate::browser::editor::retell(app);
            if let Some(account) = &roster.account {
                crate::browser::pinned::signed_in(app, &account.email);
            }
            // The first to sign in at a computer gets the sandbox it came with (own_sandbox.rs).
            crate::own_sandbox::roster_told(app);
        }
        // How each of those sandboxes stands, for the local windows' rails (presence.rs).
        Some(Link::Presence(told)) => crate::presence::heard(app, told),
        // The apps in one the person pinned, for a new tab of Intentic Browser's (browser/pinned_apps.rs).
        Some(Link::Apps { sandbox, list }) => {
            crate::browser::pinned_apps::heard(app, &sandbox, list);
        }
        // The folders of the one this computer came with, for the same (browser/own_folders.rs).
        Some(Link::Folders { sandbox, list }) => {
            crate::browser::own_folders::heard(app, &sandbox, list);
        }
        // What a download goes to a sandbox on (browser/downloads/pass.rs).
        Some(Link::SendPass(passed)) => {
            if let Some(page) = source.window() {
                crate::browser::downloads::pass::heard(app, page, passed);
            }
        }
        // The workspace tab's mark, for the app's icon (badge.rs); its notifications, for the system's (notice.rs).
        Some(Link::Badge(args)) => crate::badge::show(app, args, source.window()),
        Some(Link::Notice(NoticeVerb::Show(args))) => {
            let from = local_window(source).map(|label| crate::notice::LocalPage::of(app, label));
            crate::notice::show_from(app, args, from);
        }
        Some(Link::Notice(NoticeVerb::Withdraw(key))) => {
            crate::notice::withdraw_from(app, &key, local_window(source));
        }
        Some(Link::Notice(NoticeVerb::Clear)) => crate::notice::clear(app, local_window(source)),
        Some(Link::Notice(NoticeVerb::Open(token))) => crate::notice::open(app, &token),
        Some(Link::Notice(NoticeVerb::Status)) => {
            if let Some(window) = source.window() {
                crate::notice::status(app, window);
            }
        }
        // The workspace's listening for its wake word: for the tray's rows and the next launch (wake.rs).
        Some(Link::Wake(args)) => crate::wake::reported(app, args),
        // The page saying what light it is drawn in; about this app's faces, not the workspace window.
        Some(Link::Window(WindowVerb::Mode(mode, look))) => announced(app, mode, look),
        // The preferences that follow the account, carried between the app's pages (prefs.rs).
        Some(Link::Window(WindowVerb::Prefs(values))) => {
            if let Some(window) = source.window() {
                super::prefs::heard(app, window, values);
            }
        }
        // Work of the page's a restart would end, whatever window it is in (update/quiet.rs).
        Some(Link::Window(WindowVerb::Holds(holds))) => {
            if let Some(window) = source.window() {
                crate::update::page_holds(window, holds);
            }
        }
        // This computer's own sandbox, to be made after all (own_sandbox.rs).
        Some(Link::Window(WindowVerb::OwnAgain)) => crate::own_sandbox::pressed(app),
        // The page's own title bar, working the window it is drawn in (`work_the_window`). Nothing is parked
        // and no face is swapped: these are presses on one window, answered on that window — and only a window
        // of the app's own sends them (`parse_link`).
        Some(Link::Window(verb)) => {
            let Some(window) = source.window() else {
                return;
            };
            work_the_window(app, window, verb);
        }
        // A local window asking for a dialog or the file manager, about its own folder (local.rs).
        // The workspace saying what became of the first task the app handed it (first_task.rs).
        Some(Link::FirstTask(args)) => crate::first_task::on_link(app, args),
        // Repair, opened on this computer from the recovery panel, a page or the system (repair.rs).
        Some(Link::Repair(args)) => crate::repair::on_link(app, args),
        // Passwords, opened from the hosted editor's "Manage on this computer" or a want row (keyring.rs).
        Some(Link::Passwords { entry, requests }) => {
            crate::keyring::on_link(app, entry.as_deref(), requests)
        }
        // The hosted page could not reach the platform and offers this computer's sandboxes (machine_face.rs): its
        // window goes to the app's copy of the editor on them, as the offline page's button sends it. A build without
        // that copy never told the page `machineFace`, and drops a link that says otherwise.
        Some(Link::MachineFace) if crate::machine_face::FACE_BUILT => {
            super::show_machine_face_from(app, Press::by(Asked::Page), None, None);
        }
        Some(Link::MachineFace) => {}
        Some(Link::Local(verb)) => {
            if let Source::Files { window } = source {
                crate::local::act(app, window, verb);
            }
        }
        None => {}
    }
}

/// Does `work`, which changes this computer, for page `window`: at once where that is a page of the app's, and once the
/// person has said yes to `asks` outside of the browser where it is drawn by one kept apart.
fn vouched(
    app: &AppHandle,
    window: &str,
    asks: Asks,
    work: impl FnOnce(&AppHandle) + Send + 'static,
) {
    if !crate::seams::browser().is_apart(app, window) {
        return work(app);
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if super::ask_card::ask(&app, &asks) {
            work(&app);
        }
    });
}

/// The machine an address is of, as the person is shown it. Pure.
fn host_of(url: &str) -> String {
    let host = tauri::Url::parse(url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string));
    host.unwrap_or_else(|| url.to_string())
}

/// The local window a link came from, by label: whose agents a notification is about (notice.rs).
fn local_window(source: Source<'_>) -> Option<&str> {
    match source {
        Source::Files { window } => Some(window),
        Source::App { .. } | Source::External => None,
    }
}

/// The screen of This computer `launcher?to=files|agents` takes it to: its folder, or its Agents, wearing the rail the
/// workspace had at the press when the link says it (`?rail=`, the web's local/railArrival.ts). None for a launcher link
/// that names no such screen. Pure.
fn launcher_route(to: LauncherTo) -> Option<String> {
    let (route, rail) = match to {
        LauncherTo::Files { rail } => (FILES_ROUTE, rail),
        LauncherTo::Agents { rail } => (AGENTS_ROUTE, rail),
        LauncherTo::Device | LauncherTo::Agent => return None,
    };
    Some(match rail {
        Some(rail) => format!("{route}?rail={}", rail.word()),
        None => route.to_string(),
    })
}

/// Work parked for the main window, which takes it: told now when its page is up, else that page built where nobody
/// sees it, which takes what is parked as it starts (useDevice.ts `takeParkedWork`).
fn to_main_window(app: &AppHandle, event: &str) {
    if crate::frame::face(app, HOME).is_none() {
        crate::local::open_home_hidden_later(app);
        return;
    }
    let _ = tauri::Emitter::emit(app, event, ());
}

/* A SETUP THIS APP NEVER SAW ITS OWN WINDOW ASK FOR — so ask, before anything runs. */
fn confirm_setup(app: &AppHandle, args: SetupArgs) {
    let sync = match args.sync_dir.as_deref() {
        Some(dir) => {
            format!("\n\nIt will also keep {dir} on this device in sync with that sandbox.")
        }
        None => String::new(),
    };
    let handle = app.clone();
    app.dialog()
        .message(format!(
            "Something asked Intentic to set up a sandbox on this device.\n\n\
             That starts a container here and publishes it on the internet, where it is reachable by whoever \
             the setup link came from.{sync}\n\n\
             Intentic sets itself up from its own window, so nothing you did in the app asked for this. \
             If you were not expecting it, cancel.",
        ))
        .title("Set up a sandbox on this device?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Set up".into(),
            "Cancel".into(),
        ))
        .show(move |confirmed| {
            if confirmed {
                crate::handed_setup::app::hand_over(&handle, args);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::setup_link::Rail;

    /// The rail's "This computer" lands on the folder and Home's first run's on Agents, each wearing the rail the
    /// workspace had; This device and a sign-in's redemption are no screen of this kind.
    #[test]
    fn the_launcher_takes_this_computer_to_the_screen_its_link_names() {
        assert_eq!(
            launcher_route(LauncherTo::Files { rail: None }).as_deref(),
            Some("/workspace")
        );
        assert_eq!(
            launcher_route(LauncherTo::Files {
                rail: Some(Rail::Folded)
            })
            .as_deref(),
            Some("/workspace?rail=folded")
        );
        assert_eq!(
            launcher_route(LauncherTo::Agents {
                rail: Some(Rail::Unrolled)
            })
            .as_deref(),
            Some("/agents?rail=unrolled")
        );
        assert_eq!(
            launcher_route(LauncherTo::Agents { rail: None }).as_deref(),
            Some("/agents")
        );
        assert_eq!(launcher_route(LauncherTo::Device), None);
        assert_eq!(launcher_route(LauncherTo::Agent), None);
    }
}
