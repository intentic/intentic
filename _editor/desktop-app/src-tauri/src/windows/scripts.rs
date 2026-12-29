/* Chrome 142 made a request from a public origin to loopback a permission, collected with a dialog about "devices on your local network". */
pub(super) const BROWSER_ARGS: &str = concat!(
    "--disable-features=",
    "msWebOOUI,msPdfOOUI,msSmartScreenProtection,",
    // Fetch, subresources and subframes — the /health probe and every daemon call after it.
    "LocalNetworkAccessChecks,",
    // Terminals and the browser view hold WebSockets on that same address (terminalSession.ts,
    // useBrowserView.ts); Chrome 147 brought them under the same permission.
    "LocalNetworkAccessChecksWebSockets,",
    "LocalNetworkAccessChecksWebTransport",
    // The wake word (wake.rs): the workspace's page listens through an AudioContext, which Chromium keeps suspended
    // until somebody clicks in the page. A page reloaded in a window hidden in the tray, or loaded there at launch, has
    // nobody to click, so it could not listen again until the reader opened the window. This is wry's own flag for
    // `autoplay`, which our arguments replace; it reaches every window of the app, since every webview sharing the
    // profile must be built with the same arguments, so a video in a document a local window opens may play by itself.
    " --autoplay-policy=no-user-gesture-required"
);

/// Where a page the app builds stands, which decides part of what it is told ([`workspace_init_script`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PageIn {
    /// The workspace, a face of the app's own window.
    Frame { machine_face: bool },
    /// A window of its own: a floating panel, or a folder's; and This computer, a tab on Intentic OS as any other.
    Window,
    /// The strip of Intentic Browser's window, which is the bar of Intentic OS's screen (browser/screen.rs).
    Strip,
    /// Intentic Browser's window, under its strip (browser/editor.rs).
    Browser,
}

impl PageIn {
    /// Where the app's own page `label` stands, one that is no tab's.
    pub(crate) fn of(label: &str) -> Self {
        if crate::labels::is_browser_window(label) {
            PageIn::Strip
        } else {
            PageIn::Window
        }
    }
}

