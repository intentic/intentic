// The desktop app as the browser sees it: the app's windows load this SPA and mark themselves via
// `__INTENTIC_DESKTOP__` (injected by Tauri). Everything here builds an `intentic://` link, never IPC, since the
// app intercepts those navigations in Rust; the identical link also works from an external browser via OS routing.
// In Intentic Browser's own window the same link is said to the app without going to it (`__INTENTIC_TELL__`).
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
     * from it, and its windows are neither minimised nor maximised. */
    osScreen?: boolean;
    /* THIS PAGE DRAWS THE BAR OF THAT SCREEN, and the app hides sway's own while it is up: Intentic Browser's strip
     * (osScreen.ts `drawsOsBar`). */
    osShell?: boolean;
    /* THIS BUILD HAS SYSTEM SETTINGS (2026-12-22, `intentic://shell?open=settings[&at=sound]`, the app's
     * windows/system_settings.rs): this computer's network, sound, screens, lock, updates and power in a window of its own
     * over whatever is on screen. An older one refuses the link, so the page then offers no way there. */
    osSettings?: boolean;
    /* THIS BUILD CARRIES HOW EACH SANDBOX STANDS TO THIS COMPUTER'S RAIL (presence/desktopPresence.ts; its presence.rs), and
     * says when that rail is on screen (onScreen.ts `mirrored`). To an older one the page says nothing. */
    presence?: boolean;
    /* THIS BUILD OFFERS THE APPS OF THE PERSON'S PINNED SANDBOXES ON A NEW TAB (presence/desktopApps.ts; its
     * browser/pinned_apps.rs). An older one drops the link. */
    pinnedApps?: boolean;
    /* THIS BUILD OFFERS THE FOLDERS OF THE SANDBOX THIS PC CAME WITH ON A NEW TAB, and has a tab for its files (2026-12-29,
     * presence/desktopFolders.ts; its browser/own_folders.rs). An older one drops the link. */
    ownFolders?: boolean;
    /* THIS PAGE STANDS IN A TAB OF INTENTIC BROWSER (2026-12-23, the app's browser/editor.rs), where a new tab lists the
     * sandboxes and each is a tab: the rail then lists none, and the page says which one it is on
     * (presence/intenticBrowser.ts). */
    inBrowser?: boolean;
    /* THE BROWSER'S BAR IS OVER THIS PAGE AND HAS WHAT IT ASKS FOR ON IT (`intentic://window?do=bar`, the app's
     * browser/bar.rs; shell/browserBar.ts). An older one gives a sandbox the whole window and drops the link. */
    pageBar?: boolean;
    /* THAT BAR ALSO HAS WHAT THIS PAGE IS WRITTEN IN, READ AND CHOSEN FROM BY, in its middle too (2026-12-28,
     * workbench/bar/barControls.ts): the page then draws none of it itself. An older app knows presses alone. */
    pageControls?: boolean;
    /* THIS BUILD GOES ON MAKING THIS PC'S OWN SANDBOX WHEN A PAGE ASKS (`intentic://window?do=own-again`, the app's
     * own_sandbox.rs; presence/ownSandbox.ts), after that stopped. An older one drops the link. */
    ownSandboxAgain?: boolean;
    /* A SIGN-IN TAKEN IN THIS PAGE MAY END ON THE NEW TAB IT WAS ASKED FOR ON (2026-12-27, `intentic://window?do=signed-in`,
     * the app's browser/editor.rs; presence/intenticBrowser.ts). An older one drops the link. */
    signInEnds?: boolean;
    /* THIS BUILD ASKS A PAGE FOR A PASS TO SEND A DOWNLOAD TO ONE OF THE PERSON'S SANDBOXES (2026-12-27, presence/desktopSends.ts;
     * its browser/downloads/pass.rs). An older one sends only to those connected to the browser. */
    sendPasses?: boolean;
    /* THIS BUILD RESTARTS ITSELF ONTO AN UPDATE WHILE IT IS IN THE TRAY AND NOBODY IS USING IT (2026-12-29, its
     * update/quiet.rs), unless a page of it says it holds work a restart would end (`intentic://window?do=holds`). An older
     * one only ever restarts on a press, and drops the link. */
    quietUpdates?: boolean;
    /* The app came up on such an update by itself (appUpdate.ts `updatedQuietly`). */
    updatedQuietly?: boolean;
}

