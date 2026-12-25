import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { packageRoot } from "@intentic/constants/node";

const SCRIPT = readFileSync(join(packageRoot(import.meta.url), `src-tauri/src/browser/extensions/store.js`), `utf8`);
const STORE = `https://chromewebstore.google.com`;
const ID = `ddkjiahejlhfcafbddmgiahcphecmpfh`;

// The store's page as the engine makes it, with Edge's installer or without, and what the script has it tell the app.
const page = (origin: string, { installer = true, framed = false } = {}) => {
    const said: string[] = [];
    const edges = () => {
        throw new Error(`Edge's own installer was asked`);
    };
    const chrome = {
        webview: { postMessage: (word: string) => void said.push(word) },
        ...(installer
            ? { webstorePrivate: { beginInstallWithManifest3: edges }, management: { uninstall: edges, setEnabled: edges, getAll: edges } }
            : {}),
    };
    const context = createContext({ chrome, location: { origin }, queueMicrotask });
    runInContext(`globalThis.window = globalThis; globalThis.top = ${framed ? `{}` : `globalThis`};`, context);
    runInContext(SCRIPT, context);
    return { does: (call: string) => runInContext(call, context) as Promise<unknown>, said: () => said.map((word) => JSON.parse(word)) };
};

test(`a press on the store's button asks the app, and leaves the button as it was`, async () => {
    const store = page(STORE);
    expect(store.said()).toEqual([]);
    const answered = await store.does(
        `new Promise((resolve) => chrome.webstorePrivate.beginInstallWithManifest3({ id: "${ID}", manifest: "{}" }, resolve))`,
    );
    expect(answered).toBe(`user_cancelled`);
    expect(store.said()).toEqual([{ store: { do: `add`, id: ID } }]);
});

test(`what the store takes away or turns off, the app does`, async () => {
    const store = page(STORE);
    await store.does(`chrome.management.uninstall("${ID}", { showConfirmDialog: true })`);
    await store.does(`new Promise((resolve) => chrome.management.setEnabled("${ID}", false, resolve))`);
    expect(store.said()).toEqual([{ store: { do: `remove`, id: ID } }, { store: { do: `turn`, id: ID, on: false } }]);
});

test(`a store page the engine gave no installer says so`, () => {
    expect(page(STORE, { installer: false }).said()).toEqual([{ store: { do: `bare` } }]);
});

test(`no other page is touched`, () => {
    for (const other of [page(`https://example.com`), page(STORE, { framed: true }), page(`https://example.com`, { installer: false })]) {
        expect(other.said()).toEqual([]);
        expect(() => other.does(`chrome.management.uninstall("${ID}")`)).toThrow();
    }
});
