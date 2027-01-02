import { errorMessage } from "@intentic/base/errors";
import { WEBEXT_USER_SCRIPTS_FEATURE, type WebExtFacts } from "@intentic/sandbox-contract/webext";
import { loopbackFeatures } from "../loopback-catch.js";
import { declinedMessage, originPattern, RefusedError, siteOf } from "../policy.js";
import { kept } from "../scripts/kept.js";
import { availability, unavailableMessage } from "../scripts/runtime.js";
import { DECLINE_HOLD_MS, passwordsNudgeShowing, type SandboxKey, store } from "../store.js";
import { downloadsLine } from "./media-downloads.js";
import { grantsFrom } from "./tab-access.js";

// Who this browser is, what it may touch, and how the agent asks for more. `chrome.permissions.request` only
// resolves from a user gesture, so the agent cannot grant itself a site; it can only leave a request, which opens the
// popup and lights the badge. One pending request at a time, since a queue of prompts is one nobody reads.

// The badge says exactly two things: something's waiting for the person, or the agent is stopped. Red on white text
// for waiting, because the icon itself is ember and an ember badge disappears into it. Waiting covers a question the
// agent is asking on a page, which may be in its own window behind theirs (asking.ts).
export const refreshBadge = async (): Promise<void> => {
    const [local, questions, scripts] = await Promise.all([store.badgeLocal(), store.asking(), kept.requests()]);
    const { pending: requests, inbox: offered, paused, nudge } = local;
    // The newest of each is the one named, in this order; the popup lists them all.
    const asking = questions.at(-1);
    const pending = requests.at(-1);
    const script = scripts.at(-1);
    const waiting: readonly (string | undefined)[] = [
        asking === undefined ? undefined : `your agent is asking you something on ${siteOf(asking.origin)}`,
        pending === undefined ? undefined : `your agent is asking for ${siteOf(pending.origin)}`,
        script === undefined ? undefined : `your agent wants to ${script.kind === "install" ? "install" : "update"} the script “${script.name}”`,
        offered === undefined ? undefined : `a sandbox is offering to connect`,
        // Last: saving sign-ins waits on no agent (background/passwords/nudge.ts).
        passwordsNudgeShowing(nudge) === undefined ? undefined : `saving the passwords you type here needs one click`,
    ];
    const first = waiting.find((each) => each !== undefined);
    await Promise.all([
        chrome.action.setBadgeText({ text: paused ? `❚❚` : first === undefined ? `` : `!` }),
        chrome.action.setBadgeBackgroundColor({ color: paused ? `#6f6353` : `#d93a2b` }),
        chrome.action.setBadgeTextColor?.({ color: `#ffffff` }),
        chrome.action.setTitle({ title: paused ? `Intentic — paused` : first === undefined ? `Intentic` : `Intentic — ${first}` }),
    ]);
};

// The shortest gap between two popups the extension opens by itself, so an agent cycling through sites can't turn a
// request into a stream of them.
const PROMPT_GAP_MS = 20_000;

// Opens the popup on the person's screen, since a request the agent is blocked on is otherwise a badge nobody looks at.
// Chrome 127 and later; before that, or with no browser window in front, the badge carries it alone. `force` is for
// a pairing the person just started with their own click in the sandbox, which the setting and the gap don't hold.
export const openPanel = async (force = false): Promise<void> => {
    const [settings, last] = await Promise.all([store.settings(), store.promptedAt()]);
    if (!force && (!settings.openOnAsk || Date.now() - last < PROMPT_GAP_MS)) {
        return;
    }
    if (chrome.action.openPopup === undefined) {
        return;
    }
    await store.setPromptedAt(Date.now());
    try {
        await chrome.action.openPopup();
    } catch (error) {
        console.warn(`intentic: could not open the popup, so the badge carries the request alone:`, errorMessage(error));
    }
};

// A browser's own account of itself, the answer to `describe` on the socket and the substance of its card.
export const browserFacts = async (): Promise<WebExtFacts> => {
    const [tabs, permissions, stored, browser, loopback, scripts] = await Promise.all([
        chrome.tabs.query({}),
        chrome.permissions.getAll(),
        store.tabsContext(),
        browserName(),
        loopbackFeatures(),
        availability(),
    ]);
    const grants = grantsFrom(permissions.origins, stored.modes, stored.sandboxes);
    return { browser, tabs: tabs.length, grants, paused: stored.paused, features: [...loopback, ...(scripts === "ready" ? [WEBEXT_USER_SCRIPTS_FEATURE] : [])] };
};

// Brave ships Chrome's user agent on purpose, so asking it is the only way to tell; any browser without the hook reads
// as what its user agent says rather than failing. Cached per `navigator.brave` object so repeated reads don't repeat the IPC.
const braveCache = new WeakMap<object, Promise<boolean>>();
const isBrave = async (): Promise<boolean> => {
    const brave = navigator.brave;
    if (brave === undefined) {
        return false;
    }
    let pending = braveCache.get(brave);
    if (pending === undefined) {
        pending = brave
            .isBrave()
            .then((yes) => yes === true)
            .catch(() => false);
        braveCache.set(brave, pending);
    }
    return await pending;
};