declare global {
    interface Window {
        __INTENTIC_DESKTOP__?: DesktopWebview;
        /* One random string per launch of the desktop app, injected into every webview it opens (windows.rs). The page
         * never sends it to analytics (analytics.ts). */
        __INTENTIC_LAUNCH_ID__?: string;
        /* Takes a link this page would go to, and answers whether the app was told (its browser/engine/tells.rs). Only in a
         * window of the app's own engine, which begins a process for every address a page goes to. */
        __INTENTIC_TELL__?: (link: string) => boolean;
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

/** Tells the app the account and its sandboxes, when either changed since it was last told; nothing after a sign-out. Never
 *  from the face on this computer's sandboxes (local.ts `sandboxFace`), whose list is this computer's, not the account's
 *  (2026-12-18). */
export const announceDesktopRoster = (entries: readonly DesktopRosterEntry[], account?: DesktopRosterAccount): void => {
    if (desktopVersion() === undefined || window.__INTENTIC_SANDBOX_FACE__ === true) {
        return;
    }
    const link = desktopRosterLink(entries, account);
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

/* WORK A RESTART OF THE APP WOULD END, said by a page of it that is out of sight (shell/quietUpdate.ts): a call, a file with
   unsaved changes, an upload. The app restarts itself onto an update only while no page of it says so. */
export const tellDesktopHolds = (held: boolean): void => {
    if (desktopApp()?.quietUpdates === true) {
        openDesktopLink(`intentic://window?do=holds&value=${held ? 1 : 0}`);
    }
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

/** Says that the app this tab was opened for may have a window on this screen (Intentic OS): the tab is kept for that once this
 *  page closes itself, and the window stands in it. Not `on`, the page has the app itself. An app older than this drops the verb,
 *  and the tab goes. */
export const awaitAppWindow = (on: boolean): void => {
    if (desktopVersion() !== undefined) {
        openDesktopLink(`intentic://window?do=awaits&value=${on ? 1 : 0}`);
    }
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

// A link to the app with the values there are: a blank name or folder on it is one the app would act on, so absent, blank and
// false are all left out.
const appLink = (verb: string, values: Readonly<Record<string, string | boolean | undefined>>): string => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
        if (value !== undefined && value !== false && value !== ``) {
            params.set(key, value === true ? `1` : value);
        }
    }
    return params.size === 0 ? `intentic://${verb}` : `intentic://${verb}?${params.toString()}`;
};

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
export const desktopSetupLink = (args: DesktopSetupArgs): string =>
    appLink(`setup`, {
        code: args.code,
        sandbox: args.sandboxId,
        name: args.name,
        // Never both: the app would sync the folder it picked into the project AND a made-up one into /work.
        syncDir: args.project === undefined || args.project === `` ? args.syncDir : undefined,
        project: args.project,
        profile: args.profile,
        stay: args.stay,
        platform: args.platformUrl,
    });

// Stops the app's install on this computer for a sandbox the page is taking to a machine of ours: that machine adopts
// the sandbox's address, and a download left going would end in an announce the platform refuses. The app hears it only
// from its own window, and stops only an install it runs for this very sandbox (the app's setup_link.rs); an app from
// before it hears nothing.
export const desktopSetupStopLink = (sandboxId: string): string => appLink(`setup-stop`, { sandbox: sandboxId });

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
export const desktopAuthLink = (handoff: string, state: string, profile?: string): string => appLink(`auth`, { handoff, state, profile });

interface DesktopSyncArgs {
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
export const desktopSyncLink = (args: DesktopSyncArgs): string => appLink(`sync`, { ...args });

// Swaps a sandbox onto a different image: no hash means the fresh `:stable` base, a hash means the owner-approved
// overlay pinned to it, `rollback` means the image before the last update. A rollback sends no digest even if one
// is at hand, since it names a different destination image entirely.
export const desktopRecreateLink = (slug: string, hash?: string, rollback = false): string =>
    appLink(`recreate`, { slug, rollback, hash: rollback ? undefined : hash });

// Runs `ic sandbox fix` for a sandbox on the machine this app runs on, in the app's own window, with nothing to paste:
// the recovery panel's button for a reader already in the app. `code` is the fix code that lets the run report back to
// the page (FixCodeSchema), absent where the platform minted none.
export const desktopFixLink = (slug: string, code?: string): string => appLink(`fix`, { slug, code });

// Opens a chat with an agent on this computer itself, outside every sandbox, for a reader whose sandbox cannot be
// reached: the app opens a window on its own folder with the first message written and unsent (`intentic://agent-here`,
// taken from the app's own windows only). `slug` names the sandbox the reader was looking at, absent where there is none.
export const desktopAgentHereLink = (slug?: string): string => appLink(`agent-here`, { slug });

/** Opens Repair in the desktop app's main window (`intentic://repair`, repair/mod.rs). */
export const desktopRepairLink = (options: { slug?: string; from?: string; reason?: string } = {}): string => appLink(`repair`, options);

/* Page load is complete only when the document reports `readyState === "complete"`. */
const pageLoaded = (): boolean => document.readyState === `complete`;

/* Told, where the app takes a link so: nothing is gone to, so none waits for the one before it or for the page to load. */
const tellApp = (link: string): boolean => window.__INTENTIC_TELL__?.(link) === true;

/* A navigation, not a fetch, since that's what the app intercepts. */
// Handed over one at a time, a beat apart. WebKit (the Linux and macOS webviews) schedules a `location.href` change and
// lets a second one in the same task replace it, so links sent together (WindowControls' `ready` beside `mode`, a local
// window's `dirty` beside both) reached the app as the last of them: the app then took the page for one that draws no
// title bar, or a window with unsaved edits for a clean one. Each link now leaves only after the one before it has been
// started, which the app's navigation handler sees one by one.
const LINK_GAP_MS = 50;
const waitingLinks: { readonly link: string; readonly about?: string | undefined }[] = [];
let handingOver = false;

const handNextLink = (): void => {
    const next = waitingLinks.shift();
    if (next === undefined) {
        handingOver = false;
        return;
    }
    if (tellApp(next.link)) {
        handNextLink();
        return;
    }
    globalThis.location.href = next.link;
    // allow(product-polling): a gap between links the desktop app's navigation handler must see one at a time; ends with the queue
    setTimeout(handNextLink, LINK_GAP_MS);
};

/** `about`: what the link says how things are of. One still waiting to say the same is not news any more, and this goes in
 *  its place: a page that says it at every letter typed would otherwise be heard a gap a letter behind. */
export const openDesktopLink = (link: string, about?: string): void => {
    const stale = about === undefined ? -1 : waitingLinks.findIndex((waiting) => waiting.about === about);
    if (stale >= 0) {
        waitingLinks.splice(stale, 1, { link, about });
        return;
    }
    // Behind those that wait, where some do: the app hears them in the order they were said in.
    if (!handingOver && tellApp(link)) {
        return;
    }
    waitingLinks.push({ link, about });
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
