mod account;
mod activation;
mod agent_install;
mod agent_status;
mod agents;
mod auth;
mod autostart;
mod badge;
mod bindings;
mod browser;
mod changes;
mod cli_path;
mod commands;
mod desktop_entry;
mod device_pair;
mod drop_copy;
mod engine;
mod engine_keeper;
mod failure_facts;
mod first_task;
mod fix;
mod folder_setup;
mod found;
mod frame;
mod handed_setup;
mod host_agents;
mod install_funnel;
mod keyring;
mod labels;
mod launch;
mod link_handler;
mod local;
mod machine;
mod machine_face;
mod microphone;
mod new_sandbox;
mod notice;
mod offline;
mod onboarding;
mod os;
mod os_settings;
mod own_sandbox;
mod page_process;
#[cfg(target_os = "linux")]
mod page_sandbox;
mod picker;
mod prefetch;
mod presence;
mod processes;
mod project;
#[cfg(target_os = "linux")]
mod rendering;
mod repair;
mod resume;
mod sandbox_wakes;
mod scripts;
mod seams;
mod setup_bar;
mod setup_link;
mod setup_move;
mod setup_progress;
mod shell;
mod shown;
mod sidecar;
mod state;
#[cfg(target_os = "linux")]
mod sway;
mod terminals;
mod tls;
mod update;
mod wake;
mod webview_sync;
mod windows;

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{
    CheckMenuItemBuilder, Menu, MenuBuilder, MenuItem, MenuItemBuilder, PredefinedMenuItem,
};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, RunEvent, Wry};

/// Every `intentic://` link — intercepted webview navigation, OS deep link, or second-instance argv — funnels
/// through here, carrying which of those it was: only the first is a link this app watched its own window ask
/// for, and `setup_link::Source` is what that distinction buys.
pub(crate) fn handle_intentic_link(app: &AppHandle, link: &str, source: setup_link::Source<'_>) {
    windows::links::handle_link(app, link, source);
}

/// Open the platform's sign-in page in the default browser (see auth.rs): the local shell's way to agents. It asks for
/// the chooser only when told to switch (Home's way onto a folder another account's sandbox syncs), as the link
/// `intentic://signin?switch=1` does.
///
/// Which window pressed it decides where the reader lands afterwards: any window but the workspace is a local one —
/// a folder's — and a sign-in asked for there is a sign-in about that folder, so it hands them back to this
/// computer's face rather than to the account's sandbox list (auth.rs `complete_path`).
#[tauri::command]
fn sign_in(
    app: AppHandle,
    window: tauri::Webview,
    switch_account: Option<bool>,
) -> Result<(), String> {
    let asked_in = (window.label() != windows::WORKSPACE).then(|| window.label().to_string());
    // A switch (Home's "Switch to …" on a folder of another account): the sign-in page asks which account rather than
    // answering with the one the browser holds (the web's DesktopAuth.vue `picking`).
    auth::start(&app, switch_account.unwrap_or(false), asked_in)
}

/// Whether a launch has work for the main window before anyone looks at it (a setup parked across a restart, whose card
/// it draws; an engine asleep under a sandbox of this computer), so its page is built out of sight when the launch opens
/// another face, or none (a launch at sign-in). Pure.
const fn work_for_main_window(parked: bool, hosts_sandboxes: bool, engine_listening: bool) -> bool {
    parked || (hosts_sandboxes && !engine_listening)
}

/// A row of the tray's menu: the reader's press, naming where it goes (windows/present.rs).
const TRAY: windows::present::Press = windows::present::Press::by(windows::present::Asked::Tray);

