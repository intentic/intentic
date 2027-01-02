import { errorMessage } from "@intentic/base/errors";
import { parseWebextPairingCode, redeemPairing } from "@intentic/sandbox-contract/webext";
// Named imports, as in store.ts: the `z` namespace would keep zod's locales in the bundle.
import { literal, object, string } from "zod";
import { isAppOrigin, senderOrigin } from "../content/app-origins.js";
import { agentWindow, forgetClosedWindow, rememberBounds, showTab } from "./agent-window.js";
import { answerAsking, clearStaleAsking } from "./asking.js";
import { connecting } from "./connecting.js";
import { closeLink, ensureLinks, followLinkAlarm, LINK_ALARM, linkState } from "./link.js";
import { ALL_SITES, type PasswordsPageState, type PopupCommand, type PopupState, type SandboxState } from "./messages.js";
import { type PairedSandbox, passwordsNudgeShowing, sandboxKey, sandboxName, store } from "./store.js";
import { fileUnmodedGrants, grantsFrom } from "./tools/tab-access.js";
import { openPanel, refreshBadge } from "./tools/access.js";
import { notifySandboxGrantsChanged } from "./tools/grants-changed.js";
import {
    addNeverSaveHost,
    disablePasswordsInBrowser,
    enablePasswordsInBrowser,
    followPasswordsGrant,
    handlePasswordContentMessage,
    hostFromSender,
    passwordsCheck,
    passwordsStartup,
    passwordsUiStatus,
    setBrowserSavingQuiet,
    syncPasswordContentScript,
    type PasswordContentMessage,
} from "./passwords/passwords.js";
import { dismissNudge, retryNudgePage } from "./passwords/nudge.js";
import { forgetSignInTab } from "./passwords/sign-in-steps.js";
import { siteOf } from "./policy.js";
import { kept } from "./scripts/kept.js";
import { followAvailability, listenToScripts, syncScripts } from "./scripts/runtime.js";
import { scriptsState } from "./scripts/view.js";
import { choose, granted, owner } from "./site-grants.js";
import { answerScriptRequest, personAutoUpdate, personRemove, personToggle } from "./tools/scripts.js";

// The service worker's entry point: keeps the socket up and answers the popup. Deliberately holds no state,
// since Chrome rebuilds this module from scratch on every run; only storage and these listeners survive. A
// long-lived object here would be a bug invisible until thirty idle seconds pass.

// Keeps the paired sandboxes' tokens out of reach of any content script: none of this extension's reads storage, so
// only its own pages and this worker need it. Absent in Firefox, and a Chrome whose local area cannot be narrowed
// refuses the call; either way storage stays as the browser keeps it by default.
const trustedStorageOnly = async (): Promise<void> => {
    try {
        await chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
    } catch (error) {
        console.warn("intentic: this browser kept storage open to content scripts", error);
    }
};

// Coalesces concurrent wake calls (module startup immediately followed by onStartup/onInstalled) into one pass.
let waking: Promise<void> | undefined;
const wake = (): void => {
    if (waking !== undefined) {
        return;
    }
    listenToScripts();
    waking = Promise.all([
        trustedStorageOnly(),
        // A build from before several sandboxes could be paired kept its one in other keys: moved first, so the first dial
        // finds it, and the keepalive alarm (set only while some sandbox is paired) counts it.
        store.migrate().then(async (sandboxes) => {
            await Promise.all([followLinkAlarm(sandboxes), ensureLinks(sandboxes)]);
        }),
        refreshBadge(),
        passwordsStartup(),
        clearStaleAsking(),
        // Chrome clears every user script registration when the extension updates; this puts them back, and brings in a
        // change made while no worker ran (a site revoked from the browser's settings).
        syncScripts(),
    ])
        .then(() => undefined)
        .finally(() => {
            waking = undefined;
        });
};

