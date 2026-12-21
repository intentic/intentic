import { errorMessage } from "@intentic/base/errors";
import { savingPermissions, type PopupState } from "../background/messages.js";
import type { EnableResult, PasswordsUiStatus } from "../background/passwords/passwords.js";
import type { PasswordsNudge } from "../background/store.js";
import { button, byId, h, say, send } from "./dom.js";

// Saving sign-ins in this browser, in the popup: the Passwords row in its Settings tab, and while the badge asks, a card
// above the tabs. One click turns it on: it asks the browser for every site and the desktop app's native host (and
// `privacy`, while the box for the browser's own "Save password?" is ticked), all at once while the click still counts
// as the person's, then the worker reaches Passwords on this computer. Chrome's dialog closes the popup before that
// can be said (crbug.com/40721470), so the popup tells the worker first (`passwords-intent`) and the grant arriving
// finishes it (background/passwords/passwords.ts). The Passwords page (passwords-page.ts) is a tab, which the dialog leaves open.
// None of what is granted here is a site the agent may work on.

/** Asks for what saving needs and turns it on; called first thing in the click's handler, since an await before the request would spend the click. */
export const turnOnSaving = async (quietBrowser: boolean, from: "popup" | "page"): Promise<EnableResult> => {
    if (from === "popup") {
        void send({ type: "passwords-intent", quietBrowser });
    }
    const granted = await chrome.permissions.request(savingPermissions(quietBrowser));
    if (!granted) {
        return { ok: false, message: "The browser did not allow it, so nothing changed." };
    }
    return await send<EnableResult>({ type: "passwords-enable", quietBrowser });
};

export interface QuietBox {
    readonly node: HTMLLabelElement;
    readonly checked: () => boolean;
}

/** The box, ticked unless the person unticks it: the browser's own "Save password?" goes quiet while Intentic saves. */
export const quietBox = (browser: string): QuietBox => {
    const input = h("input");
    input.type = "checkbox";
    input.checked = true;
    const node = h("label", { class: "check" }, input, h("span", { text: `Also stop ${browser}'s own “Save password?”, so you are never asked twice` }));
    return { node, checked: () => input.checked };
};

/** Why saving is asked for, in the person's words. */
export const nudgeWords = (reason: PasswordsNudge["reason"] | undefined, browser: string): string =>
    reason === "wanted"
        ? `Passwords on this computer is set to remember sign-ins from browsers, but ${browser} is not sending it any yet.`
        : `Every sign-in you type in ${browser} can go into Passwords on this computer, without a question each time. You can turn it off here whenever you like.`;

/** What a Turn on came to, for the line under it; nothing when it simply worked. */
export const enableOutcome = (result: EnableResult): string | undefined => (result.ok ? result.notice : result.message);

const turnOnButton = (label: string, weight: "primary" | "plain", quiet: () => boolean, error: HTMLElement, refresh: () => Promise<void>) =>
    button(
        label,
        weight,
        () => {
            void turnOnSaving(quiet(), "popup")
                .then(async (result) => {
                    say(error, enableOutcome(result));
                    await refresh();
                })
                .catch((cause: Error) => {
                    // A rejected request (Chrome refusing what it was asked for) has to show, not vanish into `void`.
                    say(error, errorMessage(cause));
                });
        },
        "small",
    );

// The browser's own "Save password?" while Intentic saves: held off, with a way back, or still asking, with a way to
// stop it. Stopping it needs `privacy`, asked for in the click (at once, without a dialog, once held); a dialog closes
// the popup, and the worker finishes it from the intent sent first.
const browserSavingLine = (pw: PasswordsUiStatus, error: HTMLElement, refresh: () => Promise<void>): HTMLElement | undefined => {
    const stop = (): void => {
        void send({ type: "passwords-intent", quietBrowser: true });
        void chrome.permissions
            .request({ permissions: ["privacy"] })
            .then(async (granted) => {
                const result = granted ? await send<{ ok: boolean; message?: string }>({ type: "passwords-browser-saving", quiet: true }) : { ok: false, message: "The browser did not allow it, so nothing changed." };
                say(error, result.ok ? undefined : result.message);
                await refresh();
            })
            .catch((cause: Error) => say(error, errorMessage(cause)));
    };
    const askAgain = (): void => {
        void send({ type: "passwords-browser-saving", quiet: false }).then(refresh);
    };
    switch (pw.browserSaving) {
        case "quieted":
            return h("span", { class: "sub" }, `${pw.browser}'s own “Save password?” is off while this saves. `, button("Ask again", "quiet", askAgain, "small"));
        case "asks":
        case "unknown":
            return h("span", { class: "sub" }, `${pw.browser} may also ask “Save password?”. `, button("Stop asking", "quiet", stop, "small"));
        case "off":
        case "managed":
            return undefined;
    }
};

const detailOf = (pw: PasswordsUiStatus): string => {
    switch (pw.kind) {
        case "off":
            return pw.turnedOff ? "Turned off in this browser: nothing you type here is saved" : "Save every sign-in you type here into Passwords, and fill them back";
        case "missing-host":
            return pw.message;
        case "remember-off":
            return "On here, but Passwords on this computer is not remembering from browsers: turn on Browsers there";
        case "locked":
            return "Locked on this computer. Unlock Passwords, then try again.";
        case "on":
            return "Saving every sign-in you type here into Passwords on this computer";
    }
};

export const renderPasswords = (state: PopupState, refresh: () => Promise<void>): void => {
    const detail = byId("passwords-detail");
    const extra = byId("passwords-extra");
    const actions = byId("passwords-actions");
    const error = byId("passwords-error");
    const pw = state.passwords;
    actions.replaceChildren();
    extra.replaceChildren();
    detail.textContent = detailOf(pw);
    if (!pw.enabled || pw.kind === "off") {
        const box = quietBox(pw.browser);
        extra.append(box.node);
        actions.append(turnOnButton("Turn on", "plain", box.checked, error, refresh));
        return;
    }
    const line = browserSavingLine(pw, error, refresh);
    if (line !== undefined) {
        extra.append(line);
    }
    actions.append(
        button(
            "Turn off",
            "plain",
            () => {
                void send({ type: "passwords-disable" }).then(async () => {
                    say(error, undefined);
                    await refresh();
                });
            },
            "small",
        ),
    );
};

/** The card above the tabs while the badge asks to turn saving on (background/passwords/nudge.ts). */
export const passwordsNudgeCard = (state: PopupState, refresh: () => Promise<void>): HTMLElement | undefined => {
    if (state.passwordsNudge === undefined) {
        return undefined;
    }
    const browser = state.passwords.browser;
    const error = h("div", { class: "error" });
    error.hidden = true;
    const box = quietBox(browser);
    return h(
        "div",
        { class: "ask" },
        h("div", { class: "eyebrow" }, h("span", { class: "words", text: "Passwords" })),
        h("div", { class: "title" }, h("span", { text: `Save the passwords you type in ${browser}?` })),
        h("p", { class: "reason", text: nudgeWords(state.passwordsNudge, browser) }),
        box.node,
        h(
            "div",
            { class: "actions" },
            button("Not now", "quiet", () => void send({ type: "passwords-nudge-dismiss" }).then(refresh)),
            h("span", { class: "spacer" }),
            turnOnButton("Turn on saving", "primary", box.checked, error, refresh),
        ),
        error,
    );
};
