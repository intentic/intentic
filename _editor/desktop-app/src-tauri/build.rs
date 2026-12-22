/* The release build passes its version to `tauri build` as a config override (build-desktop.sh), which is what stamps the installer. */
fn main() {
    let version = std::env::var("INTENTIC_VERSION")
        .ok()
        .filter(|version| !version.is_empty())
        .unwrap_or_else(|| "0.0.0".to_string());
    println!("cargo:rustc-env=INTENTIC_VERSION={version}");
    println!("cargo:rerun-if-env-changed=INTENTIC_VERSION");
    // Every command this app registers (lib.rs), listed so each is a permission a capability must grant rather than
    // something any window may call. The local windows (the main one and each folder's, local.rs) are granted the
    // commands their shell and This device call (capabilities/local.json) and nothing else; the documents they draw
    // run no script of their own there, so only the app's own bundle can call even those.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("the app's command manifest builds");
}

const COMMANDS: &[&str] = &[
    "sign_in",
    // The app's processes, one list for both faces (src/processes.rs), and a new sandbox made from a local window.
    "process_report",
    "process_clear",
    "processes_list",
    "process_act",
    "new_sandbox_offers",
    "new_sandbox_create",
    "desktop_info",
    // The browser on this computer (src/browser.rs), for the pages that draw it.
    "browser_state",
    "browser_act",
    "browser_place",
    "browser_picture",
    "browser_focus_page",
    "browser_history",
    "browser_forget",
    "browser_bookmarks",
    "browser_keep_bookmarks",
    "browser_suggest",
    "browser_window",
    "browser_agents",
    "browser_allow_agents",
    "browser_pause_agents",
    "browser_default",
    "browser_make_default",
    // This computer's own shells (src/terminals.rs), for the local windows' Terminal.
    "terminals_list",
    "terminal_attach",
    "terminal_say",
    "terminal_close",
    // The sandbox face's own commands, granted to the workspace window's bundled page alone (capabilities/machine-face.json).
    "machine_face",
    "machine_face_renew",
    "machine_face_wake",
    "machine_face_online",
    "docker_ready",
    "docker_listening",
    "docker_start",
    "docker_open",
    "hosts_sandboxes",
    "take_pending_recreate",
    "take_pending_fix",
    "sandbox_fix",
    "take_pending_sync",
    "sync_run",
    "folder_entries",
    "run_stop",
    "reveal_log",
    "open_url",
    // A setup handed over from the web, run by the app (handed_setup.rs): its card, the card's buttons, and the words the
    // page lends its process.
    "handed_setup",
    "handed_setup_act",
    "handed_setup_words",
    "sandbox_list",
    "sandbox_power",
    "sandbox_recreate",
    "sandbox_shape",
    "docker_engine",
    "sandbox_remove",
    "sandbox_logs",
    "machine_report",
    "machine_restart",
    // The keyring on this computer, the Passwords view (keyring.rs).
    "keyring_status",
    "keyring_list",
    "keyring_setup",
    "keyring_remove",
    "keyring_share",
    "keyring_unshare",
    "keyring_unlock",
    "keyring_lock",
    "keyring_upgrade",
    "keyring_start",
    "keyring_reset",
    "keyring_app",
    "keyring_save_recovery",
    "workspace_open",
    // Devices' Open on a sandbox of this computer: the workspace, or the face while the workspace does not answer.
    "local_sandbox_open",
    "home_facts",
    "fit_to_content",
    // The quit card's answer (windows/quit_card.rs), granted to that card alone (capabilities/confirm-close.json).
    "quit_card_answer",
    // The link card's strip on Intentic OS's screen (windows/link_card.rs): Back and Close, granted to the strip alone
    // (capabilities/link-card.json), never to the page under it.
    "link_card_act",
    // The system bar's panel on Intentic OS's screen (windows/os_panel.rs): its page's handshake, its close, and its way
    // to the system settings, granted to the panel alone (capabilities/os-panel.json).
    "os_panel_hello",
    "os_panel_ready",
    "os_panel_close",
    "os_panel_settings",
    // The system settings opened from This device (windows/system_settings.rs), for the local windows.
    "system_settings_open",
    // The app's own file picker on Intentic OS (picker.rs): its card's three, granted to that card alone
    // (capabilities/picker.json), and a local window's own pick (Devices' sync folder).
    "picker_places",
    "picker_list",
    "picker_answer",
    "pick_path",
    "settings_get",
    "settings_set",
    "update_state",
    "update_install",
    "local_pick",
    "local_point",
    "local_open_path",
    "local_recents",
    "local_forget_recent",
    "local_unlink_folder",
    "local_roster",
    // Which of the account's sandboxes are awake, as the workspace last said (presence.rs).
    "local_presence",
    "local_title",
    "account_relay",
    "project_preview",
    "project_create",
    // A folder's own sandbox, made on its press (folder_setup.rs).
    "folder_setups",
    "folder_setup_retry",
    "folder_setup_check",
    "folder_setup_end_session",
    "folder_setup_dismiss",
    "found_on_machine",
    "machine_agents",
    // FIRST RUN (2026-10-09): this PC's check, download and setup (onboarding.rs).
    "onboarding_state",
    "onboarding_recheck",
    "onboarding_set_up",
    "onboarding_pause",
    "onboarding_restart",
    "onboarding_sign_out",
    // The first task (first_task.rs).
    "first_task_read",
    "first_task_queue",
    "first_task_clear",
    "first_task_pick_folder",
    "first_task_take_draft",
    // Agents on this computer itself (host_agents.rs).
    "host_agents_take_draft",
    // Repair (repair.rs).
    "repair_state",
    "repair_start",
    "repair_send",
    "repair_answer",
    "repair_reset",
    // Which engine this PC's sandboxes run on, and the move to the other (engine.rs).
    "engine_status",
    "engine_move",
    "engine_prefer",
    "engine_cleanup",
    // When the engine runs, and Stop or Start now (engine.rs).
    "engine_mode_set",
    "engine_stop_now",
    "engine_start_now",
    // Intentic OS: this computer's system, and the changes its settings make to it (os.rs).
    "os_status",
    "os_update_check",
    "os_update",
    "os_rollback",
    "os_reboot",
    "os_shutdown",
    "os_channel",
    "os_lock_status",
    "os_lock_set_pin",
    "os_lock_off",
    "os_lock_idle",
    "os_screen_status",
    "os_screen_allow",
    "os_screen_device",
    // Intentic OS: this computer's network, sound, screens, keyboard, pointer, time zone and drives (os_settings.rs).
    "os_network_status",
    "os_wifi_list",
    "os_wifi_connect",
    "os_wifi_forget",
    "os_wifi_radio",
    "os_sound_status",
    "os_sound_set",
    "os_sound_outputs",
    "os_sound_output",
    "os_sound_inputs",
    "os_sound_input",
    "os_sound_set_input",
    "os_display_list",
    "os_display_set",
    "os_keyboard_status",
    "os_keyboard_layouts",
    "os_keyboard_set",
    "os_pointer_status",
    "os_pointer_set",
    "os_clock_status",
    "os_time_zones",
    "os_time_zone_set",
    "os_drives_list",
    "os_drives_seen",
    "os_drive_words",
    "os_drive_files",
    "os_drive_import",
    "os_drive_eject",
];
