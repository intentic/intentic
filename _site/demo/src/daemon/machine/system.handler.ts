import { refuse } from "@intentic/contract-serve";
import type { ScreenApps } from "@intentic/sandbox-contract/schemas/screen-apps";
import { type ScreenBrowserAnswer, screenBrowserSite } from "@intentic/sandbox-contract/schemas/screen-browser";
import type { Info } from "@intentic/sandbox-contract/schemas/system";
import { closeOwnBrowser, closeOwnTab, OWN_SESSION, openOwnBrowser, ownSession } from "../../browser";
import { DESK_SANDBOX_NAME } from "../../fixture/desk";
import { joinedDevices } from "./pairedComputers";
import { demoCommandSaid, demoDevices, demoEgressOwnerKeys, switchDemoPairings } from "../../fixture/devices";
import { demoBrowsingHistory, demoForgetBrowsing, demoSearchSuggestions } from "../../fixture/browsing/history";
import { inProcessSubagents } from "../../fixture/fleet";
import { handedOnSessions } from "../../fixture/home/handedOn";
import { homeSandboxOf } from "../../fixture/home/sandboxAt";
import { demoMetrics } from "../../fixture/metrics";
import { demoDiskPressure, demoStorageCancel, demoStorageClean, demoStorageReport, demoStorageScan } from "../../fixture/storage";
import { demoQuiet, deskEdition, homeRecording } from "../../mode";
import { demoBootedAt } from "../../outage";
import { demoState } from "../../states";
import { agentFlow, sandboxFlow } from "./deviceFlows";
import { checkoutDevices, devRebuildCommand, restartDemoCheckout } from "../checkout/rebuild";
import { demoReach } from "../account/reach";
import { events } from "../events";
import { manifestProblems, repairManifest } from "./settingsManifests";
import { withBrowserTools } from "./browserTools";
import { needsYou } from "./needsYou";
import { closeRecordedBrowser, closeRecordedPage, recordedBrowsers } from "./recordedBrowsers";
import { roster, STARTED_AT } from "../board/roster";
import { closeTerminal, forceQuitTerminal, killTerminal, reopenTerminal, terminalScrollback, terminalsList } from "./terminals";
import type { Doors } from "../doors";
import { desktopState } from "../../desktop";
import { presentationAt } from "../../world/sandboxRegistry";
import { configureAutoUpdate, skipRelease, withUpdateState } from "./updates";

// The image is the one a sandbox with its own environment runs (the base with the Environment page's recipe built on it),
// named as the machine that built it names it: the longest reference the Overview's heading is asked to hold.
const info: Omit<Info, `running`> = {
    name: deskEdition ? DESK_SANDBOX_NAME : `acme-shop`,
    image: `intentic-sandbox-dev-env-sandbox-5f0c2a91d7e3:9c41e07b2d58`,
    version: `demo`,
    latest: `demo`,
    updateAvailable: false,
};

// The sites the visitor, as the owner, lets agents use in the browser shown on their screen (Access ▸ Allowed, "Sandbox
// browser on your screen"): two allowed a while ago, so the list and its pause are seen; a write lasts the visit.
let screenBrowserAccess: ScreenBrowserAnswer = {
    opened: true,
    paused: false,
    sites: [
        { site: `github.com`, addedAt: new Date(Date.now() - 3 * 86_400_000).toISOString() },
        { site: `docs.stripe.com`, addedAt: new Date(Date.now() - 26 * 3_600_000).toISOString() },
    ],
};
const writeScreenBrowserAccess = (paused: boolean, typed: readonly string[]): ScreenBrowserAnswer => {
    const added = new Map(screenBrowserAccess.sites.map((entry) => [entry.site, entry.addedAt]));
    const sites = [...new Set(typed.map(screenBrowserSite).filter((site): site is string => site !== undefined))];
    screenBrowserAccess = { opened: true, paused, sites: sites.map((site) => ({ site, addedAt: added.get(site) ?? new Date().toISOString() })) };
    return screenBrowserAccess;
};