pub fn run() {
    // First of all, while this is the process's only thread: WebKit told to draw without compositing where OpenGL
    // renders in software (rendering.rs), an environment variable read once WebKit starts.
    #[cfg(target_os = "linux")]
    rendering::choose();
    // The same way, WebKit told to sandbox each page's process where this computer can (page_sandbox.rs).
    #[cfg(target_os = "linux")]
    page_sandbox::choose();
    // Before anything else: a stuck copy is cleared before the single-instance plugin would wait on it, and this
    // launch writes down how far it gets (launch.rs).
    launch::begin();
    // Before GTK takes it for the first window: this launch's activation token, for the running copy if this is a
    // second launch (activation.rs).
    activation::keep_launch_token();
    // Who the desktop app asks of the layers over it (seams.rs).
    seams::answered_by(&browser::answers::Answers, &shell::Answers);
    // Before any plugin: the updater installs ring as the process's TLS provider if it finds none (tls.rs).
    tls::install_provider();
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Rust-side opening only. The plugin's default injects a click listener into EVERY webview that takes
        // `target="_blank"` and Ctrl/Shift-click with `preventDefault` and then invokes `plugin:opener|open_url` —
        // an IPC command no capability here grants, and the workspace window is remote content that gets none by
        // design. So every press it took died as `not allowed by ACL` with nothing on screen. The page answers both
        // shapes itself (`_editor/web`, `environments/desktop.ts`), which is the road the new-window handler hears.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(page_process::plugin())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build());

    #[cfg(any(target_os = "linux", target_os = "windows"))]
    {
        builder = builder
            // A second launch carrying a link IS the OS delivering that link, and the deep-link plugin below
            // forwards the same argv to `on_open_url` — so handling it here as well runs every external link
            // twice. This decides one thing: whether the second launch was a bare one.
            .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
                if argv.iter().any(|arg| arg.starts_with("intentic://")) {
                    return;
                }
                // A launch at sign-in (autostart.rs) that finds the app already up: in the tray is all it asks for.
                if argv.iter().any(|arg| arg == autostart::ARG) {
                    return;
                }
                // The resume entry's launch (resume.rs) finding the app already up, started at the same sign-in by the
                // start at login: that launch has the parked setup it came for.
                if argv.iter().any(|arg| arg == resume::ARG) {
                    return;
                }
                // Intentic Browser's own entry in the system, or a link the system opens with it.
                if browser::open_args(app, argv.iter().skip(1).cloned()) {
                    return;
                }
                // A double-click on a document, or "Open with Intentic" on a folder, while the app is up.
                if local::open_args(
                    app,
                    argv.into_iter().skip(1),
                    Some(std::path::Path::new(&cwd)),
                ) {
                    return;
                }
                // A bare second launch is the app being asked for: what the tray's "Open Intentic" opens.
                windows::show_last_face(
                    app,
                    windows::present::Press::by(windows::present::Asked::SecondLaunch),
                );
            }))
            .plugin(tauri_plugin_deep_link::init());
    }

    let app = builder
        .invoke_handler(tauri::generate_handler![
            sign_in,
            commands::desktop_info,
            browser::browser_state,
            browser::browser_act,
            browser::browser_place,
            browser::browser_picture,
            browser::browser_focus_page,
            browser::browser_history,
            browser::browser_elsewhere,
            browser::browser_reading,
            browser::browser_reading_picture,
            browser::browser_forget,
            browser::browser_icons,
            browser::browser_menu_words,
            browser::browser_dark,
            browser::browser_dark_site,
            browser::browser_blocker,
            browser::browser_blocker_site,
            browser::translate::browser_translation,
            browser::translate::browser_translate,
            browser::translate::browser_translation_part,
            browser::translate::browser_translated,
            browser::browser_suggest,
            browser::browser_window,
            browser::browser_permissions,
            browser::browser_permit,
            browser::browser_answer,
            browser::browser_log_in,
            browser::browser_restart,
            browser::browser_h264,
            browser::browser_h264_licence,
            browser::browser_stop_sharing,
            browser::playing::browser_playing,
            browser::playing::browser_play,
            browser::browser_clear_site,
            browser::accounts::browser_account_add,
            browser::accounts::browser_account_rename,
            browser::accounts::browser_account_remove,
            browser::browser_extensions,
            browser::browser_extension_offer,
            browser::browser_extension_add,
            browser::browser_extension_turn,
            browser::browser_extension_remove,
            browser::browser_extension_open,
            browser::browser_passwords,
            browser::browser_agents,
            browser::browser_allow_agents,
            browser::browser_pause_agents,
            browser::asking::browser_watch_agents,
            browser::asking::browser_answer_agents,
            browser::sandboxes::browser_disconnect_sandbox,
            browser::sandboxes::browser_connect_sandbox,
            browser::send::browser_send,
            browser::downloads::browser_downloads,
            browser::downloads::browser_download_act,
            browser::downloads::browser_downloads_clear,
            browser::downloads::send::browser_download_send,
            browser::editor::browser_roster,
            browser::browser_script_code,
            browser::browser_script_turn,
            browser::browser_script_remove,
            browser::browser_clear_agent_activity,
            terminals::terminals_list,
            terminals::terminal_attach,
            terminals::terminal_say,
            terminals::terminal_close,
            terminals::own_terminal,
            terminals::own_terminal_set,
            machine_face::machine_face,
            machine_face::machine_face_renew,
            machine_face::machine_face_wake,
            machine_face::machine_face_online,
            commands::docker_ready,
            commands::docker_listening,
            commands::docker_start,
            commands::docker_open,
            commands::hosts_sandboxes,
            commands::take_pending_recreate,
            fix::take_pending_fix,
            fix::sandbox_fix,
            commands::take_pending_sync,
            commands::sync_run,
            commands::folder_entries,
            commands::run_stop,
            commands::reveal_log,
            commands::open_url,
            handed_setup::app::handed_setup,
            handed_setup::app::handed_setup_act,
            handed_setup::app::handed_setup_words,
            commands::sandbox_list,
            commands::sandbox_power,
            commands::sandbox_recreate,
            commands::sandbox_shape,
            commands::docker_engine,
            commands::sandbox_remove,
            commands::sandbox_logs,
            commands::machine_report,
            commands::machine_restart,
            // The keyring on this computer, the Passwords view (keyring.rs).
            keyring::keyring_status,
            keyring::keyring_list,
            keyring::keyring_setup,
            keyring::keyring_remove,
            keyring::keyring_share,
            keyring::keyring_unshare,
            keyring::keyring_unlock,
            keyring::keyring_lock,
            keyring::keyring_upgrade,
            keyring::keyring_start,
            keyring::keyring_reset,
            keyring::keyring_app,
            keyring::keyring_save_recovery,
            commands::workspace_open,
            machine_face::local_sandbox_open,
            commands::home_facts,
            processes::process_report,
            processes::process_clear,
            processes::processes_list,
            processes::process_act,
            new_sandbox::new_sandbox_offers,
            new_sandbox::new_sandbox_create,
            commands::fit_to_content,
            windows::ask_card::ask_yes,
            windows::quit_card::quit_card_answer,
            // The link card's strip on Intentic OS's screen (windows/link_card.rs): Back and Close.
            windows::link_card::link_card_act,
            // The system settings' opening from This device.
            windows::system_settings::system_settings_open,
            windows::system_settings::system_settings_leads,
            windows::own_tab_shows,
            windows::own_tab_done,
            // The app's own file picker on Intentic OS (picker.rs): its card's three, and a page's own pick.
            picker::picker_places,
            picker::picker_list,
            picker::picker_answer,
            picker::pick_path,
            commands::settings_get,
            commands::settings_set,
            commands::update_state,
            commands::update_install,
            local::local_pick,
            local::local_point,
            local::local_open_path,
            local::local_recents,
            local::local_forget_recent,
            local::local_unlink_folder,
            local::local_roster,
            presence::local_presence,
            local::local_title,
            account::account_relay,
            project::project_preview,
            project::project_create,
            // A folder's own sandbox, made on its press (folder_setup.rs).
            folder_setup::folder_setups,
            folder_setup::folder_setup_retry,
            folder_setup::folder_setup_check,
            folder_setup::folder_setup_end_session,
            folder_setup::folder_setup_dismiss,
            found::found_on_machine,
            agents::machine_agents,
            // FIRST RUN (2026-10-09): this PC's check, download and setup (onboarding.rs).
            onboarding::onboarding_state,
            onboarding::onboarding_recheck,
            onboarding::onboarding_set_up,
            onboarding::onboarding_pause,
            onboarding::onboarding_restart,
            onboarding::onboarding_sign_out,
            // The first task, kept until its folder's own sandbox has the folder in (first_task.rs).
            first_task::first_task_read,
            first_task::first_task_queue,
            first_task::first_task_clear,
            first_task::first_task_pick_folder,
            first_task::first_task_take_draft,
            // Agents on this computer itself (host_agents.rs): a first message waiting for a window.
            host_agents::host_agents_take_draft,
            // Repair, the agent that runs on this computer outside every sandbox (repair.rs).
            repair::repair_state,
            repair::repair_start,
            repair::repair_send,
            repair::repair_answer,
            repair::repair_reset,
            // Which engine this PC's sandboxes run on, and the move to the other (engine.rs).
            engine::engine_status,
            engine::engine_move,
            engine::engine_prefer,
            engine::engine_cleanup,
            // When the engine runs, and Stop or Start now (engine.rs, engine_keeper.rs).
            engine::engine_mode_set,
            engine::engine_stop_now,
            engine::engine_start_now,
            // Intentic OS: this computer's system, and the changes This device makes to it (os.rs).
            os::os_status,
            os::os_update_check,
            os::os_update,
            os::os_rollback,
            os::os_reboot,
            os::os_reboot_to_recovery,
            os::os_show_recovery_key,
            os::os_shutdown,
            os::os_channel,
            shell::lock::os_lock_status,
            shell::lock::os_lock_set_pin,
            shell::lock::os_lock_off,
            shell::lock::os_lock_skip,
            shell::screen::os_screen_status,
            shell::screen::os_screen_allow,
            shell::screen::os_screen_device,
            #[cfg(target_os = "linux")]
            shell::capture::capture_scene,
            #[cfg(target_os = "linux")]
            shell::capture::capture_picture,
            #[cfg(target_os = "linux")]
            shell::capture::capture_drawn,
            #[cfg(target_os = "linux")]
            shell::capture::capture_leave,
            #[cfg(target_os = "linux")]
            shell::capture::capture_set,
            #[cfg(target_os = "linux")]
            shell::capture::capture_choose,
            #[cfg(target_os = "linux")]
            shell::capture::capture_take,
            #[cfg(target_os = "linux")]
            shell::capture::capture_marks,
            #[cfg(target_os = "linux")]
            shell::capture::capture_keep,
            #[cfg(target_os = "linux")]
            shell::capture::capture_page,
            #[cfg(target_os = "linux")]
            shell::capture::capture_counts,
            #[cfg(target_os = "linux")]
            shell::capture::capture_record,
            #[cfg(target_os = "linux")]
            shell::capture::capture_stop,
            #[cfg(target_os = "linux")]
            shell::capture::capture_colour,
            #[cfg(target_os = "linux")]
            shell::capture::capture_act,
            // Intentic OS: this computer's network, Bluetooth, sound, screens, keyboard and drives (os_settings.rs).
            os_settings::os_network_status,
            os_settings::os_wifi_list,
            os_settings::os_wifi_connect,
            os_settings::os_wifi_forget,
            os_settings::os_wifi_radio,
            os_settings::bluetooth::os_bluetooth_status,
            os_settings::bluetooth::os_bluetooth_switch,
            os_settings::bluetooth::os_bluetooth_look,
            os_settings::bluetooth::os_bluetooth_look_end,
            os_settings::bluetooth::os_bluetooth_pair,
            os_settings::bluetooth::os_bluetooth_pair_next,
            os_settings::bluetooth::os_bluetooth_pair_stop,
            os_settings::bluetooth::os_bluetooth_connect,
            os_settings::bluetooth::os_bluetooth_disconnect,
            os_settings::bluetooth::os_bluetooth_forget,
            os_settings::os_sound_status,
            os_settings::os_sound_set,
            os_settings::os_sound_outputs,
            os_settings::os_sound_output,
            os_settings::os_sound_inputs,
            os_settings::os_sound_input,
            os_settings::os_sound_set_input,
            os_settings::os_display_list,
            os_settings::os_display_set,
            os_settings::brightness::os_brightness_status,
            os_settings::brightness::os_brightness_set,
            os_settings::games::os_games_status,
            os_settings::games::os_games_set,
            os_settings::os_keyboard_status,
            os_settings::os_keyboard_layouts,
            os_settings::os_keyboard_set,
            os_settings::os_pointer_status,
            os_settings::os_pointer_set,
            os_settings::os_pointer_visibility,
            os_settings::power::os_power_state,
            os_settings::power::os_power_set,
            os_settings::power::os_power_rest,
            os_settings::power::os_power_sleep,
            os_settings::os_clock_status,
            os_settings::os_time_zones,
            os_settings::os_time_zone_set,
            os_settings::usage::os_telemetry_show,
            os_settings::usage::os_telemetry_set,
            os_settings::usage::os_telemetry_capture,
            os_settings::os_drives_list,
            os_settings::os_drives_seen,
            os_settings::os_drive_words,
            os_settings::os_drive_files,
            os_settings::os_drive_import,
            os_settings::os_drive_eject,
        ])
        .setup(|app| {
            // The plugins are up, the single-instance handoff among them: this launch is the copy that runs.
            launch::reached(launch::Stage::Ready);
            app.manage(state::AppState::load(app.handle())?);
            #[cfg(target_os = "linux")]
            windows::toolkit::wear(app.handle());
            app.manage(auth::PendingAuth::default());
            app.manage(update::UpdateState::default());
            app.manage(local::LocalFiles::default());
            app.manage(found::FoundCache::default());
            app.manage(sidecar::Sidecar::default());
            app.manage(browser::Browser::load(app.handle())?);
            #[cfg(target_os = "linux")]
            browser::engine::renew(app.handle());
            app.manage(browser::sandboxes::Sandboxes::load(app.handle())?);
            app.manage(browser::asking::Asking::default());
            app.manage(browser::scripts::Scripts::load(app.handle())?);
            app.manage(terminals::Terminals::default());
            app.manage(badge::Badge::default());
            app.manage(notice::Notices::default());
            app.manage(processes::Processes::default());
            app.manage(folder_setup::FolderSetups::load(app.handle())?);
            // What the last launch parked across a restart with it, before any link this one was started with.
            app.manage(handed_setup::app::load(app.handle())?);
            // Before the tray, whose rows it titles (wake.rs).
            app.manage(wake::Wake::load(app.handle())?);
            create_tray(app.handle())?;
            // Before the first window, which sway is told the place of there.
            shell::start(app.handle());
            // `intentic .` onto PATH, where the installer's own attempt ran out of time (cli_path.rs).
            cli_path::finish_pending(app.handle());
            // After the tray exists: the refresh loop retitles the agent row this row-handle now points at.
            agent_status::start(app.handle());

            #[cfg(any(target_os = "linux", target_os = "windows"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                // Windows: the HKCU key per scheme, best-effort at runtime. Linux: the package's own entry where it
                // starts this program, a per-user one (skipped once its program is gone) where not (link_handler.rs).
                #[cfg(windows)]
                let _ = app.deep_link().register_all();
                #[cfg(target_os = "linux")]
                link_handler::settle();
                let handle = app.handle().clone();
                app.deep_link().on_open_url(move |event| {
                    for url in event.urls() {
                        handle_intentic_link(&handle, url.as_str(), setup_link::Source::External);
                    }
                });
                // A COLD start: the OS starts the app with the link in argv (that is the whole Linux/Windows
                // deep-link mechanism — there is no running process to deliver it to). The plugin reads argv
                // during ITS OWN setup, which is over before the listener above exists, so the event it emits
                // there is announced to an empty room. Nothing replays it — `on_open_url` is a plain listener —
                // and the link a first-time user clicked would be silently dropped. What the plugin kept is the
                // url itself, so ask for it.
                if let Ok(Some(urls)) = app.deep_link().get_current() {
                    for url in urls {
                        handle_intentic_link(
                            app.handle(),
                            url.as_str(),
                            setup_link::Source::External,
                        );
                    }
                }
            }

            // Air-gapped installs and executable smoke tiers can disable the one background request this
            // process otherwise makes independently of the workspace origin. Everything else this app does
            // about its own version — the schedule, the silent download, the install on the way out — is
            // behind this switch, so a tier that sets it gets a process that never touches the network.
            if std::env::var_os("INTENTIC_DISABLE_UPDATE_CHECK").is_none() {
                update::start(app.handle());
            }

            // The app back on an update it took by itself (update/quiet.rs): into the tray it left, and with the arguments of
            // the launch before it, whose documents the reader closed since.
            let returned = update::returned(app.handle());

            // A COLD start on a document or a folder (a double-click, "Open with Intentic"): its window is what
            // this launch is for, so no face opens beside it.
            // One that asks for the browser likewise.
            let opened_local = returned.is_none()
                && (browser::open_args(app.handle(), std::env::args().skip(1))
                    || local::open_args(
                        app.handle(),
                        std::env::args().skip(1),
                        std::env::current_dir().ok().as_deref(),
                    ));

            // A launch at sign-in, which the reader asked for once, from the tray (autostart.rs).
            let background =
                returned.is_some() || std::env::args().any(|arg| arg == autostart::ARG);

            /* BEFORE the link, nothing opens. */
            if app.webviews().is_empty() && !opened_local {
                let state = app.state::<state::AppState>();
                let launch = windows::present::Press::by(windows::present::Asked::Launch);
                // A launch at sign-in puts nothing on screen: it is the app going into the tray, not somebody asking.
                // Any other opens what a bare second launch and the tray's "Open Intentic" open: the last face, or This
                // computer's Agents where the workspace has no sandbox to open (state.rs `opening`).
                if !background {
                    windows::show_last_face(app.handle(), launch);
                }
                // The engine is asked for by its socket, never by `docker info`, which would hold the first window of
                // the launch for tens of seconds on exactly the machines this is about (scripts.rs). The main window's
                // page takes what is parked for it and wakes the engine (src/device/useDevice.ts), its runs on both
                // faces' rails; one this launch did not show is built out of sight for it.
                let work = work_for_main_window(
                    app.state::<handed_setup::HandedSetups>().parked(),
                    state.hosts_sandboxes(),
                    scripts::engine_listening(),
                );
                if work && frame::face(app.handle(), windows::HOME).is_none() {
                    local::open_home_hidden_later(app.handle());
                }
            }
            browser::resume(app.handle());
            #[cfg(target_os = "linux")]
            browser::default_app::settle(app.handle());
            let windowed = !app.webviews().is_empty();
            if windowed {
                launch::reached(launch::Stage::Window);
            } else if background {
                // The tray is all a launch at sign-in puts in front of anyone, and it is up: this launch has done what
                // it was started for, and is no stalled launch for the next one to report (launch.rs).
                launch::reached(launch::Stage::Shown);
            }
            // A page that was listening for its wake word when the app last ran goes on listening, in the workspace
            // loaded hidden (wake.rs); after the window this launch put up has had its first paint, when it put one up.
            wake::resume_on_launch(
                app.handle(),
                std::time::Duration::from_secs(if windowed { 3 } else { 0 }),
            );
            // The workspace's page as well where it was in the tray before such an update: it carries the sandboxes'
            // notifications, which would otherwise stop until somebody opened the app.
            if returned.is_some_and(|returned| returned.workspace) {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move { windows::load_workspace_hidden(&handle) });
            }
            launch::opened(if frame::face(app.handle(), windows::WORKSPACE).is_some() {
                "workspace"
            } else if frame::face(app.handle(), windows::HOME).is_some() {
                "home"
            } else if opened_local {
                "local"
            } else {
                "tray"
            });
            // What earlier launches left to report (a launch that never showed a window, a panic), sent off this thread.
            launch::send_reports(app.handle());
            // Each folder's own sandbox, made on its press by a thread of its own rather than any window
            // (folder_setup.rs): a setup the last quit cut short is picked up here.
            onboarding::begin(app.handle());
            // The sandbox an Intentic OS came with: its image before anybody signed in (own_sandbox.rs).
            own_sandbox::begin(app.handle());
            // The machine agent, put in place on a computer that has none, so a first folder's sync does not wait on
            // its download (agent_install.rs).
            agent_install::begin(app.handle());
            folder_setup::start(app.handle());
            // Intentic's engine, started again when it stops while this app runs (engine_keeper.rs).
            engine_keeper::start(app.handle());
            // On Intentic OS, the drives a person plugs in, watched and told to every window (os_settings.rs).
            os_settings::start(app.handle());
            // What earlier runs left on disk (2026-10-05): run transcripts past the newest few (scripts.rs), and the paths
            // files of bring-backs (project.rs) and the archives of drops (drop_copy.rs) a crash cut short. Off the
            // launch's thread: it is a folder or two read.
            let sweeping = app.handle().clone();
            std::thread::spawn(move || {
                scripts::prune_logs();
                project::sweep_paths_files(&sweeping);
                drop_copy::sweep_stage_folders(&std::env::temp_dir());
                // A sign-in entry with nothing parked for it is taken away, so a launch it made is its last (resume.rs).
                resume::settle(&sweeping);
            });
            // The file server a few seconds in, when a local window is likely: an install that has opened any is likely
            // to again. And where the browser is paired with a sandbox, whose agents reach it through that server.
            if !app.state::<state::AppState>().recents().is_empty()
                || browser::sandboxes::any(app.handle())
            {
                sidecar::start_early(app.handle());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("intentic desktop failed to start");

    /* Quitting is the one moment with nothing to interrupt: the window is going anyway, no script run is being watched. */
    app.run(|app, event| match event {
        // The last window closing is not the app ending: it lives in the tray (a local window closed, a face hidden
        // by its ×). Only Quit, which exits with a code, ends it.
        RunEvent::ExitRequested {
            api, code: None, ..
        } => api.prevent_exit(),
        // Quit, the ×'s "Quit", a restart: a local window with unsaved changes is asked about first, and the exit
        // waits for the answer (windows.rs `hold_quit`).
        RunEvent::ExitRequested {
            api,
            code: Some(code),
            ..
        } => {
            if windows::quit::hold_quit(app, code) {
                api.prevent_exit();
            } else {
                launch::exit_requested(code);
                engine_keeper::exiting(code);
            }
        }
        RunEvent::Exit => {
            // Quitting is not stalling: a launch that ends here is not reported, wherever it got to.
            // tao 0.37.3 calls process::exit after WM_ENDSESSION's LoopDestroyed callback, so
            // cleanup finishes here and no later message can enter a Destroyed runner (tao #1157).
            launch::exited();
            // A folder's setup under way is stopped with all it started, and run again next launch.
            folder_setup::before_exit();
            // Intentic's engine, stopped with the app when the background setting or the quit says so (engine_keeper.rs).
            engine_keeper::before_exit();
            // Nothing the app put up can be answered once it has gone.
            notice::clear_before_exit(app);
            sidecar::shutdown(app);
            // The browser's tabs and history as they stand, for the next run (browser/session.rs).
            browser::before_exit(app);
            // This computer's own shells and what they run (terminals.rs).
            terminals::before_exit(app);
            update::install_on_exit(app);
        }
        _ => {}
    });
}