chrome.runtime.onInstalled.addListener(wake);
// An update from before a site's mode was required keeps the agent's sites (tab-access.ts `fileUnmodedGrants`).
chrome.runtime.onInstalled.addListener((details) => {
    if (details?.reason === "update") {
        void fileUnmodedGrants();
    }
});
chrome.runtime.onStartup.addListener(wake);
// At the browser's start and at this extension's install or update, never on every wake of the worker (each one would
// start the native host): Passwords hears how this browser stands, and the person is asked once to turn saving on when
// it should be (passwords/nudge.ts).
chrome.runtime.onStartup.addListener(() => void passwordsCheck());
chrome.runtime.onInstalled.addListener(() => void passwordsCheck());
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === LINK_ALARM) {
        void ensureLinks();
        void followAvailability();
        // The Passwords page waiting for a window to open in (the browser still starting when it was due).
        void retryNudgePage();
    }
});
// A two-step sign-in's user name goes with its tab (passwords/sign-in-steps.ts).
chrome.tabs.onRemoved.addListener((tabId) => forgetSignInTab(tabId));

// What saving sign-ins needs, granted or taken away (passwords/passwords.ts): a Turn on whose popup Chrome's dialog closed
// finishes, and Passwords hears how this browser stands now.
const touchesSaving = (changed: { origins?: string[]; permissions?: string[] }): boolean =>
    (changed.origins ?? []).includes(ALL_SITES) || (changed.permissions ?? []).some((permission) => permission === "nativeMessaging" || permission === "privacy");

// A site revoked in Chrome's own settings, not this popup: the mode kept for it is now meaningless, and leaving
// it would silently restore "read and act" if re-granted.
chrome.permissions.onRemoved.addListener((removed) => {
    void Promise.all((removed.origins ?? []).map(async (origin) => await store.forgetMode(origin))).then(syncScripts);
    if (touchesSaving(removed)) {
        void followPasswordsGrant();
    }
});

// The agent's own window (agent-window.ts): wherever the person moves it is where the next one opens, and once they
// close it the next `open` makes another.
chrome.windows.onBoundsChanged.addListener((window) => void rememberBounds(window));
chrome.windows.onRemoved.addListener((windowId) => void forgetClosedWindow(windowId));

// A site Chrome just granted, from its own dialog (the popup that asked is closed by then) or its own site-access menu:
// filed with the mode the person picked, or as read only when it answers an agent's request (site-grants.ts). Once
// filed, every paired sandbox is told, so an agent waiting on `ask_access` goes on now (grants-changed.ts, 2026-10-20).
chrome.permissions.onAdded.addListener((added) => {
    void granted(added.origins ?? []).then(notifySandboxGrantsChanged);
    // A sandbox's own origin, granted from a Connect press whose popup Chrome's dialog closed: its pairing ends here.
    void connect.granted(added.origins ?? []);
    // A site a script needs coming back starts it again; the userScripts permission itself is followed by the popup.
    void syncScripts();
    if (touchesSaving(added)) {
        void followPasswordsGrant();
    }
});

const readState = async (cachedPasswords = false): Promise<PopupState> => {
    const [data, permissions, asking, windows] = await Promise.all([
        store.popupData(),
        chrome.permissions.getAll(),
        store.asking(),
        store.agentWindows(),
    ]);
    const grants = grantsFrom(permissions.origins, data.modes, data.sandboxes);
    const keys = data.sandboxes.map((sandbox) => sandboxKey(sandbox.url));
    const [extras, passwords, scripts, openWindows] = await Promise.all([
        store.sandboxExtras(keys),
        passwordsUiStatus({ cached: cachedPasswords, preloaded: { enabled: data.pwOn, turnedOff: data.pwOff } }),
        scriptsState({ sandboxes: data.sandboxes, paused: data.paused, grants }),
        Promise.all(keys.map(async (key) => (await agentWindow(key, windows)) !== undefined)),
    ]);
    const sandboxes: SandboxState[] = data.sandboxes.map((sandbox, index) => {
        const key = keys[index]!;
        return {
            url: key,
            name: sandboxName(sandbox),
            link: linkState(key),
            scopes: extras.scopes.get(key)!,
            agentWindowOpen: openWindows[index] === true,
            logo: extras.logos.get(key),
        };
    });
    const { inbox: offered, failed } = data;
    return {
        sandboxes,
        grants,
        pending: data.pending,
        offered:
            offered === undefined
                ? undefined
                : {
                      url: sandboxKey(offered.url),
                      name: sandboxName(offered),
                      from: offered.from,
                      paired: sandboxes.some((sandbox) => sandbox.url === sandboxKey(offered.url)),
                      failed: failed?.url === sandboxKey(offered.url) ? failed.error : undefined,
                  },
        paused: data.paused,
        log: data.log,
        settings: data.settings,
        passwords,
        passwordsNudge: passwordsNudgeShowing(data.nudge),
        asking,
        scripts,
    };
};