// THE APPS THIS SANDBOX CAN SHOW ON ITS OWNER'S SCREEN (contract screen-apps.ts):
// a browser its agent can drive, a few desktop apps with icons of their own, one with none, and one that ends as it starts
// (an X11-only app finds no display there), so a refusal is seen too. A web link opens in the browser.
const appIcon = (ground: string, glyph: string): string =>
    `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="4" y="4" width="40" height="40" rx="10" fill="${ground}"/>${glyph}</svg>`)}`;
const screenApps: ScreenApps = {
    drawing: true,
    reason: null,
    apps: [
        { id: `_browser`, name: `Chromium`, note: `This sandbox's web browser`, drivable: true, icon: appIcon(`#1a73e8`, `<circle cx="24" cy="24" r="11" fill="none" stroke="#fff" stroke-width="4"/><circle cx="24" cy="24" r="4" fill="#fff"/>`) },
        { id: `org.gimp.GIMP`, name: `GNU Image Manipulation Program`, note: `Image Editor`, drivable: false, icon: appIcon(`#5c5543`, `<path d="M14 32l10-16 10 16z" fill="#f5c211"/>`) },
        { id: `org.gnome.Calculator`, name: `Calculator`, note: `Calculator`, drivable: false, icon: appIcon(`#3d3846`, `<path d="M16 18h16M16 24h16M16 30h10" stroke="#fff" stroke-width="3" stroke-linecap="round"/>`) },
        { id: `libreoffice-writer`, name: `LibreOffice Writer`, note: `Word Processor`, drivable: false, icon: appIcon(`#2a7fd4`, `<path d="M15 15h18v18H15z" fill="#fff"/><path d="M18 20h12M18 24h12M18 28h8" stroke="#2a7fd4" stroke-width="2"/>`) },
        { id: `org.inkscape.Inkscape`, name: `Inkscape`, note: `Vector Graphics Editor`, drivable: false, icon: null },
        { id: `display-im7.q16`, name: `ImageMagick (color depth=q16)`, note: `Display and edit image files`, drivable: false, icon: null },
    ],
    browser: `_browser`,
};

// The fixture's identity, with the update state the owner's presses left (daemon/updates.ts), and the boot a move of
// this sandbox replaces (outage.ts), by which the page tells it is back.
const infoNow = (): Info => withUpdateState({ ...info, running: { build: { base: info.image ?? `` }, bootedAt: demoBootedAt() } });

