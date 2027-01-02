import type { WebExtGrant, WebExtScopes } from "@intentic/sandbox-contract/webext";
import { POPUP_CHANGED, type PopupState } from "../background/messages.js";
import { originPattern, sandboxOwnOrigin, siteOf } from "../background/policy.js";
import { DEFAULT_SETTINGS } from "../background/settings.js";
import type { Asking, PendingAccess } from "../background/store.js";
import { tickTimes, when } from "./times.js";
import { button, byId, favicon, h, icon, type IconName, sandboxFace, say, send, show } from "./dom.js";
import { renderActivity } from "./activity-section.js";
import { renderDownloads } from "./downloads-section.js";
import { passwordsNudgeCard, renderPasswords } from "./passwords-section.js";
import { renderScripts, scriptRequestCard } from "./scripts-section.js";
import { agentOf, listed, pairSandbox, renderSandboxes, sandboxLabel, wirePasteForm, wireSandboxes } from "./sandboxes-section.js";
import { domainOf } from "./site-order.js";
import { renderTabs, wireTabs } from "./popup-tabs.js";
import { renderWorkspace, saveSettings } from "./workspace-section.js";

// Answers, in order: is the agent waiting on me, is it connected, what can it touch, what has it done, how do I stop
// it. What waits on the person sits above the tabs, whichever is open; the rest is one tab each (Sites, Sandboxes,
// Scripts while there are any, Activity, Settings), so a list that grows long scrolls inside its own tab instead of
// pushing everything after it out of reach (2026-12-15; before, the popup was one long page of eight sections).
// Every permission widening happens here, not in the worker: chrome.permissions.request needs a user gesture,
// which only the popup has, so nothing the sandbox says can add to the grant list on its own. That is also why each
// click handler below calls `chrome.permissions.request` before its first await: an await in front of it spends the
// gesture, and Chrome then refuses without asking.

const modeLabel = (mode: WebExtGrant["mode"]): string => (mode === "act" ? "read and act" : "read only");

// Hands the pick to the worker, then asks Chrome. Chrome closes this popup the moment its own dialog takes focus
// (crbug.com/40721470), so nothing after the request is sure to run: the worker files the mode once Chrome holds the
// site (background/site-grants.ts), never before. Sent, not awaited, since an await in front of the request would
// spend the click. Answers whether Chrome granted it.
const allow = async (origin: string, mode: WebExtGrant["mode"], error?: HTMLElement): Promise<boolean> => {
    void send({ type: "allow", origin, mode });
    const granted = await chrome.permissions.request({ origins: [origin] });
    if (!granted && error !== undefined) {
        say(error, `The browser did not allow ${siteOf(origin)}, so nothing changed.`);
    }
    await refresh();
    return granted;
};

// What a choice on a request cannot do, from the switches on this browser's card, so "Read & act" never promises more
// than policy.ts will let through. Nothing when both choices do what they say.
// `card` names whose card: "your sandbox" while one is paired, the asking sandbox's name once there are several.
const modeHint = (scopes: WebExtScopes, card: string): string | undefined => {
    if (scopes.read !== "on") {
        return `Reading pages is off on this browser's card in ${card}, so neither choice works until it is on.`;
    }
    if (scopes.act !== "on") {
        return `Clicking and typing is off on this browser's card in ${card}, so either choice reads only.`;
    }
    return scopes.confirm === "always" ? `Read & act asks you on the page before every action.` : undefined;
};

// Every paired sandbox's own origin: none is a site to allow, and the tab in front on one is not offered as one.
const sandboxOrigins = (state: PopupState): Set<string> =>
    new Set(
        state.sandboxes.flatMap((sandbox) => {
            const origin = sandboxOwnOrigin(sandbox.url);
            return origin === undefined ? [] : [origin];
        }),
    );

// The state across every paired sandbox, in the header's two words: connected when all are, offline when none is,
// and how many are when it is some.
const linkSummary = (state: PopupState): readonly [className: string, label: string] => {
    const open = state.sandboxes.filter((sandbox) => sandbox.link === "open").length;
    const closed = state.sandboxes.filter((sandbox) => sandbox.link === "closed").length;
    if (open === state.sandboxes.length) {
        return ["mark on", "Connected"];
    }
    if (closed === state.sandboxes.length) {
        return ["mark off", "Offline"];
    }
    if (closed === 0) {
        return ["mark wait", "Connecting…"];
    }
    return ["mark off", `${open} of ${state.sandboxes.length} connected`];
};