// Redeems a pairing and dials it, beside every sandbox already paired; the popup already obtained the host
// permission, since only a click-backed page can ask for one. A sandbox paired again (its card's Connect pressed once
// more) keeps its place with the fresh token, and its old socket is dropped for one that says the new one.
const pairWith = async (pairing: PairedSandbox): Promise<{ ok: boolean; message: string }> => {
    const enrolled = await redeemPairing(pairing);
    switch (enrolled.kind) {
        case "enrolled":
            break;
        case "unreachable":
            return { ok: false, message: `Could not reach ${pairing.url}. Is the sandbox running?` };
        case "starting":
            return { ok: false, message: `The sandbox is still starting (HTTP ${enrolled.status}). Paste the same code again in a moment.` };
        case "expired":
            return { ok: false, message: `That code has expired. Click Connect again in your sandbox for a fresh one.` };
        case "refused":
            return { ok: false, message: `The sandbox refused the code (HTTP ${enrolled.status}). Click Connect again in your sandbox for a fresh one.` };
        case "unreadable":
            return { ok: false, message: `The sandbox answered something this extension could not read.` };
    }
    const key = sandboxKey(pairing.url);
    const again = (await store.sandbox(key)) !== undefined;
    await store.addSandbox({ ...pairing, token: enrolled.token });
    const parked = await store.inbox();
    if (parked !== undefined && sandboxKey(parked.url) === key) {
        await store.setInbox(undefined);
    }
    await store.append({
        at: Date.now(),
        tool: "connection",
        detail: `${again ? "Reconnected to" : "Connected to"} ${sandboxName(pairing)}`,
        ok: true,
        sandbox: key,
    });
    if (again) {
        closeLink(key);
    }
    await followLinkAlarm();
    await ensureLinks();
    await syncPasswordContentScript().catch((error: unknown) => console.warn("intentic: the Passwords content script could not be brought in step", error));
    await refreshBadge();
    // A paired sandbox is reason enough to ask once about saving sign-ins here (passwords/nudge.ts).
    void passwordsCheck();
    return { ok: true, message: `Connected.` };
};

// A pasted code, or the pairing a sandbox's page parked (`offer`), redeemed once Chrome holds its origin.
const connect = connecting(pairWith);

// Forgets one sandbox and drops its socket; the others stay connected, and sites stay granted, since those are the
// person's decision about this browser, not about that sandbox.
const unpair = async (url: string): Promise<{ ok: true }> => {
    const key = sandboxKey(url);
    const sandbox = await store.sandbox(key);
    closeLink(key);
    await store.forgetSandbox(key);
    await followLinkAlarm();
    // Its scripts stay: the person installed them. A script it was still asking for goes with it.
    await kept.dropRequestsOf(key);
    if (sandbox !== undefined) {
        await owner(`Disconnected ${sandboxName(sandbox)}`);
    }
    await syncPasswordContentScript().catch((error: unknown) => console.warn("intentic: the Passwords content script could not be brought in step", error));
    await refreshBadge();
    void passwordsCheck();
    return { ok: true };
};

// The person said no to the site a sandbox's agent asked for. The no holds for the site, whichever agent asks next:
// it is their decision about this browser.
const decline = async (sandbox: string): Promise<{ ok: true }> => {
    const pending = await store.pendingFor(sandbox);
    if (pending !== undefined) {
        await store.decline(pending.origin, Date.now());
        await store.setPending(sandbox, undefined);
        await owner(`Declined ${siteOf(pending.origin)}`);
    }
    await refreshBadge();
    return { ok: true };
};

// Saving sign-ins in this browser, from the popup's Passwords row and the Passwords page (passwords/passwords.ts).
type PasswordsCommand = Extract<
    PopupCommand,
    { readonly type: "passwords-intent" | "passwords-enable" | "passwords-disable" | "passwords-browser-saving" | "passwords-nudge-dismiss" | "passwords-page" }
