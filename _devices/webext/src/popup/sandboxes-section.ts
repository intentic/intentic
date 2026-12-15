import { parseWebextPairingCode } from "@intentic/sandbox-contract/webext-links";
import type { PopupState, SandboxState } from "../background/messages.js";
import { button, byId, h, sandboxFace, say, send, show } from "./dom.js";

// The popup's Sandboxes tab: every sandbox this browser is paired with, by its face (its logo, or its name's first
// letter), whether its socket is up, what its card lets its agent do here, its agent's own window, and the way to end
// that one connection without touching the others. Above them, "Connect another", since one extension serves every
// sandbox the person has (2026-10-28; before, pairing a second replaced the first).

// Pairs a sandbox: hands the worker the code (or, with none, the parked offer), then asks Chrome for the sandbox's
// origin while the click that started this is still on the stack. Chrome closes this popup the moment its own dialog
// takes focus (crbug.com/40721470), so nothing after the request is sure to run: the worker finishes the pairing once
// Chrome holds the origin (background/connecting.ts), and the popup, when it is still open, only collects the answer.
// Sent, not awaited, since an await in front of the request would spend the click. Answers the sentence to show, or
// nothing when it worked.
export const pairSandbox = async (url: string, code: string | undefined, refresh: () => Promise<void>): Promise<string | undefined> => {
    const origin = `${new URL(url).origin}/*`;
    void send(code === undefined ? { type: "connect" } : { type: "connect", code });
    if (!(await chrome.permissions.request({ origins: [origin] }))) {
        return `Without access to ${new URL(url).host} this extension cannot reach that sandbox.`;
    }
    const result = await send<{ ok: boolean; message: string }>({ type: "connect-finish", sandbox: url });
    if (!result.ok) {
        return result.message;
    }
    await refresh();
    return undefined;
};

// A pasted code's sandbox address, or the sentence why it is not a code.
const pastedSandbox = (code: string): { readonly url: string } | { readonly error: string } => {
    const pairing = parseWebextPairingCode(code);
    return pairing === undefined ? { error: `That does not look like a connection code. Copy it again from your sandbox.` } : { url: pairing.url };
};

// Wires a paste form (the welcome's, or the one under the list) to pair what is pasted into it.
export const wirePasteForm = (form: string, input: string, error: string, refresh: () => Promise<void>, done?: () => void): void => {
    byId<HTMLFormElement>(form).addEventListener("submit", (event) => {
        event.preventDefault();
        const field = byId<HTMLInputElement>(input);
        const note = byId(error);
        const code = field.value.trim();
        const pasted = pastedSandbox(code);
        if ("error" in pasted) {
            say(note, pasted.error);
            return;
        }
        say(note, undefined);
        void pairSandbox(pasted.url, code, refresh).then((message) => {
            say(note, message);
            if (message === undefined) {
                field.value = "";
                done?.();
            }
        });
    });
};

// Who is asking, as the popup says it: "Your agent" while one sandbox is paired, and which sandbox's once there are
// several, since each agent's request is that sandbox's alone.
export const agentOf = (state: PopupState, sandbox: string): string => {
    if (state.sandboxes.length <= 1) {
        return "Your agent";
    }
    const name = state.sandboxes.find((each) => each.url === sandbox)?.name;
    return name === undefined ? "An agent" : `Your agent in ${name}`;
};

// A sandbox's name for a sentence, by its key: the name it was paired with, or its host once it is no longer paired.
export const sandboxLabel = (state: PopupState, sandbox: string): string => {
    const found = state.sandboxes.find((each) => each.url === sandbox);
    if (found !== undefined) {
        return found.name;
    }
    try {
        return new URL(sandbox).host;
    } catch {
        return sandbox;
    }
};

// "intentic", "intentic and marketing", "intentic, marketing and video".
export const listed = (names: readonly string[]): string =>
    names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;

const LINK_WORDS = {
    open: ["on", "Connected"],
    connecting: ["wait", "Connecting…"],
    closed: ["off", "Offline, reconnects by itself"],
} as const satisfies Record<SandboxState["link"], readonly [dot: string, words: string]>;

// What its card holds back, in a word or two: its agent can do less here than the sites' own Read & act says.
const limits = (sandbox: SandboxState): string | undefined =>
    sandbox.scopes.read !== "on"
        ? "Reading off"
        : sandbox.scopes.act !== "on"
          ? "Read only"
          : sandbox.scopes.confirm === "always"
            ? "Asks before each action"
            : undefined;

// Two clicks, since disconnecting means pairing again from that sandbox: the first arms, the second does it.
const disconnect = (sandbox: SandboxState, refresh: () => Promise<void>): HTMLButtonElement => {
    const node = button("Disconnect", "quiet", () => undefined, "small");
    node.title = `Disconnect ${sandbox.name}. Its agent can no longer work here until you connect it again.`;
    let disarm: ReturnType<typeof setTimeout> | undefined;
    node.addEventListener("click", () => {
        if (!node.classList.contains("armed")) {
            node.classList.add("armed");
            node.textContent = "Really disconnect?";
            disarm = setTimeout(() => {
                node.classList.remove("armed");
                node.textContent = "Disconnect";
            }, 3500);
            return;
        }
        clearTimeout(disarm);
        void send({ type: "unpair", sandbox: sandbox.url }).then(refresh);
    });
    return node;
};

const sandboxRow = (sandbox: SandboxState, paused: boolean, refresh: () => Promise<void>): HTMLElement => {
    const [dot, words] = paused ? (["held", "Paused"] as const) : LINK_WORDS[sandbox.link];
    const held = limits(sandbox);
    const sub = h("span", { class: "sub", text: held === undefined ? words : `${words} · ${held}` });
    if (sandbox.agentWindowOpen) {
        const showWindow = h("button", { class: "link", text: "Show its window", title: `Bring ${sandbox.name}'s agent window in front of you` });
        showWindow.type = "button";
        showWindow.addEventListener("click", () => void send({ type: "show", sandbox: sandbox.url }));
        sub.append(" · ", showWindow);
    }
    return h(
        "div",
        { class: "row" },
        sandboxFace(sandbox, { state: dot }),
        h("div", { class: "host" }, h("span", { class: "name", text: sandbox.name, title: sandbox.url }), sub),
        disconnect(sandbox, refresh),
    );
};

export const renderSandboxes = (state: PopupState, refresh: () => Promise<void>): void => {
    const rows = state.sandboxes.map((sandbox) => sandboxRow(sandbox, state.paused, refresh));
    byId("sandbox-list").replaceChildren(...(rows.length > 0 ? rows : [h("p", { class: "empty", text: "None connected. Connect one from its Capabilities." })]));
};

// Once, when the popup opens: the render above runs on every redraw.
export const wireSandboxes = (refresh: () => Promise<void>): void => {
    const more = byId("connect-more");
    const open = byId<HTMLButtonElement>("connect-open");
    open.addEventListener("click", () => {
        const opening = more.hidden !== false;
        show(more, opening);
        open.setAttribute("aria-expanded", String(opening));
        if (opening) {
            byId<HTMLInputElement>("connect-code").focus();
        }
    });
    wirePasteForm("connect-form", "connect-code", "connect-error", refresh, () => {
        show(more, false);
        open.setAttribute("aria-expanded", "false");
    });
};
