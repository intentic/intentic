import { installedSource, openingSource, PARSED_SOURCE } from "@intentic/browser/user-scripts";

// WHAT THE APP RUNS AROUND A USER SCRIPT on a page (src-tauri/src/browser/scripts.rs): the extension's own texts
// (@intentic/browser), over the way out of a world this app has. Built into the bundle as `page/scripts.json`
// (vite.page.config.ts), where the app fills in the script.

// Where the script's `{ id, name, version, runAt, say }` goes, as the app spells it, and where its text does.
export const HERE_SCRIPT = `__INTENTIC_SCRIPT__`;
export const HERE_SOURCE = `__INTENTIC_SOURCE__`;

// A line for the app by the one name `say` in this world: a function bound to it on WebView2, a message handler of it on
// WebKitGTK. What waits for an answer is numbered, and the app answers by calling `intenticHeard` here. The app runs all of
// this as the document begins, so when a script's own moment comes is seen to in the page: Chrome runs one for
// `document_idle` once the page is read, and at the latest 200 ms later if it is still loading.
const SAY = `((about) => {
    const out = typeof globalThis[about.say] === "function" ? globalThis[about.say] : (text) => webkit.messageHandlers[about.say].postMessage(text);
    const waiting = new Map();
    let asked = 0;
    globalThis.intenticHeard = (n, answer) => { const heard = waiting.get(n); waiting.delete(n); if (heard) heard(answer); };
    const read = about.runAt === "document_start" || document.readyState !== "loading"
        ? Promise.resolve()
        : new Promise((resolve) => document.addEventListener("DOMContentLoaded", () => resolve(), { once: true }));
    globalThis.__intenticReady = about.runAt !== "document_idle" ? read : read.then(() => document.readyState === "complete" ? undefined : new Promise((resolve) => {
        addEventListener("load", () => resolve(), { once: true });
        setTimeout(resolve, 200);
    }));
    return (message) => {
        if (message.op === "log") { out(JSON.stringify(message)); return Promise.resolve({ ok: true }); }
        const n = asked += 1;
        return new Promise((resolve) => { waiting.set(n, resolve); out(JSON.stringify({ ...message, n })); });
    };
})(${HERE_SCRIPT})`;

/** The texts run one after another: what opens the script's world, the script, and what notices that it did not parse. */
export const userScriptParts = (): readonly [string, string, string] => [
    openingSource(HERE_SCRIPT, SAY),
    installedSource(`await globalThis.__intenticReady; ${HERE_SOURCE}`),
    PARSED_SOURCE,
];