// The header's first line is the state itself, which is the one thing a glance at the popup is for. Before any
// sandbox is paired there is no state to report, so it names the product instead.
const renderHeader = (state: PopupState): void => {
    const paired = state.sandboxes.length > 0;
    const [className, label] = !paired ? ["mark", "Intentic"] : state.paused ? ["mark held", "Paused"] : linkSummary(state);
    byId("status").className = className;
    byId("status-text").textContent = label;
    const where = byId("where");
    where.textContent = paired ? listed(state.sandboxes.map((sandbox) => sandbox.name)) : "Your agent, in your browser";
    where.title = state.sandboxes.map((sandbox) => sandbox.url).join("\n");
    const pause = byId<HTMLButtonElement>("pause");
    show(pause, paired);
    pause.className = state.paused ? "btn primary small" : "btn small";
    pause.replaceChildren(icon(state.paused ? "play" : "pause"), state.paused ? "Resume" : "Pause");
    pause.title = state.paused
        ? "Let the agents work in this browser again"
        : state.sandboxes.length > 1
          ? "Stop every sandbox's agent from doing anything in this browser"
          : "Stop the agent from doing anything in this browser";
};

// Who is asking, as the eyebrow of a request says it: with several sandboxes paired, that sandbox's face leads it.
const eyebrow = (state: PopupState, sandbox: string, words: string, at: number): HTMLElement => {
    const paired = state.sandboxes.length > 1 ? state.sandboxes.find((each) => each.url === sandbox) : undefined;
    return h(
        "div",
        { class: "eyebrow" },
        ...(paired === undefined ? [] : [sandboxFace(paired, { tiny: true })]),
        h("span", { class: "words", text: words }),
        when(at, false),
    );
};

const askCard = (state: PopupState, pending: PendingAccess): HTMLElement => {
    const error = h("div", { class: "error" });
    show(error, false);
    const scopes = scopesOf(state, pending.sandbox);
    const card = state.sandboxes.length > 1 ? sandboxLabel(state, pending.sandbox) : "your sandbox";
    const hint = scopes === undefined ? undefined : modeHint(scopes, card);
    return h(
        "div",
        { class: "ask" },
        eyebrow(state, pending.sandbox, `${agentOf(state, pending.sandbox)} is asking for`, pending.at),
        h("div", { class: "title" }, favicon(pending.origin), h("span", { text: siteOf(pending.origin), title: pending.origin })),
        h("p", {
            class: pending.reason === "" ? "reason muted" : "reason",
            text: pending.reason === "" ? "It gave no reason." : `“${pending.reason}”`,
        }),
        h(
            "div",
            { class: "actions" },
            button("Decline", "quiet", () => void send({ type: "decline", sandbox: pending.sandbox }).then(refresh)),
            h("span", { class: "spacer" }),
            button("Read only", "plain", () => void allow(pending.origin, "read", error)),
            button("Read & act", "primary", () => void allow(pending.origin, "act", error)),
        ),
        error,
        ...(hint === undefined ? [] : [h("p", { class: "hint", text: hint })]),
    );
};

// A question the agent is waiting on, asked on a page that may be in its own window behind theirs: answered here, the
// panel on the page is taken down (background/asking.ts); "Show me" brings that page in front instead.
const askingCard = (state: PopupState, asking: Asking): HTMLElement =>
    h(
        "div",
        { class: "ask" },
        eyebrow(state, asking.sandbox, `${agentOf(state, asking.sandbox)} is asking`, asking.at),
        h("div", { class: "title" }, favicon(asking.origin), h("span", { text: siteOf(asking.origin), title: asking.origin })),
        h("p", { class: "reason", text: asking.question }),
        h(
            "div",
            { class: "actions" },
            button("No", "quiet", () => void send({ type: "answer", id: asking.id, allow: false }).then(refresh)),
            h("span", { class: "spacer" }),
            button("Show me", "plain", () => void send({ type: "show", tabId: asking.tabId })),
            button("Allow", "primary", () => void send({ type: "answer", id: asking.id, allow: true }).then(refresh)),
        ),
    );