/// Advertises desktop/window capabilities without exposing IPC; handoffs use intercepted intentic:// links.
/// installId is a non-secret analytics id; update seeds pages loaded after the download event. frameless requests page-drawn controls.
/// Gate projectSync and sandboxWakes links on build support to avoid unsafe older behavior; notices enables native notifications/badges.
/// devicePair says this build connects this computer to a sandbox as a device from a card's button (device_pair.rs).
/// browserPair says this build lets a sandbox's agents into Intentic Browser by a link (`intentic://browser-pair`,
/// browser/sandboxes.rs), asking the person there: a build from before drops it.
/// processes says this build keeps one list of its processes for both faces and takes answers to them from the page
/// (processes.rs): the page listens for it and answers a run where it is drawn, never sending the reader to This computer.
/// internal says the team marked this install as its own (launch.rs `telemetry_internal`), so the page's analytics tag
/// every event `internal: true` as the app's own do.
/// loopbackUngated describes browser behavior, not permission. wake is true only for the microphone-enabled workspace window.
/// machineFace is true only for the workspace window, on a build that ships the face (machine_face.rs `FACE_BUILT`) and a
/// computer that hosts sandboxes: the hosted page then offers this computer's sandboxes when it cannot reach the platform,
/// through `intentic://machine-face` (setup_link.rs), which only the workspace window is heard on.
/// osScreen says this app is Intentic OS's screen (machine.rs `kiosk`): there is no other program to go to from it, and its
/// windows are neither minimised nor maximised.
/// osShell says this page draws the system's signs there: its strip is the bar of the screen. It hears the status the app
/// pushes (shell/status.rs, `intentic-os-status`), and swaybar's text bar is put away at its first
/// `intentic://shell?status=hello`.
/// osSettings says this build has the system settings and opens them from a link (`intentic://shell?open=settings`, and at a
/// section with `at=sound`, windows/system_settings.rs): a build from before refuses it whole, so the page offers no way there.
/// presence says this build carries how each sandbox stands to This computer's rail (`intentic://presence`, presence.rs)
/// and says when that rail is on screen (shown.rs `mirrored`): a build from before drops the link, so none is sent.
/// pinnedApps says this build offers the apps of the person's pinned sandboxes on a new tab (`intentic://apps`,
/// browser/pinned_apps.rs): a build from before drops the link.
/// ownFolders says this build offers the folders of the sandbox this computer came with there too, and has a tab for them
/// (`intentic://folders`, browser/own_folders.rs): a build from before drops the link.
/// ownSandboxAgain says this build goes on with this computer's own sandbox when a page asks it to
/// (`intentic://window?do=own-again`, own_sandbox.rs `pressed`): a build from before drops the link.
/// sendPasses says this build asks a page for what it sends a download to one of the person's sandboxes on
/// (`intentic://send-pass`, browser/downloads/pass.rs): a build from before never asks.
/// quietUpdates says this build restarts itself onto an update while it is in the tray, unless a page of it says that it
/// holds work that would end with it (`intentic://window?do=holds`, update/quiet.rs): a build from before drops the link.
/// updatedQuietly says it came up on one that way, which the first page somebody looks at tells them once.
/// signInEnds says a sign-in taken in that page may end where it was asked for, on a new tab (`intentic://window?do=signed-in`,
/// browser/editor.rs `sign_in_ends`), true only in Intentic Browser's windows: a build from before drops the link.
/// inBrowser is true only for a page in Intentic Browser's windows (browser/editor.rs), where a new tab lists the sandboxes
/// and each is a tab: the page draws no list of its own and says which one it is on (`intentic://window?do=at`).
/// pageBar says the browser's bar is over that page and has what it asks for on it (`intentic://window?do=bar`,
/// browser/bar.rs); a build from before 2026-12-25 drops the link. pageControls says that bar also has a page's fields,
/// readings and choices, in its middle too, so the page draws none of them (2026-12-28). The strip is that window's
/// bar as well, so the page draws no title bar there; and the app hears a page's word on its
/// processes from the workspace alone, so this one is told it has none.
pub(super) fn workspace_init_script(install_id: &str, update: Option<&str>, at: PageIn) -> String {
    let in_browser = at == PageIn::Browser;
    let wake = matches!(at, PageIn::Frame { .. });
    let machine_face = at == PageIn::Frame { machine_face: true };
    let update = match update {
        Some(version) => format!("\"{}\"", crate::update::escape_js(version)),
        None => "null".to_string(),
    };
    format!(
        "{}(function () {{ if (!window.__INTENTIC_DESKTOP__) {{ window.__INTENTIC_DESKTOP__ = Object.freeze({{ version: \"{}\", installId: \"{install_id}\", update: {update}, loopbackUngated: true, frameless: {}, projectSync: true, notices: true, nativeCopy: {}, wake: {wake}, sandboxWakes: true, processes: {}, devicePair: true, browserPair: true, machineFace: {machine_face}, osScreen: {}, osShell: {}, osSettings: true, presence: true, pinnedApps: true, ownFolders: true, ownSandboxAgain: true, sendPasses: true, quietUpdates: true, updatedQuietly: {}, signInEnds: {in_browser}, inBrowser: {in_browser}, pageBar: {in_browser}, pageControls: {in_browser}, internal: {} }}); }} }})();",
        launch_id_script(),
        crate::commands::VERSION,
        !in_browser,
        // Only where the page's message reaches drop_copy.rs: WebView2 is what says where a dropped file is.
        cfg!(windows),
        !in_browser,
        crate::machine::kiosk(),
        crate::machine::kiosk() && at == PageIn::Strip,
        crate::update::came_back(),
        crate::launch::telemetry_internal()
    )
}

/// This process's launch (launch.rs `id`), told to every page the app builds, so a page's own analytics can name the
/// process that showed it.
pub(super) fn launch_id_script() -> String {
    format!(
        "window.__INTENTIC_LAUNCH_ID__ = \"{}\";",
        crate::launch::id()
    )
}

/// The downloaded update a window of the page is told of (`update` above): the workspace's and its floating panels',
/// whose banner offers it. A local window is told of none and draws no banner: the app's own version is the
/// workspace's to offer, and a banner over somebody's document offering a restart is one more way to lose what they
/// typed.
pub(super) fn update_told(stage: &crate::update::Stage, local: bool) -> Option<&str> {
    if local {
        return None;
    }
    stage.offered_version()
}

