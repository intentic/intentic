// The desktop app as the browser sees it: the app's windows load this SPA and mark themselves via
// `__INTENTIC_DESKTOP__` (injected by Tauri). Everything here builds an `intentic://` link, never IPC, since the
// app intercepts those navigations in Rust; the identical link also works from an external browser via OS routing.
// Nothing here imports Tauri or is desktop-only at runtime, and nothing here runs at import: this module loads
// wherever floating.ts does, node tests included (where to DOWNLOAD the app is desktopDownloads.ts, which does not).

import { isTypingTarget } from "@intentic/ui/event-target";
import { noteReload } from "@intentic/ui/reload-reason";
import { inAppPath } from "./inAppPath";
import { type DesktopRosterAccount, type DesktopRosterEntry, desktopRosterLink } from "./desktopRoster";

// What the app tells the page about the webview (not about the app): whether this window skips the loopback gate
// (loopback/loopbackPermission.ts). Optional since the SPA ships continuously and the app doesn't; undefined reads as "ask
// the browser", which is correct for an older window that still enforces the check.
interface DesktopWebview {
    version: string;
    installId: string;
    update: string | null;
    loopbackUngated?: boolean;
    /* THIS WINDOW HAS NO TITLE BAR OF ITS OWN, so the page draws one. */
    frameless?: boolean;
    /* THIS BUILD COPIES A FOLDER INTO ITS PROJECT on a sync link carrying `project=`. An older one reads that link as a
     * whole-`/work` sync, so setup hands a folder to a hosted machine only when this is said. */
    projectSync?: boolean;
    /* THIS BUILD PUTS UP THE SYSTEM'S NOTIFICATIONS AND THE TAB'S MARK ON ITS ICON (`intentic://notice`, `badge`;
     * desktopNotices.ts). An older one drops both links, so the page offers neither in its settings. */
    notices?: boolean;
    /* THIS BUILD COPIES A BIG DROP INTO A SANDBOX ON THIS COMPUTER ITSELF (the app's drop_copy.rs; nativeCopy.ts). Said
     * only on Windows, whose WebView2 tells the app where a dropped file is. */
    nativeCopy?: boolean;
    /* THIS BUILD LETS THE WORKSPACE LISTEN FOR THE WAKE WORD (chat/wake): it grants this window the microphone, starts its
     * sound without a click, keeps it loaded while the window is closed to the tray, and takes `intentic://wake` links
     * (wakeDesktop.ts). An older one would leave listening to stop with the window, so the page says so there. */
    wake?: boolean;
    /* THIS BUILD STARTS A SANDBOX ASLEEP ON THIS COMPUTER THE MOMENT THE PAGE ASKS (`intentic://sandbox-wakes`, the
     * app's sandbox_wakes.rs). An older one drops the link, and the wake waits for the keeper's next poll as before. */
    sandboxWakes?: boolean;
    /* THIS BUILD KEEPS ONE LIST OF ITS PROCESSES FOR BOTH FACES AND TAKES ANSWERS TO THEM FROM THIS PAGE (the app's
     * processes.rs; processReport.ts): a run that asks the reader something is answered on the page it is drawn on. An
     * older one moves the reader to This computer for that, so the page offers that press only then. */
    processes?: boolean;
    /* THIS BUILD CONNECTS THIS COMPUTER TO A SANDBOX AS A DEVICE FROM A CARD'S BUTTON (`intentic://device-pair`, the app's
     * device_pair.rs). An older one drops the link, so the card offers only the command to paste. */
    devicePair?: boolean;
    /* THIS BUILD LETS A SANDBOX'S AGENTS INTO INTENTIC BROWSER BY A LINK (`intentic://browser-pair`, the app's
     * browser/sandboxes.rs), asking the reader there. An older one drops it, so the card offers only the extension. */
    browserPair?: boolean;
    /* THE TEAM MARKED THIS INSTALL AS ITS OWN (the app's launch.rs `telemetry_internal`): the page's analytics say
     * `internal: true` on every event, as the app's own do (analyticsConsent.ts). */
    internal?: boolean;
    /* THIS APP IS THE WHOLE SCREEN OF AN INTENTIC OS MACHINE (the app's os.rs `kiosk`): there is no other program to go to
     * from it, and its windows are neither minimised nor maximised. An older one says only `osShell`. */
    osScreen?: boolean;
    /* THIS PAGE DRAWS THE BAR OF THAT SCREEN (shell/os/), and the app hides sway's own while it is up: Intentic Browser's strip
     * and This computer's, and in an app from before (2026-12-25), where the editor was the screen, every page. */
    osShell?: boolean;
    /* THIS BUILD OPENS ONE OF THE SYSTEM'S OWN SETTINGS FROM THE SYSTEM BAR (`intentic://shell?open=device&card=sound`, the
     * app's setup_link.rs `DeviceCard`): a card on This device before `osSettings`, its section of System settings from it
     * on. An older one refuses the link whole, so the bar then opens This device bare. */
    osCards?: boolean;
    /* THIS BUILD HAS SYSTEM SETTINGS (2026-12-22, `intentic://shell?open=settings[&at=sound]`, the app's
     * windows/system_settings.rs): this computer's network, sound, screens, lock, updates and power in a window of its own
     * over whatever is on screen. An older one refuses the link, so the page then offers no way there. */
    osSettings?: boolean;
    /* THIS BUILD SHOWS THE DESKTOP FROM THE SYSTEM BAR (`intentic://shell?open=desktop`, an app before 2026-12-25): the bar
     * over the wallpaper in a Space of its own. Any other refuses the link, so the bar then draws no such press. */
    osDesktop?: boolean;
    /* THIS BUILD OPENS A SMALL PANEL UNDER A SYSTEM BAR SIGN (`intentic://shell?panel=sound&x=…&y=…&w=…`, an app before
     * 2026-12-25): the network, the sound, the battery, a staged update, changed where they are read. An older one refuses
     * the link, so the bar then opens This device at the sign's card; a later one draws its bar, and them, itself. */
    osPanels?: boolean;
    /* THIS BUILD KEEPS THE DOCKED SANDBOX'S WINDOWS WHERE THE READER IS (2026-12-08): it takes the sandbox Intentic OS's
     * dock holds on the roster (`intentic://roster?…&docked=<id>`) and leaves that sandbox's windows on the Space on screen
     * instead of moving them to its own (an app before 2026-12-25, whose sandboxes had a Space each), and opens Sandbox windows (`card=screen`). An older
     * one moves them to its Space, so a start from the dock follows them there, and opens This device bare. */
    osDock?: boolean;
    /* THIS BUILD OPENS ANY PAGE OF A SANDBOX FROM THE SYSTEM BAR (`intentic://shell?open=sandbox&id=…&page=board`, the
     * app's setup_link.rs `SandboxAt::Page`): every rail tile the pinned sandbox keeps. An older one refuses the link
     * whole, so the bar draws only its agents and its apps' pages, which such a build takes. */
    osPages?: boolean;
    /* THIS BUILD CARRIES HOW EACH SANDBOX STANDS TO THIS COMPUTER'S RAIL (presence/desktopPresence.ts; its presence.rs), and
     * says when that rail is on screen (onScreen.ts `mirrored`). To an older one the page says nothing. */
    presence?: boolean;
    /* THIS BUILD OFFERS THE APPS OF THE PERSON'S PINNED SANDBOXES ON A NEW TAB (presence/desktopApps.ts; its
     * browser/pinned_apps.rs). An older one drops the link. */
    pinnedApps?: boolean;
    /* THIS PAGE STANDS IN A TAB OF INTENTIC BROWSER (2026-12-23, the app's browser/editor.rs), where a new tab lists the
     * sandboxes and each is a tab: the rail then lists none, as under Intentic OS's bar, and the page says which one it is on
     * (presence/intenticBrowser.ts). */
    inBrowser?: boolean;
    /* THE BROWSER'S BAR IS OVER THIS PAGE AND HAS WHAT IT ASKS FOR ON IT (`intentic://window?do=bar`, the app's
     * browser/bar.rs; shell/browserBar.ts). An older one gives a sandbox the whole window and drops the link. */
    pageBar?: boolean;
}

