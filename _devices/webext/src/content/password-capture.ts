import { type Asks, fillByItself } from "./password-by-itself.js";
import {
    detectPasswordForm,
    detectUsernameStep,
    fillInputValue,
    isContinueLike,
    isIncognitoContext,
    isPasswordInput,
    isUsernameField,
    type PasswordFieldSet,
    siteNameForCapture,
} from "./password-heuristics.js";
import { OVERLAY_MATERIALS } from "../page/overlay.js";

type BgCaptureResult =
    | { ok: true; type: "capture"; outcome: "saved" | "updated"; name?: string; title?: string; at: number }
    | { ok: false; code: string; refusal: string };

type BgCandidates = { ok: true; type: "candidates"; items: { name: string; title: string; username?: string }[]; unasked?: boolean } | { ok: false };

type BgFill =
    | { ok: true; type: "fill"; username?: string; password: string }
    | { ok: false; code: string; refusal: string };

const send = async <T>(message: Record<string, unknown>): Promise<T> => (await chrome.runtime.sendMessage(message)) as T;

// Loaded lazily on the first sign-in interaction rather than on every page load, so ordinary browsing does not wake
// the service worker on every visit. The worker also enforces neverSaveHosts on capture/username as a backstop.
const neverHosts = new Set<string>();
let neverLoaded: Promise<void> | undefined;
const ensureNeverHosts = (): Promise<void> => {
    neverLoaded ??= send<string[]>({ channel: "passwords", type: "never-list" })
        .then((list) => {
            for (const h of list ?? []) {
                neverHosts.add(h);
            }
        })
        .catch(() => undefined);
    return neverLoaded;
};

chrome.runtime.onMessage.addListener((message) => {
    if (typeof message === "object" && message !== null && (message as { channel?: string }).channel === "passwords") {
        const host = (message as { host?: string }).host;
        if (host !== undefined) {
            neverHosts.add(host);
        }
    }
});

let lastCapture: { host: string; username: string; at: number } | undefined;
let hadPasswordFilled = false;

// A sign-in in two steps (Google, Microsoft): the user name the first step took, for the password step that has no
// field for it. Kept in this page's memory for the step that stays in one document, and told to the worker
// (background/passwords/sign-in-steps.ts) for the one that loads another; neither keeps it beyond a few minutes, nor in storage.
const STEP_MS = 5 * 60_000;
let stepName: { host: string; username: string; at: number } | undefined;

const noteUsernameStep = (known?: HTMLInputElement): void => {
    if (isIncognitoContext()) {
        return;
    }
    const host = location.hostname;
    const username = (known ?? detectUsernameStep(document))?.value.trim();
    if (neverHosts.has(host) || username === undefined || username === "" || username.length > 256) {
        return;
    }
    stepName = { host, username, at: Date.now() };
    void send({ channel: "passwords", type: "username", username });
};

const stepUsername = (host: string): string | undefined =>
    stepName !== undefined && stepName.host === host && Date.now() - stepName.at <= STEP_MS ? stepName.username : undefined;

const captureFailedFlag = (form: PasswordFieldSet): boolean => {
    if (lastCapture === undefined || lastCapture.host !== location.hostname) {
        return false;
    }
    if (Date.now() - lastCapture.at > 20_000) {
        return false;
    }
    if (form.kind !== "login") {
        return false;
    }
    const user = form.username?.value.trim() ?? "";
    return user === lastCapture.username;
};

const captureFromPage = async (detected?: PasswordFieldSet, fromUnload = false): Promise<void> => {
    if (isIncognitoContext()) {
        return;
    }
    const host = location.hostname;
    if (!fromUnload) {
        await ensureNeverHosts();
    }
    if (neverHosts.has(host)) {
        return;
    }
    const form = detected ?? detectPasswordForm(document);
    if (form === undefined) {
        return;
    }
    const password = form.capturePassword.value;
    if (password.trim() === "") {
        return;
    }
    // Said now, so the page's leaving has nothing more to say of it.
    hadPasswordFilled = false;
    const own = form.username?.value.trim();
    // None on the page: the first step's, if this page took one; else the worker fills it in from the one it kept.
    const username = own === undefined || own === "" ? stepUsername(host) : own;
    const title = siteNameForCapture();
    const failed = captureFailedFlag(form);
    const response = await send<BgCaptureResult>({
        channel: "passwords",
        type: "capture",
        username: username === "" ? undefined : username,
        password,
        title,
        failed: failed ? true : undefined,
    });
    if (response.ok && (response.outcome === "saved" || response.outcome === "updated")) {
        lastCapture = { host, username: username ?? "", at: Date.now() };
        showToast(host, username, response);
    }
};

