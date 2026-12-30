import { accountKey, removeStoredValue, sandboxKeys, storedValue, storeValue } from "@intentic/ui/storage";
import type { CodeRefusal } from "../src/copySignIn/code";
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

// The code `ic sandbox code` printed on the computer running this sandbox, traded for the owner's session here
// (the daemon's auth/host/sign-in-code.ts); kept as a handoff would be, and the page loaded again on it.
const signInWithCode = async (code: string): Promise<CodeRefusal | undefined> => {
    let answer: Response;
    try {
        answer = await fetch(new URL(`/system/session/code`, window.location.origin), {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: JSON.stringify({ code }),
        });
    } catch {
        // a sandbox that does not answer is said on the page
        return `failed`;
    }
    // an answer that is not the session reads as no session, which the page says too
    const session: unknown = answer.ok ? await answer.json().catch(() => undefined) : undefined;
    const handoff = parseCopyHandoff(JSON.stringify({ v: 1, session, sandbox: { tier: `owner` } }));
    if (handoff === undefined) {
        return answer.status === 403 ? `refused` : answer.status === 429 ? `throttled` : `failed`;
    }
    storeValue(COPY_HELD_KEY, JSON.stringify(handoff));
    window.location.reload();
    return undefined;
};

const boot = async (): Promise<void> => {
    await registerDesktopCatalog();
    if (held === undefined) {
        const { openCopySignIn } = await import(`../src/copySignIn/open`);
        await openCopySignIn({ signIn: signInWithCode, appUrl: appOpenUrlFor(window.location.origin) });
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