declare global {
    interface Window {
        __INTENTIC_DESKTOP__?: DesktopWebview;
        /* One random string per launch of the desktop app, injected into every webview it opens (windows.rs). The page
         * never sends it to analytics (analytics.ts). */
        __INTENTIC_LAUNCH_ID__?: string;
    }
}

// What the app tells the page about itself: version, a per-install random id (which the page never sends to analytics,
// so an account signed in here is never joined to the app's own events: analytics.ts), and the update already
// downloaded. `update` arrives twice, here and via the event below, for the two orderings of page-load vs.
// download-finish.
export const desktopApp = (): DesktopWebview | undefined => window.__INTENTIC_DESKTOP__;

export const desktopVersion = (): string | undefined => desktopApp()?.version;

// Whether this app copies a folder into a hosted sandbox's project (`intentic://sync?…&project=`); false in a browser
// and in a build from before it.
export const desktopTakesProjects = (): boolean => desktopApp()?.projectSync === true;

// Whether this app answers a run's questions from this page (`intentic://process-act`); false in a browser and in a
// build from before it, where the run's card on This computer is the one place to answer.
export const desktopTakesProcesses = (): boolean => desktopApp()?.processes === true;

// The app announcing, mid-session, that an update finished downloading (update.rs). A plain DOM event: no
// handshake, and a browser with no app simply never fires it.
export const DESKTOP_UPDATE_EVENT = `intentic-desktop-update`;

