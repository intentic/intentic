import { Hiding } from "./blocker/hiding.js";
import { DarkPage } from "./dark/engine.js";
import { hearLinks } from "./links.js";
import { type Asked, darkFor, type Settings, type Word } from "./settings.js";

// THE ONE SCRIPT Intentic Browser runs in each page and each frame of it, before anything of the page's own, in a world the
// page cannot reach. What it is to do comes with it (`intenticLooks`, written before it by the app), so the first frame is
// right without asking; later word of it comes the same way, to the page, which hands it down to its frames.

interface Link {
    intenticLooks?: Settings;
    /** The app's ear: bound by the engine under this name, once the document is there. */
    intenticLooksSay?: (word: string) => void;
    /** The ear has come. */
    intenticLooksHeard?: () => void;
    intenticLooksTold?: (settings: Settings) => void;
    /** What the app answers a question with, by its number. */
    intenticLooksGive?: (id: number, body: string | null, kind: string) => void;
    /** Addresses this page asked for and was not let have. */
    intenticLooksBlocked?: (urls: readonly string[]) => void;
    readonly webkit?: { readonly messageHandlers?: Readonly<Record<string, { postMessage(word: string): void } | undefined>> };
}
// SAFETY: this world's own globals, each put there by the app that runs this script or by this file.
const link = globalThis as unknown as Link;

const unsaid: string[] = [];
const say = (word: Word): void => {
    const text = JSON.stringify(word);
    const webkit = link.webkit?.messageHandlers?.[`intenticLooksSay`];
    if (link.intenticLooksSay !== undefined) {
        link.intenticLooksSay(text);
    } else if (webkit === undefined) {
        unsaid.push(text);
    } else {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- the app's own ear, which takes no origin
        webkit.postMessage(text);
    }
};
link.intenticLooksHeard = () => {
    for (const text of unsaid.splice(0)) {
        link.intenticLooksSay?.(text);
    }
};

/* What is asked of the app: by number, since answers come back in any order. */
const asked = new Map<number, (body: string | undefined, kind: string) => void>();
link.intenticLooksGive = (id, body, kind) => {
    asked.get(id)?.(body ?? undefined, kind);
    asked.delete(id);
};
// A frame's app may answer its page in its place (WebKit does), so no two documents count from the same number.
let next = Math.floor(Math.random() * 2 ** 48);
const PATIENCE_MS = 9000;
const ask = <Answer>(question: Asked, made: (body: string, kind: string) => Answer): Promise<Answer | undefined> =>
    new Promise((resolve) => {
        next += 1;
        const id = next;
        asked.set(id, (body, kind) => resolve(body === undefined ? undefined : made(body, kind)));
        say({ ...question, id });
        setTimeout(() => link.intenticLooksGive?.(id, null, ``), PATIENCE_MS);
    });

// Most answer a page that asks without its cookies, and mostly from the cache.
const openly = async (url: string): Promise<Response | undefined> => {
    try {
        const answer = await fetch(url, { credentials: `omit`, cache: `force-cache` });
        return answer.ok ? answer : undefined;
    } catch {
        // allow(silent-catch): refused by its site or by this page's own rules: the app asks instead.
        return undefined;
    }
};
const fetchText = async (url: string): Promise<string | undefined> =>
    (await openly(url))?.text() ?? ask({ say: `fetch`, what: `style`, url }, (text) => text);
const fetchPicture = async (url: string): Promise<Blob | undefined> =>
    (await openly(url))?.blob() ??
    ask(
        { say: `fetch`, what: `picture`, url },
        (base64, kind) => new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], { type: kind }),
    );

const isTop = window.top === window;
let dark: DarkPage | undefined;

const told = (settings: Settings, live: boolean): void => {
    link.intenticLooks = settings;
    const wanted = darkFor(settings, location);
    if (dark === undefined && !wanted) {
        if (isTop) {
            say({ say: `look`, look: `off` });
        }
        return;
    }
    dark ??= new DarkPage({ fetchText, fetchPicture, say: (look) => isTop && say({ say: `look`, look }) });
    const page = dark;
    const turn = (): void => page.turn(wanted);
    // WebKitGTK has view transitions too, and its page process can fall over in one: there a page turns at once.
    if (live && isTop && link.webkit?.messageHandlers === undefined && document.visibilityState === `visible` && `startViewTransition` in document) {
        // One picture of the page fading into the other, whatever is on it.
        document.startViewTransition(turn);
    } else {
        turn();
    }
};

// A page's frames are other sites' as often as not, and each hears its app only at its start: the page tells them.
const DOWN = `intentic-looks`;
link.intenticLooksTold = (settings) => {
    told(settings, true);
    for (let at = 0; at < window.frames.length; at += 1) {
        window.frames[at]?.postMessage({ [DOWN]: settings }, `*`);
    }
};
addEventListener(`message`, (event) => {
    if (!isTop && event.source === window.parent && typeof event.data === `object` && event.data !== null && DOWN in event.data) {
        link.intenticLooksTold?.(event.data[DOWN] as Settings);
    }
});

// SAFETY: what the app answers with is what it was asked for, made by it as JSON (`blocker.rs`).
const read = <Answer>(body: string): Answer => JSON.parse(body) as Answer;
const hide = async (url: string): Promise<void> => {
    const given = await ask({ say: `hide`, url }, (body) => read<ConstructorParameters<typeof Hiding>[0]>(body));
    if (given !== undefined) {
        const hiding = new Hiding(given, {
            hidden: (classes, ids) => ask({ say: `classes`, url, classes, ids }, (body) => read<string[]>(body)),
            stopped: (pictures, frames) => ask({ say: `stopped`, url, pictures, frames }, (body) => read<string[]>(body)),
        });
        hiding.begin();
        link.intenticLooksBlocked = (urls) => hiding.collapse(urls);
    }
};

// An extension's own pages are the browser's as much as this is.
if (link.intenticLooks !== undefined && /^(?:https?|about|blob|data):$/.test(location.protocol)) {
    told(link.intenticLooks, false);
    hearLinks(
        (url, front) => say({ say: `open`, url, front }),
        (url) => say({ say: `toward`, url }),
    );
    void hide(location.href);
}
