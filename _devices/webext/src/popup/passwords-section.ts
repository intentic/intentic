import { errorMessage } from "@intentic/base/errors";
import { ALL_SITES, type PopupState } from "../background/messages.js";
import { button, byId, say, send } from "./dom.js";

// The popup's Passwords row, in its Settings tab: remembering and filling sign-ins in this browser, turned on with one
// click that asks the browser for native messaging and every site (both at once, while the click still counts as the
// person's), then tells the worker to reach Passwords on this computer. Kept apart from the agent's tabs: none of what
// is granted here is a site the agent may work on.

const turnOn = (refresh: () => Promise<void>, error: HTMLElement) =>
    button(
        "Turn on",
        "plain",
        () => {
            void (async () => {
                const granted = await chrome.permissions.request({ permissions: ["nativeMessaging"], origins: [ALL_SITES] });
                if (!granted) {
                    say(error, "The browser did not allow access, so nothing changed.");
                    return;
                }
                const result = await send<{ ok: boolean; message?: string }>({ type: "passwords-enable" });
                if (!result.ok) {
                    say(error, result.message ?? "Could not connect to Passwords on this computer.");
                }
                await refresh();
            })().catch((cause: unknown) => {
                // A rejected request (Chrome refusing what it was asked for) has to show, not vanish into `void`.
                say(error, errorMessage(cause));
            });
        },
        "small",
    );

export const renderPasswords = (state: PopupState, refresh: () => Promise<void>): void => {
    const detail = byId("passwords-detail");
    const actions = byId("passwords-actions");
    const error = byId("passwords-error");
    say(error, undefined);
    actions.replaceChildren();
    const pw = state.passwords;
    switch (pw.kind) {
        case "off":
            detail.textContent = "Remember and fill your sign-ins with Intentic";
            actions.append(turnOn(refresh, error));
            break;
        case "missing-host":
            detail.textContent = pw.message;
            break;
        case "remember-off":
            detail.textContent = "Turned off in Passwords on this computer";
            break;
        case "locked":
            detail.textContent = "Locked on this computer. Unlock Passwords, then try again.";
            break;
        case "on":
            detail.textContent = "Remembering and filling your sign-ins in this browser";
            break;
    }
};