export interface DesktopUpdateEvent {
    version: string;
}

// Take the offer: the app installs what it downloaded and restarts on it. Unlike the other links, the Rust side
// refuses this one unless it arrives from the app's own window, since it ends the process and runs an installer
// (setup_link.rs).
export const DESKTOP_UPDATE_LINK = `intentic://update`;

/* The way back to the app's setup card once "Back to your workspace" has stepped it aside: the same face, holding the same run. */
export const DESKTOP_LAUNCHER_LINK = `intentic://launcher`;

/* THIS COMPUTER, the app's other face: its main local window on its folder (setup_link.rs `LauncherTo`). The workspace
   window's way back there, from the sandbox switcher and from the screens outside the shell (sign-in, setup) that would
   otherwise be a dead end in a window whose only frame is the page. An app older than `to` reads the bare link, which is
   this computer too.
   `screen` is where it comes up: the folder (`files`, the switcher's This computer and every way back), or the agents
   that run on this computer (`agents`, This computer's first screen: Home's first run, for a reader with no sandbox to
   open, 2026-12-08). An app older than `to=agents` reads it as a word it does not know, This device: This computer
   still, on another of its screens.
   `rail` is how the workspace's rail stands at the press, so This computer comes up wearing the same one, as a sandbox
   picked on the rail does: unrolled onto every sandbox (This computer lit among them, a second press folding it), or
   folded onto its own sections (setup_link.rs `rail`, the web's local/railArrival.ts). Until 2026-11-11 a local window
   kept the rail it was left with, folded when it had never been unrolled, so the first press from the workspace's
   unrolled rail swapped in a rail of another shape. Left out, the window keeps whatever rail it has. */
export const openThisComputer = (rail?: `unrolled` | `folded`, screen: `files` | `agents` = `files`): void =>
    openDesktopLink(`${DESKTOP_LAUNCHER_LINK}?to=${screen}${rail === undefined ? `` : `&rail=${rail}`}`);

/* A SIGN-IN THAT BEGAN ON THIS COMPUTER IS DONE (auth.rs `complete_path`, which writes `back=agent` onto the completion
   this page is). The redemption has to happen here, in the workspace's page, because that is where the platform's
   session cookie is set, which the app does out of sight when the reader is on This computer; this tells the app it is
   done, so a folder waiting on the account carries on. Nobody moves (2026-10-26): the reader stays wherever they are,
   This computer included. The link is the one an app before that answered by putting the folder back in front. */
export const tellSignedInOnThisComputer = (): void => openDesktopLink(`${DESKTOP_LAUNCHER_LINK}?to=agent`);