const showToast = (host: string, username: string | undefined, saved: BgCaptureResult & { ok: true }): void => {
    const root = document.createElement("div");
    root.setAttribute("role", "status");
    const shadow = root.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `${OVERLAY_MATERIALS}
:host { position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; }
.panel { max-width: 320px; padding: 12px 14px; overflow-wrap: anywhere; }
.row { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: center; margin-top: 4px; }
.btn { all: initial; color: var(--link); cursor: pointer; font: var(--w-medium) 12.5px/1.45 "Public Sans", system-ui, "Segoe UI", -apple-system, Roboto, sans-serif; }
.btn:hover { text-decoration: underline; text-underline-offset: 2px; }
.btn:focus-visible { border-radius: 3px; outline: 2px solid var(--focus); outline-offset: 2px; }
`;
    const panel = document.createElement("div");
    panel.className = "panel";
    const userBit = username !== undefined && username !== "" ? ` · ${username}` : "";
    panel.append(document.createTextNode(`Saved ${host}${userBit} `));
    const undo = document.createElement("button");
    undo.className = "btn";
    undo.type = "button";
    undo.textContent = "Undo";
    undo.addEventListener("click", () => {
        if (saved.name !== undefined) {
            void send({ channel: "passwords", type: "undo", name: saved.name, at: saved.at });
        }
        root.remove();
    });
    const never = document.createElement("button");
    never.className = "btn";
    never.type = "button";
    never.textContent = "Never for this site";
    never.addEventListener("click", () => {
        neverHosts.add(host);
        void send({ channel: "passwords", type: "never" });
        root.remove();
    });
    const row = document.createElement("div");
    row.className = "row";
    row.append(undo, never);
    panel.append(row);
    shadow.append(style, panel);
    document.documentElement.append(root);
    setTimeout(() => root.remove(), 8000);
};

const SUBMIT_WORDS = /\b(sign in|log in|continue|submit|register|create account)\b/i;

const isSubmitLike = (el: Element): boolean => {
    if (!(el instanceof HTMLElement)) {
        return false;
    }
    return el.matches('button[type="submit"], input[type="submit"]') || (el.getAttribute("role") === "button" && SUBMIT_WORDS.test(el.textContent ?? ""));
};

const nearPassword = (el: Element, form: PasswordFieldSet): boolean => {
    const container = form.password.closest("form") ?? form.password.parentElement;
    return container !== null && (container === el || container.contains(el));
};

document.addEventListener(
    "submit",
    (event) => {
        const target = event.target;
        if (!(target instanceof HTMLFormElement)) {
            return;
        }
        if (target.querySelector('input[type="password"], input[autocomplete*="password"]') === null) {
            noteUsernameStep();
            return;
        }
        void captureFromPage();
    },
    true,
);

document.addEventListener(
    "click",
    (event) => {
        const el = event.target;
        if (!(el instanceof Element)) {
            return;
        }
        const control = el.closest("button, input[type=submit], input[type=button], [role=button]");
        if (control === null) {
            return;
        }
        // Next on a sign-in's first step, which has no password field yet.
        if (isContinueLike(control)) {
            const form = detectPasswordForm(document);
            if (form === undefined) {
                noteUsernameStep();
                return;
            }
            if (control.matches("button, input[type=submit]") && isSubmitLike(control) && nearPassword(control, form)) {
                void captureFromPage(form);
            }
            return;
        }
        if (control.matches("button, input[type=submit]") && isSubmitLike(control)) {
            const form = detectPasswordForm(document);
            if (form !== undefined && nearPassword(control, form)) {
                void captureFromPage(form);
            }
        }
    },
    true,
);

// Enter in the user name field of a first step that has no form to submit.
document.addEventListener(
    "keydown",
    (event) => {
        if (
            event.key === "Enter" &&
            event.target instanceof HTMLInputElement &&
            event.target.value.trim() !== "" &&
            isUsernameField(event.target) &&
            detectUsernameStep(document) === event.target
        ) {
            noteUsernameStep(event.target);
        }
    },
    true,
);

document.addEventListener(
    "input",
    (event) => {
        const t = event.target;
        if (t instanceof HTMLInputElement && t.type === "password" && t.value.length > 0) {
            hadPasswordFilled = true;
            void ensureNeverHosts();
        }
    },
    true,
);

// The first of the two to come: what is said as late as `pagehide` may be said to nobody, its page already replaced.
const leaving = (): void => {
    if (hadPasswordFilled) {
        hadPasswordFilled = false;
        void captureFromPage(undefined, true);
    }
};
window.addEventListener("beforeunload", leaving);
window.addEventListener("pagehide", leaving);

// Whether a fill asks the person, as Passwords last said: then they are told where to say yes.
let unasked = false;
const keptHere = async (): Promise<BgCandidates> => {
    const answer = await send<BgCandidates>({ channel: "passwords", type: "candidates" });
    unasked = answer.ok && answer.unasked === true;
    return answer;
};