// What connecting the offered sandbox means, said against what is already here: nothing, a renewal of the same
// sandbox, or one more beside the others.
const offerReason = (state: PopupState, offered: NonNullable<PopupState["offered"]>): string => {
    if (offered.paired) {
        return "It is connected already: connecting again gives it a fresh key, nothing else.";
    }
    const others = state.sandboxes.map((sandbox) => sandbox.name);
    return others.length === 0
        ? "Its agent works in this browser only on the sites you allow here, until you pause or disconnect it."
        : `It joins ${listed(others)} on the same sites, under the switches on its own card, in a window of its own.`;
};

// Where an offer comes from, beside the name, which is the offering page's own word: the sandbox's address, and the page
// that offered it when one did (a pasted code has none), both as Chrome reported them.
const offerSource = (offered: NonNullable<PopupState["offered"]>): string => {
    const sandbox = new URL(offered.url).host;
    return offered.from === undefined ? sandbox : `${sandbox}, offered by ${offered.from.replace(/^https?:\/\//, "")}`;
};

const offerCard = (state: PopupState, offered: NonNullable<PopupState["offered"]>): HTMLElement => {
    // Why pressing Connect did not connect, when the worker finished it after Chrome's dialog had closed the popup.
    const error = h("div", { class: "error" });
    say(error, offered.failed);
    return h(
        "div",
        { class: "ask" },
        h("div", { class: "eyebrow" }, h("span", { class: "words", text: offered.paired ? "Your sandbox wants to connect again" : "A sandbox wants to connect" })),
        h("div", { class: "title" }, sandboxFace({ name: offered.name }, { tiny: true }), h("span", { text: offered.name, title: offered.url })),
        h("p", { class: "reason muted", text: offerSource(offered) }),
        h("p", { class: "reason muted", text: offerReason(state, offered) }),
        h(
            "div",
            { class: "actions" },
            button("Not now", "quiet", () => void send({ type: "dismiss-offer" }).then(refresh)),
            h("span", { class: "spacer" }),
            // The worker redeems what it parked: the popup never holds the code's token.
            button("Connect", "primary", () => void pairSandbox(offered.url, undefined, refresh).then((message) => say(error, message))),
        ),
        error,
    );
};

// A line with its icon in the icon column, its first words the fact and the rest what it means for you.
const notice = (className: string, glyph: IconName, title: string, body: string): HTMLElement =>
    h("div", { class: className }, icon(glyph), h("p", {}, h("strong", { text: title }), ` ${body}`));

// A sandbox's switches by its key; none for one no longer paired, whose request is about to go with it.
const scopesOf = (state: PopupState, sandbox: string): WebExtScopes | undefined => state.sandboxes.find((each) => each.url === sandbox)?.scopes;

// Paused or unreachable, said once for the whole browser as a band above the tabs. One sandbox of several offline is
// said on its own row, and by the red point on the Sandboxes tab.
const stateNotice = (state: PopupState): HTMLElement | undefined => {
    const several = state.sandboxes.length > 1;
    if (state.paused) {
        return notice("band paused", "paused", "Paused.", `Everything ${several ? "the agents ask" : "your agent asks"} for is refused until you resume.`);
    }
    if (state.sandboxes.length > 0 && state.sandboxes.every((sandbox) => sandbox.link === "closed")) {
        return notice(
            "band offline",
            "offline",
            several ? "Can't reach your sandboxes." : "Can't reach your sandbox.",
            "It reconnects by itself once it is running again.",
        );
    }
    return undefined;
};

const renderAlerts = (state: PopupState): void => {
    const node = byId("alerts");
    const items: HTMLElement[] = [];
    const said = stateNotice(state);
    if (said !== undefined) {
        items.push(said);
    }
    if (state.offered !== undefined) {
        items.push(offerCard(state, state.offered));
    }
    for (const asking of state.asking) {
        items.push(askingCard(state, asking));
    }
    for (const pending of state.pending) {
        items.push(askCard(state, pending));
    }
    for (const request of state.scripts.requests) {
        items.push(scriptRequestCard(request, agentOf(state, request.sandbox), refresh));
    }
    // Saving sign-ins waits on no agent, so it comes after everything that does.
    const saving = passwordsNudgeCard(state, refresh);
    if (saving !== undefined) {
        items.push(saving);
    }
    node.replaceChildren(...items);
    show(node, items.length > 0);
};

const renderWelcome = (state: PopupState): void => {
    show(byId("welcome"), state.sandboxes.length === 0 && state.offered === undefined);
};

// ── Sites ────────────────────────────────────────────────────────────────────────────────────────────────────────