/* `frameless` above says the window arrived without a platform frame; these are the presses that work it. Its `ready` is
   lib/windows/firstScreenDrawn.ts `announceBarReady`, which says what the app may wait for after it. */
export type DesktopWindowVerb = "minimize" | "maximize" | "close" | "drag" | "raise";

// The app's own screens are drawn in the light this page last announced, by link since it cannot read this storage; the
// look rides beside it, handed to every page the app builds next, each its own origin (windows.rs `look_init_script`).
export const announceDesktopMode = (scheme: `light` | `dark`, look?: `system` | `light` | `dark` | `sanctum` | `silver` | `sunset`): void => {
    if (desktopVersion() === undefined) {
        return;
    }
    openDesktopLink(`intentic://window?do=mode&mode=${scheme}${look === undefined ? `` : `&look=${look}`}`);
};

/* WHO IS SIGNED IN, AND THE SANDBOXES THIS PAGE'S SWITCHER LISTS, handed to the app for its local windows. */

// The last link handed over, so a switcher re-rendering with the same rows and account sends nothing.
let rosterSent: string | undefined;

/** Tells the app the account, its sandboxes and the one Intentic OS's dock holds, when any changed since it was last told;
 *  nothing after a sign-out. The docked one only to an app that takes it (`osDock`). Never from the face on this
 *  computer's sandboxes (local.ts `sandboxFace`), whose list is this computer's, not the account's (2026-12-18). */
export const announceDesktopRoster = (entries: readonly DesktopRosterEntry[], account?: DesktopRosterAccount, docked?: string): void => {
    if (desktopVersion() === undefined || window.__INTENTIC_SANDBOX_FACE__ === true) {
        return;
    }
    const link = desktopRosterLink(entries, account, desktopApp()?.osDock === true ? docked : undefined);
    if (link === rosterSent) {
        return;
    }
    rosterSent = link;
    openDesktopLink(link);
};

/* THE APP TAKING THIS PAGE SOMEWHERE WITHOUT A RELOAD: a sandbox picked in a local window's switcher (windows.rs
   `open_in_place`). The app calls what the page registers here; a page without it is loaded at the address instead. */

declare global {
    interface Window {
        __INTENTIC_OPEN__?: (path: string) => void;
    }
}

/**
 * Registers how this page goes to a path it is told: `go` routes in place. Inside the app only; a path that is not one
 * of this page's is ignored, and one `go` fails on is loaded the way the app would have loaded it, so the reader still
 * ends up where they asked.
 */
export const installDesktopOpener = (go: (path: string) => Promise<void>): void => {
    if (desktopVersion() === undefined) {
        return;
    }
    window.__INTENTIC_OPEN__ = (path: string): void => {
        // A path of this page, as the app builds them (`/?sandbox=<id>`, `/setup`). Anything a navigation would take
        // to another host (`//x`, `/\x`) is refused here, since the fallback below loads whatever it is given.
        const page = inAppPath(path);
        if (page !== undefined) {
            void goOrLoad(go, page);
        }
    };
};

const goOrLoad = async (go: (path: string) => Promise<void>, path: string): Promise<void> => {
    try {
        await go(path);
    } catch (error) {
        // A load nobody pressed for, which the tab's reload budget may refuse (reloadReason.ts); the page then stays put.
        const loading = noteReload(`opener-fallback`, { path });
        console.error(`[desktop] could not open ${path} in place; ${loading ? `loading it` : `reloaded too often to load it`}:`, error);
        if (loading) {
            globalThis.location.href = path;
        }
    }
};

/* A drag is the one verb that cannot be held back the way `openDesktopLink` holds every early link: it is a press. */
export const workDesktopWindow = (verb: DesktopWindowVerb): void => {
    if (verb === `drag` && !pageLoaded()) {
        return;
    }
    openDesktopLink(`intentic://window?do=${verb}`);
};

/* A LOCAL WINDOW'S GUARD ON ITS OWN CLOSE (the app's local window): the app asks before closing a window it last heard
   was holding unsaved edits, so the page says each time that changes, and answers the question once the reader has. */