/// The tray's "Open workspace" row, and whether it is in the menu yet: it is offered only once an account has
/// been seen (state.rs `account_seen`), which can happen while the app runs, so it is inserted then rather than
/// the menu rebuilt — a rebuilt tray menu flickers on Windows and loses whatever the user has open.
///
/// The wake word's two rows and the rule under them come with it (wake.rs): listening is the workspace page's, and an
/// install with no account has no workspace to listen in.
struct TrayWorkspace {
    menu: Menu<Wry>,
    row: MenuItem<Wry>,
    wake_gap: PredefinedMenuItem<Wry>,
    offered: AtomicBool,
}

/// Where the row goes: after "Open Intentic" and "This computer".
const WORKSPACE_ROW_AT: usize = 2;

/// The row the wake word's rows go above: the machine agent's, at the head of the group about this computer.
const AGENT_ROW: &str = "agent";

/// Put "Open workspace" in the tray, once, when an account has been seen (a sign-in, or the workspace shown), and the
/// wake word's rows with it.
pub(crate) fn offer_workspace(app: &AppHandle) {
    let Some(tray) = app.try_state::<TrayWorkspace>() else {
        return;
    };
    if !app.state::<state::AppState>().account_seen() || tray.offered.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Err(error) = tray.menu.insert(&tray.row, WORKSPACE_ROW_AT) {
        tray.offered.store(false, Ordering::SeqCst);
        eprintln!("intentic: the tray could not offer the workspace: {error}");
        return;
    }
    let Some(wake) = app.try_state::<wake::TrayWake>() else {
        return;
    };
    let at = tray.menu.items().ok().and_then(|items| {
        items
            .iter()
            .position(|item| item.id().as_ref() == AGENT_ROW)
    });
    let inserted = match at {
        Some(at) => tray
            .menu
            .insert_items(&[&wake.listen, &wake.pause, &tray.wake_gap], at),
        None => Ok(()),
    };
    if let Err(error) = inserted {
        eprintln!("intentic: the tray could not offer the wake word: {error}");
    }
}