/// What the workspace page registers to be told a path without a reload (the web's desktop.ts
/// `installDesktopOpener`).
const PAGE_OPENER: &str = "__INTENTIC_OPEN__";

/// The script that takes a loaded workspace page to `path`: through the page's own opener, which routes in place and
/// selects a sandbox the path names, when the page is the workspace's and has one; otherwise by loading `target`, as
/// every app did before the opener existed, so a page older than this app (or one still loading) is never left where
/// it was. Each value rides as a JSON string, which is a JavaScript string literal, so a path cannot end the statement.
pub(crate) fn open_in_place(origin: &str, path: &str, target: &str) -> String {
    let literal = |value: &str| serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        "(() => {{ const open = window.{PAGE_OPENER}; if (location.origin === {origin} && typeof open === 'function') {{ open({path}); }} else {{ location.href = {target}; }} }})();",
        origin = literal(origin),
        path = literal(path),
        target = literal(target),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const FACE: PageIn = PageIn::Frame {
        machine_face: false,
    };

    /// Under the browser's strip the page draws no bar and no list of sandboxes, and everywhere else it draws both.
    #[test]
    fn only_the_page_in_the_browsers_window_is_told_so() {
        let script = workspace_init_script("install-1", None, PageIn::Browser);
        for told in [
            "inBrowser: true",
            "pageBar: true",
            "pageControls: true",
            "signInEnds: true",
            "frameless: false",
            "osShell: false",
            "processes: false",
            "wake: false",
            "machineFace: false",
        ] {
            assert!(script.contains(told), "{told}: {script}");
        }
        for at in [FACE, PageIn::Window] {
            assert!(workspace_init_script("install-1", None, at).contains("inBrowser: false"));
        }
    }

    /// The page tags its own events as the app tags its, from the same mark.
    #[test]
    fn the_page_is_told_whether_the_install_is_the_teams_own() {
        let script = workspace_init_script("install-1", None, FACE);
        assert!(
            script.contains(&format!(
                "internal: {} }}",
                crate::launch::telemetry_internal()
            )),
            "{script}"
        );
    }

    #[test]
    fn every_page_gets_the_process_launch_id() {
        let script = workspace_init_script("install-1", None, FACE);
        assert!(script.contains(&format!(
            "window.__INTENTIC_LAUNCH_ID__ = \"{}\"",
            crate::launch::id()
        )));
    }

    /// Setting our own arguments replaces wry's default rather than adding to it, and Chromium reads only the
    /// last `--disable-features` — so one list, holding wry's three as well as ours.
    #[test]
    fn the_browser_arguments_keep_wrys_own_defaults() {
        assert_eq!(BROWSER_ARGS.matches("--disable-features=").count(), 1);
        for feature in ["msWebOOUI", "msPdfOOUI", "msSmartScreenProtection"] {
            assert!(BROWSER_ARGS.contains(feature), "dropped {feature}");
        }
    }

    /// Every transport the SPA takes to the daemon on this machine: fetch for the probe and the calls,
    /// WebSockets for terminals and the browser view.
    #[test]
    fn the_browser_arguments_disable_every_local_network_check_we_meet() {
        for feature in [
            "LocalNetworkAccessChecks",
            "LocalNetworkAccessChecksWebSockets",
            "LocalNetworkAccessChecksWebTransport",
        ] {
            assert!(BROWSER_ARGS.contains(feature), "still gated: {feature}");
        }
    }

    /// And the page is told, because it skips its own card on the strength of this word alone
    /// (loopbackPermission.ts). A build that disables the check without saying so costs the user a dialog with
    /// nothing on screen to explain it; one that says so without disabling it costs them the same dialog.
    #[test]
    fn the_page_is_told_the_reach_is_ungated() {
        let script = workspace_init_script("install-1", None, FACE);
        assert!(script.contains("loopbackUngated: true"), "{script}");
    }

    /// Cargo's package stays at 0.0.0; build.rs stamps the version shipped in the bundle. The restarted workspace
    /// reports that version so the updater smoke can distinguish it from the old window still being on screen.
    #[test]
    fn the_workspace_reports_the_stamped_release_version() {
        let script = workspace_init_script("install-1", None, FACE);
        assert!(
            script.contains(&format!("version: \"{}\"", crate::commands::VERSION)),
            "{script}"
        );
    }

    /* THE OTHER PAIR THAT HAS TO STAY A PAIR: this window opens with no platform frame, and the page is told so. */
    #[test]
    fn the_page_is_told_the_window_has_no_frame_of_its_own() {
        let script = workspace_init_script("install-1", None, FACE);
        assert!(script.contains("frameless: true"), "{script}");
    }

    /// The web hands a folder to a hosted machine only on this word (setup's `desktopTakesProjects`): a build
    /// that parses `project=` on a sync link says so, and one that doesn't never reaches that lane.
    #[test]
    fn the_page_is_told_this_build_copies_a_folder_into_its_project() {
        let script = workspace_init_script("install-1", None, FACE);
        assert!(script.contains("projectSync: true"), "{script}");
    }

    /// The page hands a big drop to the app (drop_copy.rs) only on this word, and only Windows' WebView2 says where a
    /// dropped file is: a build anywhere else must not invite a message nothing will answer.
    #[test]
    fn the_page_is_told_whether_this_build_copies_a_drop_itself() {
        let script = workspace_init_script("install-1", None, FACE);
        assert!(
            script.contains(&format!("nativeCopy: {}", cfg!(windows))),
            "{script}"
        );
    }

    /// The hosted page offers this computer's sandboxes, and sends `intentic://machine-face`, only on this word: told to
    /// the workspace window of a computer that hosts sandboxes, on a build that ships the face, and to nothing else.
    #[test]
    fn the_page_is_told_whether_this_computers_sandboxes_can_open_here() {
        assert!(
            workspace_init_script("install-1", None, PageIn::Frame { machine_face: true })
                .contains("machineFace: true")
        );
        assert!(workspace_init_script("install-1", None, FACE).contains("machineFace: false"));
    }

    /// Every page hears that the app is Intentic OS's screen, and only those whose strip is that screen's bar that they
    /// draw it, of which there are none elsewhere.
    #[test]
    fn a_page_is_told_whether_its_strip_is_the_screens_bar() {
        let kiosk = crate::machine::kiosk();
        for (at, draws) in [
            (FACE, false),
            (PageIn::Window, false),
            (PageIn::Browser, false),
            (PageIn::Strip, kiosk),
        ] {
            let told = format!("osScreen: {kiosk}, osShell: {draws},");
            let script = workspace_init_script("install-1", None, at);
            assert!(script.contains(&told), "{at:?}");
        }
        assert_eq!(PageIn::of(super::super::HOME), PageIn::Window);
        assert_eq!(PageIn::of("browser-1"), PageIn::Strip);
        assert_eq!(PageIn::of("files-1"), PageIn::Window);
    }

    /// The bar's account menu offers the system settings only on this word (the web's app/environments/osScreen.ts).
    #[test]
    fn the_page_is_told_this_build_has_the_system_settings() {
        assert!(
            workspace_init_script("install-1", None, PageIn::Window).contains("osSettings: true")
        );
        assert!(
            workspace_init_script("install-1", None, PageIn::Frame { machine_face: true })
                .contains("osSettings: true")
        );
    }

    /// The page reads its sandboxes for This computer's rail, and says how they stand, only on this word (the web's
    /// desktopPresence.ts).
    #[test]
    fn the_page_is_told_this_build_carries_which_sandboxes_are_awake() {
        assert!(workspace_init_script("install-1", None, FACE).contains("presence: true"));
    }

    /// The page offers the app's notifications in its settings, and sends them, only on this word (desktop.ts
    /// `desktopNotices`): a build that hears `notice` and `badge` says so.
    #[test]
    fn the_page_is_told_this_build_puts_up_notifications() {
        let script = workspace_init_script("install-1", None, FACE);
        assert!(script.contains("notices: true"), "{script}");
    }

    /// The page sends `intentic://sandbox-wakes` only to a build that says it starts a sleeping sandbox on that link
    /// (`desktopSandboxWakes` in the SPA): an older one would drop it, and the keeper's poll would be the only wake.
    #[test]
    fn the_page_is_told_this_build_wakes_a_sleeping_sandbox_at_once() {
        let script = workspace_init_script("install-1", None, PageIn::Window);
        assert!(script.contains("sandboxWakes: true"), "{script}");
    }

    /// A device's card offers "Connect this computer" only where the app runs `intentic://device-pair` (device_pair.rs):
    /// an older one would drop the link and leave the reader pressing a button that does nothing.
    #[test]
    fn the_page_is_told_this_build_pairs_a_device_itself() {
        let script = workspace_init_script("install-1", None, PageIn::Window);
        assert!(script.contains("devicePair: true"), "{script}");
    }

    /// A browser's card offers Intentic Browser only where the app hears `intentic://browser-pair`: an older one would drop
    /// the link and the press would do nothing.
    #[test]
    fn the_page_is_told_this_build_pairs_its_browser() {
        let script = workspace_init_script("install-1", None, PageIn::Window);
        assert!(script.contains("browserPair: true"), "{script}");
    }

    /// The page follows and answers the app's processes only where the app says it keeps them (processes.rs): an older
    /// one would drop its hello and its answers, and the page keeps sending the reader to This computer's card instead.
    #[test]
    fn the_page_is_told_this_build_keeps_its_processes_for_it() {
        let script = workspace_init_script("install-1", None, PageIn::Window);
        assert!(script.contains("processes: true"), "{script}");
    }

    /// The page listens for its wake word in the app only where the app gave it a microphone and a tray to say so:
    /// the workspace face, never a floating panel or a local window.
    #[test]
    fn only_the_workspace_face_is_told_it_may_listen_for_its_wake_word() {
        assert!(workspace_init_script("install-1", None, FACE).contains("wake: true"));
        assert!(workspace_init_script("install-1", None, PageIn::Window).contains("wake: false"));
    }

    /// The page's AudioContext resumes with nobody there to click (wake.rs), and the flag rides beside the one list of
    /// disabled features rather than inside it.
    #[test]
    fn the_browser_arguments_let_a_page_in_the_tray_start_its_audio() {
        assert!(
            BROWSER_ARGS.contains(" --autoplay-policy=no-user-gesture-required"),
            "{BROWSER_ARGS}"
        );
        assert!(BROWSER_ARGS.starts_with("--disable-features="));
        assert!(!BROWSER_ARGS
            .split(' ')
            .next()
            .unwrap_or_default()
            .contains("autoplay"));
    }

    /// A local window draws no update banner: the choice `show_files_window` makes names no downloaded version,
    /// where the workspace's names the one that is ready.
    #[test]
    fn a_local_window_is_told_of_no_update() {
        let ready = crate::update::Stage::Ready {
            version: "9.9.9".into(),
            quietly: false,
        };
        assert_eq!(update_told(&ready, true), None);
        assert_eq!(update_told(&ready, false), Some("9.9.9"));
        assert!(
            workspace_init_script("install-1", update_told(&ready, true), PageIn::Window)
                .contains("update: null")
        );
        assert!(
            workspace_init_script("install-1", update_told(&ready, false), FACE)
                .contains("update: \"9.9.9\"")
        );
        assert_eq!(update_told(&crate::update::Stage::Current, false), None);
    }

    /// A loaded workspace is told the path through its own opener, and falls back to loading the address; the path
    /// arrives as one string however it is spelled.
    #[test]
    fn a_loaded_workspace_is_told_the_path_and_loads_it_only_without_an_opener() {
        let script = open_in_place(
            "https://app.intentic.dev",
            "/?sandbox=a\"b');x",
            "https://app.intentic.dev/?sandbox=a\"b');x",
        );
        assert_eq!(
            script,
            "(() => { const open = window.__INTENTIC_OPEN__; if (location.origin === \"https://app.intentic.dev\" && typeof open === 'function') { open(\"/?sandbox=a\\\"b');x\"); } else { location.href = \"https://app.intentic.dev/?sandbox=a\\\"b');x\"; } })();"
        );
    }
}