// What a user agent claims to be, and the token its version follows. Chrome's token is in every Chromium UA, so it
// reads last; Brave is absent because it claims Chrome's, and `isBrave` is the only thing that knows otherwise.
const CLAIMS: readonly (readonly [token: string, name: string])[] = [
    ["Edg/", "Edge"],
    ["OPR/", "Opera"],
    ["Firefox/", "Firefox"],
    ["Chrome/", "Chrome"],
];

// ChromeOS before Linux: its user agent says both, and the more specific one is the machine a person is sitting at.
const PLATFORMS: readonly (readonly [pattern: RegExp, name: string])[] = [
    [/Windows/, "Windows"],
    [/Mac OS X/, "macOS"],
    [/CrOS/, "ChromeOS"],
    [/Linux/, "Linux"],
];

// "Brave 141 on Windows", parsed from the user-agent string since `navigator.userAgentData` isn't available in
// a service worker on every supported build; only has to be recognisable, not exact.
const browserName = async (): Promise<string> => {
    const ua = navigator.userAgent;
    const [token, claimed] = CLAIMS.find(([candidate]) => ua.includes(candidate)) ?? ["Chrome/", "Chrome"];
    const name = claimed === "Chrome" && (await isBrave()) ? "Brave" : claimed;
    const version = new RegExp(`${token}(\\d+)`).exec(ua)?.[1] ?? "?";
    const os = PLATFORMS.find(([pattern]) => pattern.test(ua))?.[1] ?? "an unknown OS";
    return `${name} ${version} on ${os}`;
};

export const describeAccess = async (from: SandboxKey): Promise<string> => {
    const [tabs, permissions, stored, browser, scriptsState, downloads] = await Promise.all([
        chrome.tabs.query({}),
        chrome.permissions.getAll(),
        store.tabsContext(from),
        browserName(),
        availability(),
        downloadsLine(),
    ]);
    const grants = grantsFrom(permissions.origins, stored.modes, stored.sandboxes);
    const own = stored.settings.workIn === "own-window";
    const scripts =
        stored.scopes?.scripts !== "on"
            ? ``
            : scriptsState === "ready"
              ? `Scripts: on. You can write user scripts that the person installs here (script_try, script_install; \`scripts\` lists them).`
              : `Scripts: ${unavailableMessage(scriptsState)}`;
    const lines = grants.map((grant) => `  ${siteOf(grant.origin)} — ${grant.mode === "act" ? "read and act" : "read only"}`);
    return [
        `${browser}, ${tabs.length} tab${tabs.length === 1 ? "" : "s"} open.`,
        stored.paused ? `PAUSED: its owner has stopped the agent in the extension. Every tool refuses until they resume it.` : ``,
        own
            ? `You work in a window of your own, behind theirs, so they keep using their browser undisturbed: \`open\` loads pages there, and tools given no \`tab\` act on your tab in it. A page they already have open is in \`tabs\`; pass its id as \`tab\` to work on it where it is. When you need their yes, they are asked from the extension's icon.`
            : `They chose to have you work in the tab in front of them, where they watch: \`open\` points that tab somewhere else, and tools given no \`tab\` act on it.`,
        ``,
        grants.length === 0 ? `You are not allowed on any site yet. Use ask_access to ask for one.` : `Sites you may work on:`,
        ...lines,
        scripts,
        downloads,
    ]
        .filter((line) => line !== ``)
        .join("\n");
};

// Leaves a request the person will see; says nothing about whether they'll grant it, since the answer is just a
// changed grant list on the next call. A site they declined a moment ago is refused outright, so "no" is not
// answered with the same question again.
export const askAccess = async (from: SandboxKey, origin: string, reason: string): Promise<string> => {
    const pattern = originPattern(origin.includes("://") ? origin : `https://${origin}`);
    if (pattern === undefined) {
        throw new RefusedError(`"${origin}" is not a website this browser can be allowed on.`);
    }
    // Allowed means on the agent's list (tab-access.ts `targetTab`): Chrome holding the site is not enough, since
    // Passwords' all-sites grant holds every site, and answering "allowed" there sent the agent back to a refusal.
    if (pattern in (await store.modes()) && (await chrome.permissions.contains({ origins: [pattern] }))) {
        return `You are already allowed on ${siteOf(pattern)}.`;
    }
    const declinedAt = (await store.declined())[pattern];
    if (declinedAt !== undefined && Date.now() - declinedAt < DECLINE_HOLD_MS) {
        throw new RefusedError(declinedMessage(siteOf(pattern)));
    }
    const previous = await store.pendingFor(from);
    await store.setPending(from, { origin: pattern, reason: reason.slice(0, 200), at: Date.now() });
    await refreshBadge();
    // Once per new request: asking again for the same site is a reminder the badge already gives.
    if (previous?.origin !== pattern) {
        await openPanel();
    }
    return [
        `Asked for ${siteOf(pattern)}. Their extension is now showing the request, with your reason.`,
        `Only they can grant it — the browser refuses a permission that was not asked for by a person's own click.`,
        `Tell them what you are waiting for, and stop: your next call there will either work or say no.`,
    ].join(" ");
};
