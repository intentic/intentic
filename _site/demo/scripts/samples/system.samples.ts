import { STATE_DIR } from "@intentic/constants";
import type { GroupSamples } from "./context.ts";

export const systemSamples: GroupSamples<`system`> = ({ host }) => ({
    events: { clientId: `smoke` },
    info: undefined,
    presentation: undefined,
    presentationRefresh: undefined,
    session: undefined,
    presence: { clientId: `smoke`, idle: false },
    usage: undefined,
    metrics: undefined,
    terminals: undefined,
    browsers: undefined,
    devices: undefined,
    egressOwnerKeys: undefined,
    runDeviceAgentFlow: { id: host, op: `restart` },
    // A log tail and a pause: the two that leave the fixture's containers and pairings as they were.
    manageDeviceSandbox: { id: host, slug: `docs-site`, op: `logs` },
    runDeviceCommand: { id: host, command: `sync-pause`, sandboxId: `billing-api` },
    openBrowser: { url: `https://example.com` },
    // A tab of the checkout agent's recorded browser closed, and the finished signup session put away.
    closeBrowser: { name: `browser-flaky-signup` },
    closeBrowserPage: { name: `browser-checkout-stripe`, pageId: `page_docs` },
    desktop: undefined,
    screenApps: undefined,
    // A web link, opened in the sandbox's own browser.
    launchScreenApp: { id: `_browser`, url: `https://example.com/` },
    // The fixture's two sites written back unpaused: each keeps its addedAt, so the list reads as it was.
    screenBrowserAccess: undefined,
    setScreenBrowserAccess: { paused: false, sites: [`github.com`, `docs.stripe.com`] },
    browsingHistory: { profile: `_own` },
    // A page the fixture never had: nothing to forget, and the rest of the visit sees the same history.
    forgetBrowsingHistory: { profile: `_own`, forget: { kind: `urls`, urls: [`https://never-visited.test/`] } },
    searchSuggestions: { q: `router`, engine: `brave` },
    subagents: undefined,
    storage: undefined,
    diskPressure: undefined,
    needsYou: undefined,
    reclaimMemory: undefined,
    scanStorage: undefined,
    cancelStorageScan: undefined,
    cleanStorage: { category: `logs` },
    // A conversation the demo does not list: nothing is removed.
    pressCheckout: { id: `demo-checkout`, press: `cleanBuildOutput` },
    // Leaves the switch on and nothing skipped, as it was.
    autoUpdate: { enabled: true },
    skipUpdate: { version: null },
    terminalScrollback: { name: `agent-checkout-stripe`, lines: `200` },
    // The settings file's misspelt key renamed to what it meant; the session closed last.
    manifestProblems: undefined,
    repairManifest: { path: `${STATE_DIR}/config/settings.json`, key: `autoLnad`, to: `autoLand` },
    // Closed with its undo still open and taken back, so the kill below still finds it; nothing runs in it to force quit.
    closeTerminal: { name: `agent-checkout-stripe` },
    reopenTerminal: { name: `agent-checkout-stripe` },
    forceQuitTerminal: { name: `agent-checkout-stripe` },
    killTerminal: { name: `agent-checkout-stripe` },
    reach: undefined,
});