// Sites of one domain side by side (api.intentic.dev beside app.intentic.dev), then by name.
const siteCollator = new Intl.Collator();
const sortedGrants = (grants: readonly WebExtGrant[]): WebExtGrant[] =>
    grants
        .map((grant) => {
            const site = siteOf(grant.origin);
            return { grant, site, domain: domainOf(site) };
        })
        .sort((a, b) => siteCollator.compare(a.domain, b.domain) || siteCollator.compare(a.site, b.site))
        .map((entry) => entry.grant);

// What was typed into "Find or add a site", as the site it names: an origin pattern, or why it is none.
const typedSite = (state: PopupState, typed: string): { readonly origin: string } | { readonly refusal: string } => {
    const origin = originPattern(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
    const site = origin === undefined ? "" : siteOf(origin);
    if (typed === "" || origin === undefined || (!site.includes(".") && !site.startsWith("localhost"))) {
        return { refusal: `Type a site like github.com or https://example.com.` };
    }
    if (sandboxOrigins(state).has(origin)) {
        return { refusal: `That is one of your sandboxes itself, which no agent works on.` };
    }
    return { origin };
};

const segment = (grant: WebExtGrant): HTMLElement => {
    const group = h("span", { class: "seg" });
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", `What it may do on ${siteOf(grant.origin)}`);
    for (const [mode, label, title] of [
        ["read", "Read", "It can look at pages here"],
        ["act", "Read & act", "It can also click and type here"],
    ] as const) {
        const option = h("button", { class: mode, text: label, title });
        option.type = "button";
        option.setAttribute("role", "radio");
        option.setAttribute("aria-checked", String(grant.mode === mode));
        option.addEventListener("click", () => {
            if (grant.mode !== mode) {
                void send({ type: "mode", origin: grant.origin, mode }).then(refresh);
            }
        });
        group.append(option);
    }
    return group;
};

// An allowed site: its name, how far it may go there, and the way to take it back.
const grantRow = (grant: WebExtGrant, sub?: string): HTMLElement => {
    const site = siteOf(grant.origin);
    const remove = h("button", { class: "icon-btn", title: `Remove ${site}` }, icon("remove"));
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${site}`);
    remove.addEventListener("click", () => void send({ type: "revoke", origin: grant.origin }).then(refresh));
    const host = h("div", { class: "host" }, h("span", { class: "name", text: site, title: `${grant.origin} — ${modeLabel(grant.mode)}` }));
    if (sub !== undefined) {
        host.append(h("span", { class: "sub here", text: sub }));
    }
    return h("div", { class: "row" }, favicon(grant.origin), host, segment(grant), remove);
};

// A site not allowed yet, offered with both choices: the tab in front, or what was typed into the field. Two equal
// buttons, since this is a suggestion and the popup's one loud surface is the agent's own request.
const offerRow = (origin: string, sub: string): HTMLElement => {
    const error = byId("add-error");
    const take = (mode: WebExtGrant["mode"]) => () =>
        void allow(origin, mode, error).then((granted) => {
            if (granted) {
                clearFind();
            }
        });
    return h(
        "div",
        { class: "row" },
        favicon(origin),
        h("div", { class: "host" }, h("span", { class: "name", text: siteOf(origin), title: origin }), h("span", { class: "sub", text: sub })),
        h("div", { class: "buttons" }, button("Read", "plain", take("read"), "small"), button("Read & act", "plain", take("act"), "small")),
    );
};

// What a switch on a sandbox's card does to the list, said above it rather than inside it. The sites are the same for
// every sandbox, the switches are each sandbox's own, so with several the note names the ones it is true of.
const siteNotes = (state: PopupState): HTMLElement[] => {
    const readOff = state.sandboxes.filter((sandbox) => sandbox.scopes.read !== "on");
    const actOff = state.sandboxes.filter((sandbox) => sandbox.scopes.read === "on" && sandbox.scopes.act !== "on");
    const where = (off: typeof readOff): string =>
        state.sandboxes.length === 1 ? "on this browser's card in your sandbox" : `on this browser's card in ${listed(off.map((sandbox) => sandbox.name))}`;
    const notes: HTMLElement[] = [];
    if (readOff.length > 0) {
        notes.push(notice("note", "info", "Reading pages is off", `${where(readOff)}, so these sites do nothing there for now.`));
    }
    if (actOff.length > 0 && state.grants.some((grant) => grant.mode === "act")) {
        notes.push(notice("note", "info", "Clicking and typing is off", `${where(actOff)}, so every site works as read only there.`));
    }
    return notes;
};

let here: string | undefined;

const renderSites = (state: PopupState): void => {
    const grants = sortedGrants(state.grants);
    byId("site-notes").replaceChildren(...siteNotes(state));
    const typed = byId<HTMLInputElement>("find-site").value.trim();
    const needle = typed.toLowerCase();

    // Above the list: the tab in front, allowed (its row, lifted out) or not (the quickest way to allow a site is to
    // be on it), and what was typed when it is a site not on the list. The tab in front is left out while a request
    // is waiting, since that card is the decision in front of the person and one is enough, and while searching.
    const lifted: HTMLElement[] = [];
    const front = needle === "" ? here : undefined;
    const frontGrant = grants.find((grant) => grant.origin === front);
    if (frontGrant !== undefined) {
        lifted.push(grantRow(frontGrant, "This tab"));
    } else if (front !== undefined && state.pending.length === 0) {
        lifted.push(offerRow(front, "This tab isn't allowed"));
    }
    const named = needle === "" ? undefined : typedSite(state, typed);
    if (named !== undefined && "origin" in named && !grants.some((grant) => grant.origin === named.origin)) {
        lifted.push(offerRow(named.origin, "Not allowed yet"));
    }
    byId("here").replaceChildren(...lifted);

    const shown = grants.filter((grant) => grant !== frontGrant && (needle === "" || siteOf(grant.origin).toLowerCase().includes(needle)));
    const rows: HTMLElement[] = shown.map((grant) => grantRow(grant));
    if (grants.length === 0 && lifted.length === 0) {
        rows.push(h("p", { class: "empty", text: "None yet. Your agent asks when it needs a site, or type one above." }));
    } else if (needle !== "" && shown.length === 0 && lifted.length === 0) {
        rows.push(h("p", { class: "empty", text: "No allowed site matches." }));
    }
    byId("site-list").replaceChildren(...rows);
};

const clearFind = (): void => {
    byId<HTMLInputElement>("find-site").value = "";
    say(byId("add-error"), undefined);
    if (current !== undefined) {
        renderSites(current);
    }
};

const renderSettings = (state: PopupState): void => {
    byId<HTMLInputElement>("open-on-ask").checked = state.settings.openOnAsk;
    renderWorkspace(state, refresh);
    renderDownloads(state);
    renderPasswords(state, refresh);
};

let current: PopupState | undefined;
// Per-section change keys so an incoming activity entry only redraws Activity instead of tearing down Sites favicons,
// Sandboxes logos, open Scripts disclosures and Settings.
const drawn: Record<string, string> = {};
let hasScriptsTab = false;
let busy: Promise<void> | undefined;
let again = false;
let nextCached = false;

const paint = (section: string, key: string, run: () => void): void => {
    if (drawn[section] !== key) {
        drawn[section] = key;
        run();
    }
};

const SILENT_KEY = /^(?:promptedAt|approval|agentWindowBounds|passwordsNeverHosts|choice|connecting|declined|userScript(?:Tries|Declines)|mediaNotes)$|^(?:userScriptData|kit):/;
const PASSWORDS_KEY = /^passwords(?:On|TurnedOff|Nudge)$/;
const logoKey = (logo: string | undefined): string => (logo === undefined ? "" : `${logo.length}:${logo.slice(0, 24)}:${logo.slice(-24)}`);

const draw = async (cachedPasswords: boolean): Promise<void> => {
    const [state, tabs] = await Promise.all([
        send<PopupState>({ type: "state", cachedPasswords }),
        chrome.tabs.query({ active: true, currentWindow: true }),
    ]);
    const { sandboxes, grants, pending, offered, paused, log, settings, passwords, passwordsNudge, asking, scripts } = state;
    const pattern = originPattern(tabs[0]?.url);
    const front = pattern === undefined || sandboxOrigins(state).has(pattern) ? undefined : pattern;
    current = state;
    here = front;
    const heads = sandboxes.map((s) => [s.url, s.name, s.link, s.scopes, s.agentWindowOpen, logoKey(s.logo)]);
    const faces = sandboxes.map((s) => [s.url, s.name, logoKey(s.logo)]);
    const enc = JSON.stringify;
    paint("h", enc([heads, paused]), () => renderHeader(state));
    paint("a", enc([paused, offered, asking, pending, scripts.requests, passwordsNudge, passwords.browser, heads]), () => renderAlerts(state));
    paint("w", enc([sandboxes.length === 0, offered === undefined]), () => renderWelcome(state));
    paint("s", enc([grants, front, pending.length === 0, heads]), () => renderSites(state));
    paint("u", enc([scripts.availability, scripts.toggle, scripts.rows, heads]), () => {
        hasScriptsTab = renderScripts(state, refresh);
    });
    paint("b", enc([heads, paused]), () => renderSandboxes(state, refresh));
    paint("l", enc([log, faces]), () => renderActivity(state));
    paint("g", enc([settings, passwords, sandboxes.length]), () => renderSettings(state));
    paint("t", enc([sandboxes.length, grants.length, paused, scripts.rows.map((r) => [r.stopped, r.errors]), hasScriptsTab, heads]), () =>
        renderTabs(state, hasScriptsTab),
    );
    tickTimes();
};

// One draw at a time; a change that lands mid-draw asks for one more rather than racing it.
const refreshWith = async (cachedPasswords: boolean): Promise<void> => {
    if (!cachedPasswords) {
        nextCached = false;
    }
    if (busy !== undefined) {
        again = true;
        return await busy;
    }
    nextCached = cachedPasswords;
    busy = (async () => {
        do {
            const cached = nextCached;
            again = false;
            nextCached = true;
            await draw(cached);
        } while (again);
    })();
    try {
        await busy;
    } finally {
        busy = undefined;
    }
};

const refresh = async (): Promise<void> => await refreshWith(false);

const wireFind = (): void => {
    const form = byId<HTMLFormElement>("find-form");
    const input = byId<HTMLInputElement>("find-site");
    const error = byId("add-error");
    input.addEventListener("input", () => {
        say(error, undefined);
        if (current !== undefined) {
            renderSites(current);
        }
    });
    input.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && input.value !== "") {
            event.preventDefault();
            clearFind();
        }
    });
    // Enter on a site not on the list allows it to read, the careful choice; Read & act is one press on its row.
    form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (current === undefined || input.value.trim() === "") {
            return;
        }
        const named = typedSite(current, input.value.trim());
        if ("refusal" in named) {
            say(error, named.refusal);
            return;
        }
        if (current.grants.some((grant) => grant.origin === named.origin)) {
            return;
        }
        void allow(named.origin, "read", error).then((granted) => {
            if (granted) {
                clearFind();
            }
        });
    });
};

