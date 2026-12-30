// WHAT THE PASSWORDS SCRIPT ASKS THE EXTENSION'S WORKER, asked of Intentic Browser instead
// (_editor/desktop-app/src-tauri/src/browser/passwords.rs): the browser runs the script in a world of its own on each
// page, where the page sees none of it. A word goes out through a function the engine gives this world alone, and its
// answer comes back by calling `intenticPasswords` here. Imported before the script, which reads `chrome` as it starts.

/** WebView2's way out, a DevTools binding; WebKitGTK's is a message handler of the same name. */
type Say = (text: string) => void;

interface Engine {
    intenticPasswordsSay?: Say;
    webkit?: { messageHandlers?: { intenticPasswordsSay?: { postMessage: Say } } };
    /** Said by the browser before this runs: a private window's page. */
    intenticPrivate?: boolean;
    /** Said likewise: Passwords may fill here with nobody's yes, so its script asks on every sign-in (password-by-itself.ts). */
    intenticFills?: boolean;
    intenticPasswords?: (page: string, id: number, answer: unknown) => void;
    chrome?: unknown;
}

// SAFETY: the browser's own world, whose globals are the ones named here.
const world = globalThis as unknown as Engine;

const say: Say = (text) => {
    if (world.intenticPasswordsSay !== undefined) {
        world.intenticPasswordsSay(text);
    } else {
        world.webkit?.messageHandlers?.intenticPasswordsSay?.postMessage(text);
    }
};

// This document's own name: an answer that comes once another took its place is that one's to ignore.
const page = [...crypto.getRandomValues(new Uint32Array(4))].map((part) => part.toString(36)).join("");
const waiting = new Map<number, (answer: unknown) => void>();
let last = 0;

world.intenticPasswords = (to, id, answer) => {
    if (to === page) {
        waiting.get(id)?.(answer);
        waiting.delete(id);
    }
};

const sendMessage = (message: { readonly type?: string }): Promise<unknown> =>
    new Promise((resolve) => {
        // Passwords keeps the never-save list and holds every capture to it.
        if (message.type === "never-list") {
            resolve([]);
            return;
        }
        last += 1;
        waiting.set(last, resolve);
        say(JSON.stringify({ page, id: last, host: location.hostname, message }));
    });

world.chrome = {
    runtime: { sendMessage, onMessage: { addListener: () => undefined } },
    extension: { inIncognitoContext: world.intenticPrivate === true },
    fillsByItself: world.intenticFills === true,
};
