import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { reloadOnHotUpdate } from "./hotReload";

// Guards a dev-only singleton against Vite's hot update, which re-executes a changed module and everything up to
// the accepting boundary, so a singleton sitting under one is silently re-evaluated (two stores, one window); this
// pins that second evaluation reloading the page.

// A module's hot context as Vite injects it; `undefined` in a production build. Nothing in it is read: its presence is
// what says the dev server is there.
const hot = {} as unknown as NonNullable<ImportMeta["hot"]>;

let reload: ReturnType<typeof jest.fn>;

beforeEach(() => {
    globalThis.intenticSingletonModules = undefined;
    reload = jest.fn();
    // jsdom refuses a real navigation; the assertion is only that reload was called.
    Object.defineProperty(window, `location`, { configurable: true, value: { reload } });
});

afterEach(() => {
    globalThis.intenticSingletonModules = undefined;
});

describe(`reloadOnHotUpdate`, () => {
    // The case this file exists for: a re-executed module gets a `?t=` stamp and no callback. The record lives on the
    // window, since this module is itself re-evaluated by the very updates it catches.
    it(`reloads when a singleton is re-evaluated, its own module re-evaluated or not, and for no other singleton`, async () => {
        reloadOnHotUpdate(`/src/composables/chat/useChat.ts`, hot);
        const { reloadOnHotUpdate: reborn } = await freshImport<typeof import("./hotReload")>("./hotReload", import.meta.url);
        reborn(`/src/composables/floating.ts`, hot);
        expect(reload).not.toHaveBeenCalled();
        reborn(`/src/composables/chat/useChat.ts?t=1788553354564`, hot);
        expect(reload).toHaveBeenCalledTimes(1);
    });
});
