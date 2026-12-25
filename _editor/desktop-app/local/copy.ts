import { startI18n, t } from "@intentic/ui/i18n";
import { writeClipboard } from "@intentic/ui/clipboard";
import { accountKey, removeStoredValue, sandboxKeys, storedValue, storeValue } from "@intentic/ui/storage";
import { registerDesktopCatalog } from "../src/i18n";
import { appOpenUrlFor, COPY_HELD_KEY, decodeCopyHandoff, machineFaceForCopy, parseCopyHandoff } from "./copyHandoff";
import { installMachinePlatform, sandboxKeyOf, seedSessions } from "./machineFace";
import { LOCAL_PLATFORM_ORIGIN } from "./origin";

// ONE SANDBOX'S OWN EDITOR (copy.html): the same whole editor as the desktop sandbox face, served by that sandbox's
// daemon at /editor/. No Tauri and no platform: the carried daemon session and machineFace's in-page answers open it.
// A handoff is consumed synchronously, before the editor or any other asynchronous work runs, so its bearer never stays
// in this tab's history. The device key keeps it out of the account drawers that signing in and out repartitions.
const HANDOFF = `#handoff=`;
if (window.location.hash.startsWith(HANDOFF)) {
    const handoff = decodeCopyHandoff(window.location.hash.slice(HANDOFF.length));
    if (handoff !== undefined) {
        storeValue(COPY_HELD_KEY, JSON.stringify(handoff));
    }
    window.history.replaceState(window.history.state, ``, `${window.location.pathname}${window.location.search}`);
}

const heldRaw = storedValue(COPY_HELD_KEY);
const held = parseCopyHandoff(heldRaw);
if (heldRaw !== undefined && held === undefined) {
    removeStoredValue(COPY_HELD_KEY);
}

const ACTIVE_KEY = accountKey(`intentic.activeSandboxId`);
const sessionKey = sandboxKeys(`intentic.session.`);
const SESSION_CHANNEL = `intentic.sandbox-auth`;
const STORAGE: Pick<Storage, `setItem`> = { setItem: (key, value) => storeValue(key, value) };

// One element of the sign-in page, styled inline: the page draws before, and without, the editor's own styles.
const element = <K extends keyof HTMLElementTagNameMap>(tag: K, style: string, text?: string): HTMLElementTagNameMap[K] => {
    const made = document.createElement(tag);
    made.setAttribute(`style`, style);
    if (text !== undefined) {
        made.textContent = text;
    }
    return made;
};

const QUIET = `margin:0;opacity:.75`;
const FIELD = `font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:.375rem;padding:.5rem .7rem`;

// A command to run on the computer running this sandbox, with a button that copies it.
const commandBlock = (command: string): HTMLElement => {
    const block = element(`div`, `display:flex;align-items:center;gap:.75rem;border:1px solid currentColor;border-radius:.375rem;padding:.65rem .8rem`);
    const code = element(`code`, `font:13px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;flex:1`, command);
    const copy = element(`button`, `border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;padding:0`, t(`desktop.machineFace.copy`));
    copy.type = `button`;
    copy.addEventListener(`click`, () => {
        void writeClipboard(command, copy).then((landed) => {
            if (landed) {
                copy.textContent = t(`desktop.machineFace.copied`);
            }
        });
    });
    block.append(code, copy);
    return block;
};

// What the daemon's refusal of a code means to the person who typed it.
const refusalOf = (status: number): string =>
    status === 403 ? t(`desktop.machineFace.copyCodeRefused`) : status === 429 ? t(`desktop.machineFace.copyCodeThrottled`) : t(`desktop.machineFace.copyCodeFailed`);

// The code `ic sandbox code` printed on the computer running this sandbox, traded for the owner's session here
// (the daemon's auth/host/sign-in-code.ts); kept as a handoff would be, and the page loaded again on it.
const signInWithCode = async (typed: string): Promise<string | undefined> => {
    let answer: Response;
    try {
        answer = await fetch(new URL(`/system/session/code`, window.location.origin), {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: JSON.stringify({ code: typed }),
        });
    } catch {
        // allow(silent-catch): a sandbox that does not answer is said in the page's own words below
        return t(`desktop.machineFace.copyCodeFailed`);
    }
    // allow(silent-catch): an answer that is not the session reads as no session, refused in the page's words below
    const session: unknown = answer.ok ? await answer.json().catch(() => undefined) : undefined;
    const handoff = parseCopyHandoff(JSON.stringify({ v: 1, session, sandbox: { tier: `owner` } }));
    if (handoff === undefined) {
        return refusalOf(answer.status);
    }
    storeValue(COPY_HELD_KEY, JSON.stringify(handoff));
    window.location.reload();
    return undefined;
};

