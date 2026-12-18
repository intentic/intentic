import { startI18n, t } from "@intentic/ui/i18n";
import { writeClipboard } from "@intentic/ui/clipboard";
import { accountKey, removeStoredValue, sandboxKeys, storedValue, storeValue } from "@intentic/ui/storage";
import { registerDesktopCatalog } from "../src/i18n";
import { appOpenUrlFor, COPY_HELD_KEY, decodeCopyHandoff, machineFaceForCopy, readCopyHandoff } from "./copyHandoff";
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
const held = readCopyHandoff(heldRaw);
if (heldRaw !== undefined && held === undefined) {
    removeStoredValue(COPY_HELD_KEY);
}

const ACTIVE_KEY = accountKey(`intentic.activeSandboxId`);
const sessionKey = sandboxKeys(`intentic.session.`);
const SESSION_CHANNEL = `intentic.sandbox-auth`;
const STORAGE: Pick<Storage, `setItem`> = { setItem: (key, value) => storeValue(key, value) };

const sayHowToOpen = async (): Promise<void> => {
    await startI18n();
    const main = document.createElement(`main`);
    main.setAttribute(`style`, `max-width:30rem;margin:16vh auto;padding:2rem;font:15px/1.5 system-ui,sans-serif;display:grid;gap:1rem`);
    const title = document.createElement(`h1`);
    title.setAttribute(`style`, `font-size:1.125rem;font-weight:600;margin:0`);
    title.textContent = t(`desktop.machineFace.copyOffline`);
    const commandIntro = document.createElement(`p`);
    commandIntro.setAttribute(`style`, `margin:0;opacity:.75`);
    commandIntro.textContent = t(`desktop.machineFace.copyCommandHere`);
    const block = document.createElement(`div`);
    block.setAttribute(`style`, `display:flex;align-items:center;gap:.75rem;border:1px solid currentColor;border-radius:.375rem;padding:.65rem .8rem`);
    const code = document.createElement(`code`);
    code.setAttribute(`style`, `font:13px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;flex:1`);
    code.textContent = `ic sandbox open`;
    const copy = document.createElement(`button`);
    copy.type = `button`;
    copy.setAttribute(`style`, `border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;padding:0`);
    copy.textContent = t(`desktop.machineFace.copy`);
    copy.addEventListener(`click`, () => {
        void writeClipboard(code.textContent ?? ``, copy).then((landed) => {
            if (landed) {
                copy.textContent = t(`desktop.machineFace.copied`);
            }
        });
    });
    block.append(code, copy);
    const browser = document.createElement(`p`);
    browser.setAttribute(`style`, `margin:0;opacity:.75`);
    const fromApp = document.createElement(`a`);
    fromApp.href = appOpenUrlFor(window.location.origin);
    fromApp.setAttribute(`style`, `color:inherit`);
    fromApp.textContent = t(`desktop.machineFace.copyFromOutage`);
    browser.append(fromApp);
    main.append(title, commandIntro, block, browser);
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