export const markDesktopWindowDirty = (dirty: boolean): void => {
    if (desktopVersion() === undefined) {
        return;
    }
    openDesktopLink(`intentic://window?do=dirty&value=${dirty ? 1 : 0}`);
};

/* The close the app held back, now agreed to: unsaved edits and all. */
export const confirmDesktopWindowClose = (): void => {
    if (desktopVersion() === undefined) {
        return;
    }
    openDesktopLink(`intentic://window?do=close&confirmed=1`);
};

/* THE TWO LINK PRESSES THIS WEBVIEW DROPS ON THE FLOOR: `target="_blank"`, and Ctrl/Shift-click. */

/* Addresses the app can hand the machine; an `intentic:` or `blob:` link is this webview's own business. */
const OPENABLE = new Set([`http:`, `https:`, `mailto:`, `tel:`]);

/**
 * Whether this press means "not in this window" — two shapes, each broken its own way.
 *
 * `target="_blank"`: the app answers a link out of the page from the webview's new-window event (windows.rs
 * `page_window`), and WebView2 raises that event for `window.open` and for a NAMED target but never for `_blank`, so
 * the click is swallowed inside the webview and the app never hears the address.
 *
 * Ctrl/Shift-click: the app's opener plugin injects a window-level listener that takes the press with
 * `preventDefault` and hands it to `plugin:opener|open_url` — an IPC command no window of this app is allowed to
 * call. The press ended as `not allowed by ACL` in the console with nothing on screen, which is worse than the
 * unhandled press it replaced. Taken here first, in capture, so the plugin's listener sees it already answered.
 *
 * Meta and Alt are left alone: the plugin ignores those, so the webview's own answer to them still stands.
 */
const leavesThisWindow = (event: MouseEvent, link: HTMLAnchorElement): boolean => {
    if (link.target === `_blank`) {
        return true;
    }
    if (event.metaKey || event.altKey || !(event.ctrlKey || event.shiftKey)) {
        return false;
    }
    return OPENABLE.has(link.protocol);
};

// Re-issued as the shape the app does hear, which is what every link out of the app depends on — provider sign-ins,
// docs, an agent's markdown link.
const followBlankLink = (event: MouseEvent): void => {
    if (event.defaultPrevented || event.button !== 0) {
        return;
    }
    const link = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>(`a[href]`);
    // A download is the browser's to do in place, whichever way it was pressed.
    if (link === null || link === undefined || link.hasAttribute(`download`)) {
        return;
    }
    if (!leavesThisWindow(event, link)) {
        return;
    }
    event.preventDefault();
    window.open(link.href);
};

// Routes inside this webview and `intentic://` commands are not useful browser links: opening or saving one from the
// native link menu leaves the app's navigation behind. Keep the menu for real links, downloads and text actions instead.
const internalLinkContextMenu = (event: MouseEvent): void => {
    const target = event.target;
    if (event.defaultPrevented || !(target instanceof Element)) {
        return;
    }
    const link = target.closest<HTMLAnchorElement>(`a[href]`);
    if (link === null || link.hasAttribute(`download`)) {
        return;
    }
    const ownOrigin = link.protocol === window.location.protocol && link.origin === window.location.origin;
    if (!ownOrigin && link.protocol !== `intentic:`) {
        return;
    }
    if (isTypingTarget(target)) {
        return;
    }
    const selection = window.getSelection();
    if (selection?.isCollapsed === false && selection.getRangeAt(0).intersectsNode(target)) {
        return;
    }
    event.preventDefault();
};

/**
 * Makes `target="_blank"` work for the life of this window. Capture, because a surface whose own handler stops the
 * press from bubbling would otherwise take the link down with it — which also means a `_blank` link is answered here
 * before anything below the document sees the press. Also suppresses native menus for internal links, after the app's
 * own context-menu handlers have had the event. A no-op in a browser, where neither policy is needed.
 */
export const installDesktopLinks = (): void => {
    if (desktopVersion() === undefined) {
        return;
    }
    document.addEventListener(`click`, followBlankLink, true);
    document.addEventListener(`contextmenu`, internalLinkContextMenu);
};