const wire = (): void => {
    wirePasteForm("pair-form", "pair-code", "pair-error", refresh);
    wireTabs();
    wireFind();

    byId<HTMLButtonElement>("pause").addEventListener("click", () => {
        if (current !== undefined) {
            void send({ type: "pause", value: !current.paused }).then(refresh);
        }
    });

    byId<HTMLInputElement>("open-on-ask").addEventListener("change", (event) => {
        void saveSettings(current?.settings ?? DEFAULT_SETTINGS, { openOnAsk: (event.target as HTMLInputElement).checked }, refresh);
    });

    // Follows the worker while open, never on a timer: what it stores (a request arriving, the agent's next call, a
    // pause from another window), and what it holds in memory and tells (a sandbox's socket opening or dropping).
    chrome.storage.onChanged.addListener((changes) => {
        const keys = Object.keys(changes);
        if (keys.every((key) => SILENT_KEY.test(key))) {
            return;
        }
        void refreshWith(!keys.some((key) => PASSWORDS_KEY.test(key)));
    });
    chrome.runtime.onMessage.addListener((message) => {
        if (message === POPUP_CHANGED) {
            void refreshWith(true);
        }
    });
    // A site Chrome grants or takes back from its own menu, and the tab in front changing, for the "this tab" row.
    chrome.permissions.onAdded.addListener(() => void refresh());
    chrome.permissions.onRemoved.addListener(() => void refresh());
    chrome.tabs.onActivated.addListener(() => void refreshWith(true));
    chrome.tabs.onUpdated.addListener((_id, change, updated) => {
        if (updated.active === true && change.url !== undefined) {
            void refreshWith(true);
        }
    });
    // Back in sight: what nothing tells (Passwords locked or unlocked in the desktop app) is read again, and the times
    // catch up.
    window.addEventListener("focus", () => void refresh());
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
            void refresh();
        }
    });
};

wire();
wireSandboxes(refresh);
void refresh().then(() => byId("root").focus({ preventScroll: true }));
