import { freed, passedOn, withoutNumbers } from "@intentic/base/tracking";
import { Shortcuts } from "./bar/shortcuts.js";
import { Hiding, type Met } from "./blocker/hiding.js";
import { refuse } from "./consent/refusing.js";
import { DarkPage } from "./dark/engine.js";
import { type Gone, Hidden } from "./hidden/hidden.js";
import { Picker } from "./hidden/picker.js";
import { hearLinks } from "./links.js";
import { Moves } from "./moves.js";
import { Readable } from "./reading/readable.js";
import { type Asked, darkFor, type Settings, type Word } from "./settings.js";
import { type Came, Standing } from "./stands/standing.js";
import { Translating, type Turn } from "./translate/translating.js";
import { Writing } from "./translate/written.js";

// THE ONE SCRIPT Intentic Browser runs in each page and each frame of it, before anything of the page's own, in a world the
// page cannot reach. What it is to do comes with it (`intenticLooks`, written before it by the app), so the first frame is
// right without asking; later word of it comes the same way, to the page, which hands it down to its frames.

interface Link {
    intenticLooks?: Settings;
    /** The app's ear: bound by the engine under this name, once the document is there. */
    intenticLooksSay?: (word: string) => void;
    /** A document has come, or the ear has. */
    intenticLooksHeard?: () => void;
    intenticLooksTold?: (settings: Settings) => void;
    /** The page is at another address, with no new document. */
    intenticLooksReads?: () => void;
    /** The person wants the page in their language, or as it was made. */
    intenticLooksTranslate?: (turn: Turn | null) => void;
    /** What the app answers a question with, by its number. */
    intenticLooksGive?: (id: number, body: string | null, kind: string) => void;
    /** Addresses this page asked for and was not let have. */
    intenticLooksBlocked?: (urls: readonly string[]) => void;
    /** What the person took out of this site's pages by hand is this now. */
    intenticLooksHides?: (gone: readonly Gone[]) => void;
    /** The person points at what is to go: from anywhere, from where they asked for the page's menu, or no longer; or what went
     *  last was a part of what they meant. */
    intenticLooksPick?: (how: `on` | `here` | `off` | `wider`) => void;
    /** What the page's first document is given back, where it is of a tab that was let go of. */
    intenticCame?: Came | undefined;
    /** The app's ear where the engine is WebKit, whose answer is each word's own. */
    readonly webkit?: { readonly messageHandlers?: Readonly<Record<string, { postMessage(word: string): Promise<unknown> } | undefined>> };
}
// SAFETY: this world's own globals, each put there by the app that runs this script or by this file.
const link = globalThis as unknown as Link;