/* FULL SCREEN THAT TAKES THE SCREEN, NOT JUST THE WEBVIEW (2026-11-13). A page asking for full screen (a deck's slideshow
   in the office editor, a video, a preview's own button) gets an element as big as the webview, and the webview does not
   tell its window: neither WebView2 nor wry turns the window fullscreen on that request, so a show ran inside the window
   with the taskbar under it, or, before the office frame was allowed full screen at all, under the app's own bars. The
   page says each change (`window?do=fullscreen&value=1|0`) and the app takes the window to full screen and back. An
   element inside a frame counts: the frame element is this document's fullscreen element while it is. An app older than
   this drops the verb, which leaves full screen the size of the window, as it always was. */

const followFullscreen = (): void => {
    openDesktopLink(`intentic://window?do=fullscreen&value=${document.fullscreenElement === null ? 0 : 1}`);
};

/** Has the app's window follow this page into and out of full screen. A no-op in a browser, which does that itself. */
export const installDesktopFullscreen = (): void => {
    if (desktopVersion() === undefined) {
        return;
    }
    document.addEventListener(`fullscreenchange`, followFullscreen);
};

/* WHAT A PAGE MAY DO TO ITS OWN WINDOW ONLY IF ITS SCRIPT OPENED IT: close it, raise it, resize it. A browser popup
   qualifies; a window of the app never does (windows.rs builds it), so there each is a link answered on that window. */

export const closeOwnWindow = (): void => {
    if (desktopVersion() === undefined) {
        window.close();
        return;
    }
    workDesktopWindow(`close`);
};

export const raiseOwnWindow = (): void => {
    if (desktopVersion() === undefined) {
        window.focus();
        return;
    }
    workDesktopWindow(`raise`);
};

// Grows the window to `width` CSS pixels at its current height; a window already that wide is left as it is.
export const widenOwnWindow = (width: number): void => {
    if (desktopVersion() === undefined) {
        window.resizeTo(Math.round(width), window.outerHeight);
        return;
    }
    openDesktopLink(`intentic://window?do=fit&width=${Math.round(width)}`);
};

/* The app reports window state to the page through the update-banner DOM event. */
export const DESKTOP_WINDOW_EVENT = `intentic-desktop-window`;

export interface DesktopWindowEvent {
    maximized: boolean;
}

/// Whether this window is one the page has to draw a title bar for.
export const desktopFrameless = (): boolean => desktopApp()?.frameless === true;

export interface DesktopSetupArgs {
    code: string;
    /** The row this install is for, so the app can hand the SAME sandbox back to this page rather than a new one. */
    sandboxId?: string;
    name?: string;
    syncDir?: string;
    /**
     * A project setup's folder name in the sandbox (`/work/<project>`), for the folder the app picked and keeps: it
     * stands in for `syncDir`, which names a folder the page made up, and never rides beside it.
     */
    project?: string;
    platformUrl?: string;
    /**
     * The profile this page's reader arrived with (useProfile.ts), which the code was minted with. The app keeps it so
     * a code it mints later for the same setup (one that ran out across a restart) asks for the same profile.
     */
    profile?: string;
    stay?: boolean; // Home draws the run itself, so the app runs it out of sight (desktop-app links.rs `hand_over`).
}

// No `mode` on this link: the script learns its reachability target by redeeming the code, so naming the mode here
// would be a second, driftable copy of that decision.
export const desktopSetupLink = (args: DesktopSetupArgs): string => {
    const params = new URLSearchParams({ code: args.code });
    // Empty is absent: a blank name or folder on the link is a value the app would otherwise act on.
    const carry = (key: string, value: string | undefined): void => {
        if (value !== undefined && value !== ``) {
            params.set(key, value);
        }
    };
    carry(`sandbox`, args.sandboxId);
    carry(`name`, args.name);
    // Never both: the app would sync the folder it picked into the project AND a made-up one into /work.
    carry(`syncDir`, args.project === undefined || args.project === `` ? args.syncDir : undefined);
    carry(`project`, args.project);
    carry(`profile`, args.profile);
    carry(`stay`, args.stay === true ? `1` : undefined);
    // An empty one is no platform either: the app reads a blank value as absent (setup_link.rs).
    carry(`platform`, args.platformUrl);
    return `intentic://setup?${params.toString()}`;
};