// Only a browser that may ever do it asks on every sign-in it opens: elsewhere that would start Passwords' messenger for
// pages nobody signs in to (intentic-browser-link.ts).
if ((chrome as { fillsByItself?: boolean }).fillsByItself === true) {
    const asks: Asks = {
        candidates: keptHere,
        fill: async (name) => await askFill(name),
        stepUsername: () => stepUsername(location.hostname),
    };
    fillByItself(document, asks);
}

let fillRoot: HTMLElement | undefined;

// The field typed in since it was focused: whoever types has no use for the offer, which lies over the form's button.
let typedIn: EventTarget | undefined;

const closeFillUi = (): void => {
    fillRoot?.remove();
    fillRoot = undefined;
};

const openFillUi = (anchor: HTMLInputElement, items: { name: string; title: string; username?: string }[]): void => {
    closeFillUi();
    if (items.length === 0) {
        return;
    }
    fillRoot = document.createElement("div");
    const shadow = fillRoot.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `${OVERLAY_MATERIALS}
:host { position: absolute; z-index: 2147483645; }
.panel { min-width: 200px; margin-top: 4px; padding: 4px; }
.item {
  all: initial; box-sizing: border-box; display: block; width: 100%; padding: 7px 10px; border-radius: 8px; color: var(--ink); cursor: pointer;
  font: var(--w-normal) 12.5px/1.45 "Public Sans", system-ui, "Segoe UI", -apple-system, Roboto, sans-serif;
}
.item:hover { background: var(--hover); }
.item:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
`;
    const rect = anchor.getBoundingClientRect();
    fillRoot.style.left = `${rect.left + window.scrollX}px`;
    fillRoot.style.top = `${rect.bottom + window.scrollY}px`;
    const menu = document.createElement("div");
    menu.className = "panel";
    for (const item of items) {
        const user = item.username ?? item.title;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "item";
        btn.textContent = `Fill with Intentic · ${user}`;
        btn.addEventListener("click", () => {
            void pickFill(item.name, anchor);
        });
        menu.append(btn);
    }
    shadow.append(style, menu);
    document.documentElement.append(fillRoot);
};

const pickFill = async (name: string, anchor: HTMLInputElement): Promise<void> => {
    closeFillUi();
    const response = await (unasked ? askFill(name) : askFillSaying(name));
    if (!response.ok) {
        return;
    }
    const form = detectPasswordForm(document);
    if (form?.username !== undefined && response.username !== undefined) {
        fillInputValue(form.username, response.username);
    }
    // The password field they asked at: a change-of-password form's capturePassword is the new one, never the kept one's.
    const passField = anchor.type === "password" && anchor.isConnected ? anchor : form?.capturePassword;
    if (passField !== undefined) {
        fillInputValue(passField, response.password);
    }
};

const askFill = async (name: string): Promise<BgFill> => await send<BgFill>({ channel: "passwords", type: "fill", name });

const askFillSaying = async (name: string): Promise<BgFill> => {
    const wait = document.createElement("div");
    wait.setAttribute("role", "status");
    wait.style.cssText = "all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;";
    const shadow = wait.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `${OVERLAY_MATERIALS}.panel { padding: 12px 14px; }`;
    const panel = document.createElement("div");
    panel.className = "panel";
    panel.textContent = "Confirm on your computer…";
    shadow.append(style, panel);
    document.documentElement.append(wait);
    return await askFill(name).finally(() => wait.remove());
};

document.addEventListener(
    "focusin",
    (event) => {
        const t = event.target;
        if (!(t instanceof HTMLInputElement)) {
            return;
        }
        // A sign-in's own fields: a search box on a site with a password kept is none.
        if (!isPasswordInput(t) && !isUsernameField(t)) {
            return;
        }
        void ensureNeverHosts();
        typedIn = undefined;
        void (async () => {
            const response = await keptHere();
            // Left, or typed in, while the keyring was asked: the person is past the offer.
            if (!response.ok || response.items.length === 0 || document.activeElement !== t || typedIn === t) {
                return;
            }
            // Filled in by itself already, and there is no other one to choose.
            if (response.unasked === true && response.items.length === 1 && t.value !== "") {
                return;
            }
            openFillUi(t, response.items);
        })();
    },
    true,
);

document.addEventListener(
    "input",
    (event) => {
        typedIn = event.target ?? undefined;
        closeFillUi();
    },
    true,
);

document.addEventListener(
    "keydown",
    (event) => {
        if (event.key === "Escape") {
            closeFillUi();
        }
    },
    true,
);

document.addEventListener("click", (e) => {
    if (fillRoot !== undefined && e.target instanceof Node && !fillRoot.contains(e.target)) {
        closeFillUi();
    }
});