/** What the app answered, as `looks.rs` lists it. A word that asks for nothing has none. */
const answered = (answer: unknown): void => {
    if (typeof answer === `string`) {
        // SAFETY: made by the app (`given`, looks.rs) as what this takes.
        link.intenticLooksGive?.(...(JSON.parse(answer) as [number, string | null, string]));
    }
};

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
        void webkit.postMessage(text).then(answered, () => undefined);
    }
};
link.intenticLooksHeard = () => {
    beginAnew();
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
let next = 0;
const PATIENCE_MS = 9000;
/** What translates may have to be started first, and has other pages before this one. */
const TRANSLATES_MS = 60_000;
const ask = <Answer>(question: Asked, made: (body: string, kind: string) => Answer, patience = PATIENCE_MS): Promise<Answer | undefined> =>
    new Promise((resolve) => {
        next += 1;
        const id = next;
        asked.set(id, (body, kind) => resolve(body === undefined ? undefined : made(body, kind)));
        say({ ...question, id });
        setTimeout(() => link.intenticLooksGive?.(id, null, ``), patience);
    });

// Most answer a page that asks without its cookies, and mostly from the cache.
const openly = async (url: string): Promise<Response | undefined> => {
    try {
        const answer = await fetch(url, { credentials: `omit`, cache: `force-cache` });
        return answer.ok ? answer : undefined;
    } catch {
        // refused by its site or by this page's own rules: the app asks instead.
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

const fetchManifest = async (url: string): Promise<string | undefined> =>
    (await openly(url))?.text() ?? ask({ say: `fetch`, what: `manifest`, url }, (text) => text);

// SAFETY: what the app answers with is what it was asked for, made by it as JSON (looks.rs).
const read = <Answer>(body: string): Answer => JSON.parse(body) as Answer;

const isTop = window.top === window;
// A tab comes back as its own page was, not as the frames in it were.
const standing = isTop ? new Standing(say) : undefined;
const readable = isTop ? new Readable(say) : undefined;
const moves = isTop ? new Moves((on) => say({ say: `moves`, on })) : undefined;
const shortcuts = isTop ? new Shortcuts(say, fetchManifest) : undefined;
const translating = isTop
    ? new Translating((turn, texts) => ask({ say: `translate`, turn, texts }, (body) => read<string[]>(body), TRANSLATES_MS))
    : undefined;
const writing = translating === undefined ? undefined : new Writing(say, translating.wordsOf, translating.langOf);
link.intenticLooksTranslate = (turn) => translating?.turn(turn);
link.intenticLooksReads = () => {
    readable?.again();
    writing?.again();
};
/* WHAT IS OUT BY HAND: the page's own things, of which a frame of another site is one. */
let hidden: Hidden | undefined;
const picker = isTop
    ? new Picker(
          (taken) => say({ say: `hides`, ...taken }),
          () => say({ say: `picked` }),
      )
    : undefined;
link.intenticLooksHides = (gone) => {
    if (isTop && (hidden !== undefined || gone.length > 0)) {
        hidden ??= new Hidden();
        hidden.set(gone);
    }
};
link.intenticLooksPick = (how) => {
    if (how === `off`) {
        picker?.end();
    } else if (how === `wider`) {
        picker?.widen();
    } else {
        picker?.begin(how === `here`);
    }
};
const beginHidden = async (): Promise<void> => {
    const page = document;
    hidden = undefined;
    const given = await ask({ say: `hidden`, url: location.href }, (body) => read<{ readonly gone: readonly Gone[]; readonly picks: boolean }>(body));
    if (given === undefined || page !== document) {
        return;
    }
    link.intenticLooksHides?.(given.gone);
    if (given.picks) {
        // There is nothing to point at yet.
        const pick = (): void => link.intenticLooksPick?.(`on`);
        if (document.readyState === `loading`) {
            document.addEventListener(`DOMContentLoaded`, pick, { once: true });
        } else {
            pick();
        }
    }
};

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
const handedDown = (event: MessageEvent): void => {
    if (!isTop && event.source === window.parent && typeof event.data === `object` && event.data !== null && DOWN in event.data) {
        link.intenticLooksTold?.(event.data[DOWN] as Settings);
    }
};

/** Whether adverts are kept out of this page. */
let blocks = false;
/** The page's notices are told no, and hidden as long as that takes (consent/veil.ts): what became of it, once it is over. */
type Refusal = { hiding?: Hiding; isAnswered?: boolean };
const refusing = (url: string, refusal: Refusal): void => {
    void refuse({
        rules: () => ask({ say: `cookies`, url, top: isTop }, (body) => read(body)),
        run: async (code) => (await ask({ say: `run`, code, top: isTop }, (body) => read<boolean>(body))) === true,
        refused: () => say({ say: `refused` }),
        over: (isAnswered) => {
            refusal.isAnswered = isAnswered;
            refusal.hiding?.lift(isAnswered);
        },
    });
};
const hide = async (url: string, refusal: Refusal): Promise<void> => {
    const page = document;
    const given = await ask({ say: `hide`, url }, (body) => read<ConstructorParameters<typeof Hiding>[0]>(body));
    blocks = given !== undefined;
    if (given !== undefined && page === document) {
        const address = withoutNumbers(location.href);
        if (isTop && address !== location.href) {
            history.replaceState(history.state, ``, address);
        }
        const hiding = new Hiding(given, {
            hidden: (classes, ids) => ask({ say: `classes`, url, classes, ids }, (body) => read<Met>(body)),
            stopped: (pictures, frames) => ask({ say: `stopped`, url, pictures, frames }, (body) => read<string[]>(body)),
        });
        hiding.begin();
        refusal.hiding = hiding;
        if (refusal.isAnswered !== undefined) {
            hiding.lift(refusal.isAnswered);
        }
        link.intenticLooksBlocked = (urls) => hiding.collapse(urls);
    }
};

// An extension's own pages are the browser's as much as this is.
const isPage = (): boolean => /^(?:https?|about|blob|data):$/.test(location.protocol);

// THE DOCUMENT ALL THIS IS OF, which may be taken from under it. A frame stands empty until its page comes, and where the
// page around it reached in meanwhile (as reCAPTCHA's does), a page of the same site takes over the empty one's window, and
// this world with it. Nothing runs this script again there, and no sheet made for one document can be worn by another. The
// window's listeners and timers go on, so only what is a document's is begun again.
let of: Document | undefined;
const begin = (settings: Settings): void => {
    of = document;
    // A page written anew (`document.open`) stays the document it was, and drops everybody who listened to it.
    new MutationObserver(listen).observe(document, { childList: true });
    told(settings, false);
    standing?.begin(link.intenticCame);
    link.intenticCame = undefined;
    readable?.begin();
    writing?.begin();
    shortcuts?.begin();
    if (isTop) {
        void beginHidden();
    }
    const refusal: Refusal = {};
    void hide(location.href, refusal);
    refusing(location.href, refusal);
};
const beginAnew = (): void => {
    if (of !== undefined && of !== document && link.intenticLooks !== undefined && isPage()) {
        // The one before is left as it is: it does nothing for a document that is not its own.
        dark = undefined;
        begin(link.intenticLooks);
    }
};

/** The next document stands as soon as this is over, before it has drawn anything; the app's word of it may come after. */
const leaving = (): void => {
    setTimeout(beginAnew);
};

const hearAsked = hearLinks(
    (url, front) => say({ say: `open`, url, front }),
    (url) => say({ say: `toward`, url }),
    (url) => (blocks ? freed(url) : url),
    (url) => (blocks ? passedOn(url) : url),
);
const listen = (): void => {
    picker?.listen();
    addEventListener(`message`, handedDown);
    addEventListener(`pagehide`, leaving);
    // Should that have been missed, once it is read.
    addEventListener(`pageshow`, beginAnew);
    hearAsked();
    moves?.listen();
    standing?.listen();
    readable?.listen();
    writing?.listen();
    translating?.listen();
    dark?.listen();
};

if (link.intenticLooks !== undefined && isPage()) {
    listen();
    begin(link.intenticLooks);
}