// Stops the app's install on this computer for a sandbox the page is taking to a machine of ours: that machine adopts
// the sandbox's address, and a download left going would end in an announce the platform refuses. The app hears it only
// from its own window, and stops only an install it runs for this very sandbox (the app's setup_link.rs); an app from
// before it hears nothing.
export const desktopSetupStopLink = (sandboxId: string): string => `intentic://setup-stop?${new URLSearchParams({ sandbox: sandboxId }).toString()}`;

// Signs in via the user's default browser, since Google refuses OAuth from an embedded webview (FedCM isn't
// implemented by WebKitGTK). Credentials return over `intentic://auth`, and the app reopens this SPA at
// /desktop-auth/complete.
export const DESKTOP_SIGN_IN_LINK = `intentic://signin`;

// The app collecting this computer's wake requests now (its sandbox_wakes.rs), sent right after the platform took one,
// so a sandbox asleep here starts at once rather than on its keeper's next poll, up to fifteen seconds on. Carries
// nothing: `ic` starts only what the platform says somebody asked for.
export const DESKTOP_SANDBOX_WAKES_LINK = `intentic://sandbox-wakes`;

// The credential going back to the app: only the parked row's id and the app's own nonce, never a token. `profile`
// is the look this browser reads the app in (useProfile.ts), so the workspace the app opens wears it too; the
// app's webview is a separate storage and would otherwise open on the default look whatever the reader chose.
export const desktopAuthLink = (handoff: string, state: string, profile?: string): string => {
    const params = new URLSearchParams({ handoff, state });
    if (profile !== undefined) {
        params.set(`profile`, profile);
    }
    return `intentic://auth?${params.toString()}`;
};

export interface DesktopSyncArgs {
    // The sandbox's URL and single-use pairing token, the same two values the card's one-liner carries as
    // SANDBOX_URL/PAIR_TOKEN.
    url: string;
    pair: string;
    /// The sandbox's display name, so the app's screen can say what the folder is being connected to.
    name?: string;
    /// A hosted project's folder name (`/work/<project>`): the app copies the folder it parked for that project into it,
    /// with no folder dialog, and the path still never rides the link.
    project?: string;
    /// The sandbox's id, which the app remembers the project by; heard only beside `project`.
    sandbox?: string;
    takeover?: boolean;
    /// A ports-only pairing: the app skips the folder dialog, because there is no folder.
    mirror?: boolean;
}

// Enrolls via a button instead of a pasted one-liner, for the one computer running the app itself. Deliberately no
// folder on the link (the app collects that via a system dialog, or for a project uses the folder it parked); the Rust
// side honors this only from the app's own window, since honoring it from any page would let one folder-pick
// two-way-sync into a sandbox the sender is signed into.
export const desktopSyncLink = (args: DesktopSyncArgs): string => {
    const params = new URLSearchParams({ url: args.url, pair: args.pair });
    if (args.name !== undefined && args.name !== ``) {
        params.set(`name`, args.name);
    }
    if (args.project !== undefined && args.project !== ``) {
        params.set(`project`, args.project);
    }
    if (args.sandbox !== undefined && args.sandbox !== ``) {
        params.set(`sandbox`, args.sandbox);
    }
    if (args.takeover === true) {
        params.set(`takeover`, `1`);
    }
    if (args.mirror === true) {
        params.set(`mirror`, `1`);
    }
    return `intentic://sync?${params.toString()}`;
};

// Swaps a sandbox onto a different image: no hash means the fresh `:stable` base, a hash means the owner-approved
// overlay pinned to it, `rollback` means the image before the last update. A rollback sends no digest even if one
// is at hand, since it names a different destination image entirely.
export const desktopRecreateLink = (slug: string, hash?: string, rollback = false): string => {
    const params = new URLSearchParams({ slug });
    if (rollback) {
        params.set(`rollback`, `1`);
    } else if (hash !== undefined && hash !== ``) {
        params.set(`hash`, hash);
    }
    return `intentic://recreate?${params.toString()}`;
};