const codeForm = (): HTMLFormElement => {
    const form = element(`form`, `display:flex;flex-wrap:wrap;gap:.5rem;margin:0`);
    const input = element(`input`, `${FIELD};flex:1;min-width:10rem;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.08em`);
    input.placeholder = `XXXXX-XXXXX`;
    input.autocomplete = `one-time-code`;
    input.spellcheck = false;
    input.setAttribute(`autocapitalize`, `characters`);
    input.setAttribute(`aria-label`, t(`desktop.machineFace.copyCodeLabel`));
    const submit = element(`button`, `${FIELD};cursor:pointer;font-weight:600`, t(`desktop.machineFace.copySignIn`));
    submit.type = `submit`;
    const said = element(`p`, `margin:0;flex-basis:100%;color:var(--danger, #b42318)`);
    said.setAttribute(`role`, `alert`);
    form.addEventListener(`submit`, (event) => {
        event.preventDefault();
        if (input.value.trim() === ``) {
            input.focus();
            return;
        }
        submit.disabled = true;
        said.textContent = ``;
        void signInWithCode(input.value).then((refusal) => {
            submit.disabled = false;
            said.textContent = refusal ?? ``;
        });
    });
    form.append(input, submit, said);
    return form;
};

const sayHowToOpen = async (): Promise<void> => {
    await startI18n();
    const main = element(`main`, `max-width:30rem;margin:16vh auto;padding:2rem;font:15px/1.5 system-ui,sans-serif;display:grid;gap:1rem`);
    const title = element(`h1`, `font-size:1.125rem;font-weight:600;margin:0`, t(`desktop.machineFace.copyOffline`));
    const there = element(`p`, QUIET, t(`desktop.machineFace.copyCommandHere`));
    const enter = element(`p`, QUIET, t(`desktop.machineFace.copyEnterCode`));
    const onThatComputer = element(`p`, QUIET, t(`desktop.machineFace.copyOnThatComputer`));
    const browser = element(`p`, QUIET);
    const fromApp = element(`a`, `color:inherit`, t(`desktop.machineFace.copyFromOutage`));
    fromApp.href = appOpenUrlFor(window.location.origin);
    browser.append(fromApp);
    main.append(title, there, commandBlock(`ic sandbox code`), enter, codeForm(), onThatComputer, browser);
    document.body.replaceChildren(main);
};

const boot = async (): Promise<void> => {
    await registerDesktopCatalog();
    if (held === undefined) {
        await sayHowToOpen();
        // A link pasted into this very tab changes only its fragment, which loads nothing: take it as a fresh load.
        window.addEventListener(`hashchange`, () => {
            if (window.location.hash.startsWith(HANDOFF)) {
                window.location.reload();
            }
        });
        return;
    }
    const face = machineFaceForCopy(held, window.location.origin);
    const sandbox = face.sandboxes[0];
    if (sandbox === undefined) {
        return;
    }
    const id = sandboxKeyOf(sandbox);
    installMachinePlatform(() => face, LOCAL_PLATFORM_ORIGIN);
    seedSessions(face, STORAGE);
    storeValue(ACTIVE_KEY, id);

    // The editor throws away a session its daemon refuses. This copy cannot mint another by itself, so its other way in
    // is the sign-in page, not an editor that immediately asks the unreachable platform for a proof.
    const channel = new BroadcastChannel(SESSION_CHANNEL);
    channel.addEventListener(`message`, (event: MessageEvent<{ readonly kind?: string; readonly sandboxId?: string }>) => {
        if (event.data.kind !== `invalidate` || event.data.sandboxId !== id) {
            return;
        }
        removeStoredValue(COPY_HELD_KEY);
        removeStoredValue(sessionKey(id));
        window.location.reload();
    });

    window.__INTENTIC_SANDBOX_FACE__ = true;
    window.history.replaceState(window.history.state, ``, `${import.meta.env.BASE_URL}${window.location.hash}`);
    await import(`@intentic/web/main`);
};

await boot();