export const systemDoors = {
    events,
    info: infoNow,
    // Its name and logo, as each address keeps them; there is nothing newer to fetch.
    presentation: (_input, call) => presentationAt(call.url),
    presentationRefresh: (_input, call) => ({ ...presentationAt(call.url), refreshed: true }),
    session: () => ({ token: `demo-session`, expiresAt: Date.now() + 30 * 24 * 3_600_000, email: `ada@acme.dev` }),
    presence: () => ({ ok: true }),
    usage: () => ({ accounts: [] }),
    // Asked only while geek metrics are on (the board's gauges); it drifts per request, so the polling is visible.
    metrics: () => demoMetrics(Date.now(), roster.agents),
    // The Overview's Disk card: a scan already on hand, a rescan on request, and a clean that frees its category.
    storage: () => demoStorageReport(),
    diskPressure: () => demoDiskPressure(),
    needsYou: () =>
        needsYou({ info: async () => infoNow(), diskPressure: async () => demoDiskPressure(), devices: async () => ({ devices: checkoutDevices(demoDevices(Date.now())) }) }),
    scanStorage: () => demoStorageScan(),
    cancelStorageScan: () => demoStorageCancel(),
    cleanStorage: ({ category }) => demoStorageClean(category),
    // The demo's report lists no conversation checkouts, so no row offers a press; one that comes anyway frees nothing.
    pressCheckout: ({ id }) => ({ id, removed: [] }),
    // The ordinary demo has no host reading; fleet=blocked does, and its press gives Windows memory back after the couple
    // of seconds a real one takes.
    reclaimMemory: async () => {
        if (demoState(`fleet`) !== `blocked`) {
            return { outcome: `refused` as const, why: `no-host` as const };
        }
        await new Promise((resolve) => setTimeout(resolve, 2_500));
        return {
            outcome: `reclaimed` as const,
            givenBytes: 1_500 * 1_048_576,
            host: { name: `rog`, beforeBytes: 7_270 * 1_048_576, afterBytes: 8_500 * 1_048_576 },
        };
    },
    // The sessions the sandbox holds, with whatever other stores' work started (daemon/terminals.ts).
    terminals: terminalsList,
    killTerminal,
    closeTerminal,
    reopenTerminal,
    forceQuitTerminal,
    terminalScrollback,
    // Settings files with a key nobody reads, and the button that takes one out (daemon/manifests.ts).
    manifestProblems,
    repairManifest,
    // One still-driven browser session and one already closed, rendered as history, not a broken stream.
    // Quiet, the agent has put its browser down: the session is history, so the status bar has no open one to count.
    browsers: () => {
        const now = Date.now();
        const mine = ownSession(now);
        return {
            sessions: [
                ...(mine === undefined ? [] : [withBrowserTools(mine)]),
                ...recordedBrowsers(now).map((session) =>
                    demoQuiet() && session.running ? { ...session, running: false, finishedAt: session.activityAt } : session,
                ),
            ],
        };
    },
    // The visitor's own window opens for real (browser.ts): a tab per call, its picture drawn from the address.
    openBrowser: ({ url }) => openOwnBrowser(url),
    // The owner's own computers. Without this the Devices tab could only say it had nothing to show, so nothing
    // under a paired folder — the sync switches, and the two answers to a conflict — was ever drawn.
    devices: () => ({ devices: [...checkoutDevices(demoDevices(Date.now())), ...joinedDevices()] }),
    // What each sandbox of the demo's world is tied to, by the address it was asked at: the account's access map (reach.ts).
    reach: (_input, call) => demoReach(call.url),
    // What a loosening of a sandbox's network fence is signed over, and the exceptions offered for it (fixture/devices.ts).
    egressOwnerKeys: () => demoEgressOwnerKeys(),
    // The agent's own two verbs, streamed as the daemon streams them: progress lines, then the machine's sentence.
    // Each environment of a PC answers for itself, which is what a machine-wide update walks through — without this
    // the only state that page could show was the refusal of a route nobody serves.
    runDeviceAgentFlow: ({ id, op }) => agentFlow(id, op),
    // The container verbs and the unpair a removal ends with, answered the way a machine does, so a batch over
    // several rows can be pressed and watched rather than refused as a route nobody serves.
    manageDeviceSandbox: ({ id, slug, op, setupCode }) => sandboxFlow(slug, op, setupCode, id),
    // A checkout rebuild's commands are answered by the rebuild they act on (daemon/checkout/rebuild.ts), and the drift row's
    // restart catches a checkout-built sandbox up with the page.
    runDeviceCommand: ({ id, command, sandboxId }) => {
        const rebuild = devRebuildCommand(command);
        if (rebuild !== undefined) {
            return rebuild;
        }
        if (command === `dev-restart`) {
            restartDemoCheckout();
        }
        switchDemoPairings(id, command, sandboxId);
        return { ok: true, refused: false, message: demoCommandSaid(command, sandboxId) };
    },
    // The visitor's own window closes for real (browser.ts); a recorded agent's leaves the list (recordedBrowsers.ts).
    closeBrowser: ({ name }) => {
        if (name !== OWN_SESSION) {
            return closeRecordedBrowser(name);
        }
        closeOwnBrowser();
        return { ok: true };
    },
    closeBrowserPage: ({ name, pageId }) => {
        if (name !== OWN_SESSION) {
            return closeRecordedPage(name, pageId);
        }
        closeOwnTab(pageId);
        return { ok: true };
    },
    // Where the browsers have been, for the address bar's suggestions and the history page, and the engine's own
    // suggestions, canned (fixture/browsing/history.ts).
    browsingHistory: (input) => demoBrowsingHistory(input),
    forgetBrowsingHistory: (input) => demoForgetBrowsing(input),
    searchSuggestions: (input) => demoSearchSuggestions(input),
    // The sandbox's own desktop, drawn and streamed in the page (desktop.ts): up, with its windows.
    desktop: () => desktopState(),
    screenApps: () => screenApps,
    launchScreenApp: async ({ id, url }) => {
        const app = screenApps.apps.find((each) => each.id === id);
        if (url !== undefined && app !== undefined && !app.drivable) {
            return refuse(`${app.name} doesn't open web pages: a link opens in this sandbox's browser.`, 400);
        }
        await new Promise((resolve) => setTimeout(resolve, 600));
        return id === `display-im7.q16`
            ? refuse(`ImageMagick (color depth=q16) ended as it started: display-im7.q16: unable to open X server \`' @ error/display.c/DisplayImageCommand/412.`, 502)
            : { ok: true as const };
    },
    subagents: (_input, call) => ({
        sessions: [
            ...(deskEdition || demoQuiet() ? [] : inProcessSubagents(STARTED_AT)),
            ...(homeRecording ? handedOnSessions(homeSandboxOf(call.url), STARTED_AT) : []),
        ],
    }),
    // The owner's say over taking updates by itself, and a release not to offer again (daemon/updates.ts).
    autoUpdate: (input) => configureAutoUpdate(input),
    skipUpdate: ({ version }) => skipRelease(version),
    screenBrowserAccess: () => screenBrowserAccess,
    setScreenBrowserAccess: ({ paused, sites }) => writeScreenBrowserAccess(paused, sites),
} satisfies Doors<`system`>;