>;
const PASSWORDS_COMMANDS: ReadonlySet<PopupCommand["type"]> = new Set([
    "passwords-intent",
    "passwords-enable",
    "passwords-disable",
    "passwords-browser-saving",
    "passwords-nudge-dismiss",
    "passwords-page",
]);
const isPasswordsCommand = (command: PopupCommand): command is PasswordsCommand => PASSWORDS_COMMANDS.has(command.type);

const handlePasswords = async (command: PasswordsCommand): Promise<unknown> => {
    switch (command.type) {
        case "passwords-intent":
            await store.setPasswordsIntent({ quietBrowser: command.quietBrowser, at: Date.now() });
            return { ok: true };
        case "passwords-enable":
            return await enablePasswordsInBrowser({ quietBrowser: command.quietBrowser });
        case "passwords-disable":
            return await disablePasswordsInBrowser();
        case "passwords-browser-saving":
            return await setBrowserSavingQuiet(command.quiet);
        case "passwords-nudge-dismiss":
            await dismissNudge();
            return { ok: true };
        case "passwords-page": {
            const [passwords, nudge] = await Promise.all([passwordsUiStatus(), store.passwordsNudge()]);
            const state: PasswordsPageState = { passwords, nudge: nudge?.reason };
            return state;
        }
    }
};

// The one message a tab may send: the pairing bridge's offer (content/pair-bridge.ts), never a popup command.
const OfferSchema = object({ type: literal("offer"), code: string() });

// From an editor page (content/pair-bridge.ts), at the origin Chrome says it came from; parked, not redeemed, since
// enrolling needs a host permission a page can't get without a click. Parked beside any sandbox already paired: this
// is how a second one is added. The origin goes with it, for the popup to show beside the name the page chose.
const parkOffer = async (code: string, from: string): Promise<{ ok: boolean }> => {
    const pairing = parseWebextPairingCode(code);
    if (pairing === undefined) {
        return { ok: false };
    }
    await store.setInbox({ ...pairing, from });
    await refreshBadge();
    // The person just clicked Connect in their sandbox; the popup is the next step, so it comes to them.
    await openPanel(true);
    return { ok: true };
};

// Connecting and disconnecting sandboxes, apart from the commands about this browser itself.
type PairingCommand = Extract<PopupCommand, { readonly type: "connect" | "connect-finish" | "dismiss-offer" | "unpair" }>;
const PAIRING_COMMANDS: ReadonlySet<PopupCommand["type"]> = new Set(["connect", "connect-finish", "dismiss-offer", "unpair"]);
const isPairing = (command: PopupCommand): command is PairingCommand => PAIRING_COMMANDS.has(command.type);

const handlePairing = async (command: PairingCommand): Promise<unknown> => {
    switch (command.type) {
        case "connect":
            return await connect.arm(command.code);
        case "connect-finish":
            return await connect.finish(sandboxKey(command.sandbox));
        case "unpair":
            return await unpair(command.sandbox);
        case "dismiss-offer":
            await store.setInbox(undefined);
            await store.setConnectFailed(undefined);
            await refreshBadge();
            return { ok: true };
    }
};

// The person's own say over user scripts, apart from the commands above.
type ScriptCommand = Extract<
    PopupCommand,
    { readonly type: "scripts-enabled" | "script-answer" | "script-toggle" | "script-remove" | "script-auto-update" | "script-source" }
>;
const SCRIPT_COMMANDS: ReadonlySet<PopupCommand["type"]> = new Set(["scripts-enabled", "script-answer", "script-toggle", "script-remove", "script-auto-update", "script-source"]);
const isScriptCommand = (command: PopupCommand): command is ScriptCommand => SCRIPT_COMMANDS.has(command.type);

const handleScript = async (command: ScriptCommand): Promise<{ readonly ok: boolean } | { readonly source: string }> => {
    switch (command.type) {
        case "scripts-enabled":
            await owner("Turned on scripts in this browser");
            await followAvailability();
            // Also when an earlier look already saw the API, which only means that look found nothing to bring in.
            listenToScripts();
            await syncScripts();
            return { ok: true };
        case "script-answer":
            return { ok: await answerScriptRequest(command.id, command.accept, command.autoUpdate) };
        case "script-toggle":
            await personToggle(command.id, command.on);
            return { ok: true };
        case "script-remove":
            await personRemove(command.id);
            return { ok: true };
        case "script-auto-update":
            await personAutoUpdate(command.id, command.on);
            return { ok: true };
        case "script-source":
            return { source: (await kept.script(command.id))?.source ?? "" };
    }
};