// Runs `ic sandbox fix` for a sandbox on the machine this app runs on, in the app's own window, with nothing to paste:
// the recovery panel's button for a reader already in the app. `code` is the fix code that lets the run report back to
// the page (FixCodeSchema), absent where the platform minted none.
export const desktopFixLink = (slug: string, code?: string): string => {
    const params = new URLSearchParams({ slug });
    if (code !== undefined && code !== ``) {
        params.set(`code`, code);
    }
    return `intentic://fix?${params.toString()}`;
};

// Opens a chat with an agent on this computer itself, outside every sandbox, for a reader whose sandbox cannot be
// reached: the app opens a window on its own folder with the first message written and unsent (`intentic://agent-here`,
// taken from the app's own windows only). `slug` names the sandbox the reader was looking at, absent where there is none.
export const desktopAgentHereLink = (slug?: string): string =>
    slug === undefined || slug === `` ? `intentic://agent-here` : `intentic://agent-here?${new URLSearchParams({ slug }).toString()}`;

/** Opens Repair in the desktop app's main window (`intentic://repair`, repair/mod.rs). */
export const desktopRepairLink = (options?: { slug?: string; from?: string; reason?: string }): string => {
    const params = new URLSearchParams();
    if (options?.slug !== undefined && options.slug !== ``) {
        params.set(`slug`, options.slug);
    }
    if (options?.from !== undefined && options.from !== ``) {
        params.set(`from`, options.from);
    }
    if (options?.reason !== undefined && options.reason !== ``) {
        params.set(`reason`, options.reason);
    }
    const query = params.toString();
    return query === `` ? `intentic://repair` : `intentic://repair?${query}`;
};

/* Page load is complete only when the document reports `readyState === "complete"`. */
const pageLoaded = (): boolean => document.readyState === `complete`;

/* A navigation, not a fetch, since that's what the app intercepts. */
// Handed over one at a time, a beat apart. WebKit (the Linux and macOS webviews) schedules a `location.href` change and
// lets a second one in the same task replace it, so links sent together (WindowControls' `ready` beside `mode`, a local
// window's `dirty` beside both) reached the app as the last of them: the app then took the page for one that draws no
// title bar, or a window with unsaved edits for a clean one. Each link now leaves only after the one before it has been
// started, which the app's navigation handler sees one by one.
const LINK_GAP_MS = 50;
const waitingLinks: string[] = [];
let handingOver = false;

const handNextLink = (): void => {
    const link = waitingLinks.shift();
    if (link === undefined) {
        handingOver = false;
        return;
    }
    globalThis.location.href = link;
    // allow(product-polling): a gap between links the desktop app's navigation handler must see one at a time; ends with the queue
    setTimeout(handNextLink, LINK_GAP_MS);
};

export const openDesktopLink = (link: string): void => {
    waitingLinks.push(link);
    if (handingOver) {
        return;
    }
    handingOver = true;
    if (pageLoaded()) {
        handNextLink();
        return;
    }
    window.addEventListener(`load`, handNextLink, { once: true });
};

// Every sign-in surface funnels through here rather than reimplementing "this webview can't ask Google" each time.
// `useGoogleIdentity.renderButton` now refuses in this posture too, so the rule holds even if a caller forgets to
// check.
// `pickAccount` is the press that means "not that Google account": it rides all the way to the browser page
// (setup_link.rs, auth.rs), which then refuses every silent road and puts Google's chooser up. Nothing downstream
// can infer it — a browser signed into one Google account and one platform account looks the same either way — so a
// surface that drops it turns a switch into the same sign-in again.
export const signInThroughBrowser = (options?: { readonly pickAccount?: boolean }): void =>
    openDesktopLink(options?.pickAccount === true ? `${DESKTOP_SIGN_IN_LINK}?switch=1` : DESKTOP_SIGN_IN_LINK);
