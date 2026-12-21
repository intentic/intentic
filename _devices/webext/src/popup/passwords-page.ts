import { errorMessage } from "@intentic/base/errors";
import type { PasswordsPageState } from "../background/messages.js";
import { button, byId, h, say, send, show } from "./dom.js";
import { enableOutcome, nudgeWords, quietBox, turnOnSaving } from "./passwords-section.js";

// THE PASSWORDS PAGE (passwords.html): what the extension opens once, by itself, when saving sign-ins here should be on
// and is not (background/passwords/nudge.ts). One button asks the browser for everything saving needs in that click and
// turns it on; a tab, unlike the popup, stays open through the browser's dialog, so it finishes here and says how it
// went. Not now takes the badge away and closes the page.

const render = (state: PasswordsPageState): void => {
    const browser = state.passwords.browser;
    document.title = `Save your passwords from ${browser} · Intentic`;
    byId("title").textContent = `Save the passwords you type in ${browser}`;
    byId("why").textContent = nudgeWords(state.nudge, browser);
    byId("asks").textContent = `${browser} will ask you to let Intentic read and change data on every site and talk to the Intentic desktop app: that is how it sees a sign-in form and hands what you typed to Passwords on this computer, sealed. Nothing goes to a sandbox unless you share it in Passwords.`;
    const box = quietBox(browser);
    const error = byId("error");
    const done = byId("done");
    const actions = byId("actions");
    byId("choice").replaceChildren(box.node);
    if (state.passwords.enabled && state.passwords.kind === "on") {
        finish("Saving is already on in this browser.");
        return;
    }
    actions.replaceChildren(
        button("Not now", "quiet", () => {
            void send({ type: "passwords-nudge-dismiss" }).then(() => window.close());
        }),
        h("span", { class: "spacer" }),
        button("Turn on saving", "primary", () => {
            say(error, undefined);
            void turnOnSaving(box.checked(), "page")
                .then((result) => {
                    if (!result.ok) {
                        say(error, result.message);
                        return;
                    }
                    finish(enableOutcome(result) ?? `Done. Every sign-in you type in ${browser} now goes into Passwords on this computer. Turn it off any time in the Intentic button's Settings.`);
                })
                .catch((cause: Error) => say(error, errorMessage(cause)));
        }),
    );
    show(done, false);
};

const finish = (words: string): void => {
    byId("done").textContent = words;
    show(byId("done"), true);
    show(byId("choice"), false);
    byId("actions").replaceChildren(button("Close", "plain", () => window.close()));
};

void send<PasswordsPageState>({ type: "passwords-page" })
    .then(render)
    .catch((cause: Error) => say(byId("error"), errorMessage(cause)));