/// The tray's rows for the engine (engine_keeper.rs `TrayEngine`): what runs, Stop or Start, and "Keep running" with the
/// setting's three choices. Their words are put right by `refresh_tray` as soon as the menu is up.
fn engine_tray_rows(
    app: &AppHandle,
) -> tauri::Result<(engine_keeper::TrayEngine, tauri::menu::Submenu<Wry>)> {
    let status = MenuItemBuilder::with_id("engine-status", "Sandboxes…")
        .enabled(false)
        .build(app)?;
    let toggle = MenuItemBuilder::with_id(engine_keeper::ROW_TOGGLE, "Stop sandboxes and engine")
        .build(app)?;
    let always = CheckMenuItemBuilder::with_id(engine_keeper::ROW_ALWAYS, "Always")
        .checked(false)
        .build(app)?;
    let when_open =
        CheckMenuItemBuilder::with_id(engine_keeper::ROW_WHEN_OPEN, "When Intentic is open")
            .checked(false)
            .build(app)?;
    let off = CheckMenuItemBuilder::with_id(engine_keeper::ROW_OFF, "Off")
        .checked(false)
        .build(app)?;
    let keep_running = tauri::menu::SubmenuBuilder::with_id(app, "engine-mode", "Keep running")
        .item(&always)
        .item(&when_open)
        .item(&off)
        .build()?;
    Ok((
        engine_keeper::TrayEngine {
            status,
            toggle,
            always,
            when_open,
            off,
        },
        keep_running,
    ))
}