const handle = async (command: PopupCommand): Promise<unknown> => {
    if (isPairing(command)) {
        return await handlePairing(command);
    }
    if (isScriptCommand(command)) {
        return await handleScript(command);
    }
    if (isPasswordsCommand(command)) {
        return await handlePasswords(command);
    }
    switch (command.type) {
        case "state":
            return await readState(command.cachedPasswords === true);
        case "allow":
            await choose(command.origin, command.mode);
            return { ok: true };
        case "mode":
            await store.setMode(command.origin, command.mode);
            await owner(`Set ${siteOf(command.origin)} to ${command.mode === "act" ? "read and act" : "read only"}`);
            await syncScripts();
            return { ok: true };
        case "revoke":
            await chrome.permissions.remove({ origins: [command.origin] });
            await store.forgetMode(command.origin);
            await owner(`Removed ${siteOf(command.origin)}`);
            await syncScripts();
            return { ok: true };
        case "decline":
            return await decline(command.sandbox);
        case "settings": {
            const before = await store.settings();
            await store.setSettings(command.settings);
            if (before.workIn !== command.settings.workIn) {
                await owner(
                    command.settings.workIn === "own-window" ? "Had the agent work in its own window" : "Had the agent work in the tab in front of you",
                );
            }
            return { ok: true };
        }
        case "pause":
            await store.setPaused(command.value);
            await owner(command.value ? "Paused the agent" : "Resumed the agent");
            await refreshBadge();
            await syncScripts();
            return { ok: true };
        case "answer":
            return { ok: await answerAsking(command.id, command.allow) };
        case "show":
            return { ok: await showTab(command.tabId === undefined ? { sandbox: command.sandbox } : { tabId: command.tabId }) };
    }
};

const handlePasswordChannel = async (message: Record<string, unknown>, sender: chrome.runtime.MessageSender): Promise<unknown> => {
    const type = message["type"];
    if (type === "never-list") {
        return await store.neverSaveHosts();
    }
    if (type === "never") {
        const host = hostFromSender(sender);
        if (host !== undefined) {
            await addNeverSaveHost(host);
        }
        return await handlePasswordContentMessage({ type: "never" }, sender);
    }
    return await handlePasswordContentMessage(message as PasswordContentMessage, sender);
};

chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (typeof message === "object" && message !== null && (message as { channel?: string }).channel === "passwords") {
        void handlePasswordChannel(message as Record<string, unknown>, sender)
            .then(respond)
            .catch((error: unknown) => respond({ ok: false, message: errorMessage(error) }));
        return true;
    }
    // Passwords' content script runs on every site, so a command from a tab is only ever the pairing bridge's offer on
    // the editor's own page; every other command is the popup's or the Passwords page's, this extension's own pages. An offer is taken
    // only from a tab on an app origin, by Chrome's account of the sender rather than anything the message says.
    const offer = OfferSchema.safeParse(message);
    if (offer.success) {
        const from = senderOrigin(sender);
        if (sender.tab === undefined || !isAppOrigin(from)) {
            respond({ ok: false, message: "Only an Intentic page can offer a pairing." });
            return false;
        }
        void parkOffer(offer.data.code, from)
            .then(respond)
            .catch((error) => respond({ ok: false, message: errorMessage(error) }));
        return true;
    }
    // The Passwords page is this extension's own page in a tab (passwords/nudge.ts): Chrome names its address, which no
    // content script on a site can take.
    if (sender.tab !== undefined && sender.url?.startsWith(chrome.runtime.getURL("")) !== true) {
        respond({ ok: false, message: "That is the popup's to ask." });
        return false;
    }
    void handle(message as PopupCommand)
        .then(respond)
        .catch((error: unknown) => respond({ ok: false, message: errorMessage(error) }));
    // Chrome closes the channel when this listener returns unless it is told to wait for `respond`.
    return true;
});

// The worker may have just started for something other than install/startup (a message, alarm, socket); dialling
// here avoids a race with the first tool call.
wake();