/// Where the app lives once its window is closed: the × hides a face (the workspace or the main window) rather than
/// ending the app, so `Open Intentic` here is the way back to whichever face was last in use. That is a lot of weight
/// on an icon the user may never have seen, which is why the × asks the first time and names this tray in the asking
/// (windows.rs) — and why `Quit` is offered there too, rather than only here.
fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItemBuilder::with_id("open", "Open Intentic").build(app)?;
    // "This computer", as the workspace's sandbox switcher names the same place: the main window, on this computer's
    // folder, with This device beside it. The id is the one the row has always had.
    let manager = MenuItemBuilder::with_id("manager", "This computer").build(app)?;
    let workspace = MenuItemBuilder::with_id("workspace", "Open workspace").build(app)?;
    /* This app spends most of its life as a tray icon with nothing on screen. */
    let update = MenuItemBuilder::with_id("update", update::checking_row())
        .enabled(false)
        .build(app)?;
    /* The machine agent has no window because it runs headlessly at logon. */
    let agent = MenuItemBuilder::with_id("agent", "Machine agent: checking…").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
    // A folder or a document of this computer, in a window of its own (local.rs): no sandbox, no sign-in.
    // The browser in a window of its own (browser.rs).
    let browser = MenuItemBuilder::with_id("browser", browser::NAME).build(app)?;
    let open_folder = MenuItemBuilder::with_id("open-folder", "Open a folder…").build(app)?;
    let open_file = MenuItemBuilder::with_id("open-file", "Open a file…").build(app)?;
    let repair = MenuItemBuilder::with_id("repair", "Repair Intentic…").build(app)?;
    // Ticked as the system has it, read off this thread just below (autostart.rs).
    let login = CheckMenuItemBuilder::with_id(autostart::ROW, "Start Intentic at login")
        .checked(false)
        .build(app)?;
    // The wake word's rows, and the rule between them and the agent's; in the menu once there is a workspace.
    let wake_rows = wake::tray_rows(app)?;
    let wake_gap = PredefinedMenuItem::separator(app)?;
    // On a PC whose sandboxes run on Intentic's engine, what runs and the setting for it take the login row's place:
    // the setting decides what starts at sign-in, this app included (engine_keeper.rs). Read once, as the menu is built.
    let engine_rows = if cfg!(windows) && engine_keeper::ours() {
        Some(engine_tray_rows(app)?)
    } else {
        None
    };
    let mut builder = MenuBuilder::new(app)
        .item(&open)
        .item(&manager)
        .item(&browser)
        .separator()
        .item(&open_folder)
        .item(&open_file)
        .item(&repair)
        .separator();
    builder = match &engine_rows {
        Some((rows, keep_running)) => builder
            .item(&rows.status)
            .item(&rows.toggle)
            .item(keep_running)
            .separator()
            .item(&agent)
            .item(&update),
        None => builder.item(&agent).item(&update).item(&login),
    };
    let menu = builder.separator().item(&quit).build()?;
    let mut tray = TrayIconBuilder::with_id(badge::TRAY)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .tooltip("Intentic")
        // The pointer on the icon, or a press on it: its menu may open next, so the agent's row is read again.
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                tauri::tray::TrayIconEvent::Enter { .. } | tauri::tray::TrayIconEvent::Click { .. }
            ) {
                agent_status::about_to_look(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => windows::show_last_face(app, TRAY),
            "manager" => windows::show_home(app, TRAY),
            "workspace" => windows::show_workspace(app, TRAY),
            "browser" => {
                browser::open_args(app, [browser::ARG.to_string()]);
            }
            "agent" => windows::show_device(app, TRAY),
            "open-folder" => local::pick(app, true),
            "open-file" => local::pick(app, false),
            "repair" => windows::show_home_route(app, TRAY, "/repair?from=tray"),
            "update" => update::act(app),
            wake::LISTEN_ROW => wake::listen_pressed(app),
            wake::PAUSE_ROW => wake::pause_pressed(app),
            autostart::ROW => autostart::pressed(app),
            row @ (engine_keeper::ROW_TOGGLE
            | engine_keeper::ROW_ALWAYS
            | engine_keeper::ROW_WHEN_OPEN
            | engine_keeper::ROW_OFF) => engine_keeper::tray_pressed(app, row),
            "quit" => app.exit(0),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    // A press on a row brings a minimised window back on Wayland only with the desktop's token for it (activation.rs).
    activation::hear_tray_tokens();
    // Held so the state can retitle them without rebuilding the menu — a rebuilt tray menu flickers on Windows
    // and loses whatever the user has open.
    app.manage(update::TrayUpdate(update));
    app.manage(agent_status::TrayAgent(agent));
    app.manage(autostart::TrayLogin(login));
    autostart::refresh(app);
    if let Some((rows, _)) = engine_rows {
        app.manage(rows);
        engine_keeper::refresh_tray(app);
    }
    app.manage(wake_rows);
    app.manage(TrayWorkspace {
        menu,
        row: workspace,
        wake_gap,
        offered: AtomicBool::new(false),
    });
    offer_workspace(app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /* WHAT OPENS: the face the reader last chose, or This computer's Agents where the workspace has no sandbox to open,
    and no process decides it (state.rs `opening` and its tests, windows/present.rs). */

    /// A setup parked across a restart and an engine asleep under a sandbox of this computer are the main window's to draw
    /// and to start, out of sight whichever face the launch opens; a machine no sandbox has run on has nothing to wake.
    #[test]
    fn the_main_window_is_built_for_work_parked_for_it_without_being_shown() {
        assert!(work_for_main_window(true, false, true));
        assert!(work_for_main_window(false, true, false));
        assert!(!work_for_main_window(false, true, true));
        // Somebody using this app as a window onto a sandbox we host has a perfectly good reason for their Docker to be
        // off, and starting it for them would be this app helping itself to their machine.
        assert!(!work_for_main_window(false, false, false));
    }
}
