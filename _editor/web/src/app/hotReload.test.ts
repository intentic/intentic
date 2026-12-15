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
    it(`does nothing at all without a hot context: a production build runs a module once`, () => {
        reloadOnHotUpdate(`/src/composables/chat/useChat.ts`, undefined);

        expect(reload).not.toHaveBeenCalled();
        expect(globalThis.intenticSingletonModules).toBeUndefined();
    });

    // The case this file exists for: a re-executed module gets a `?t=` stamp and no callback. Without this, the
    // window ends up with two store instances, one of them never rendered.
    it(`reloads when the module is re-evaluated on the way to somebody else's boundary`, () => {
        reloadOnHotUpdate(`/src/composables/chat/useChat.ts`, hot);

        reloadOnHotUpdate(`/src/composables/chat/useChat.ts?t=1788553354564`, hot);

        expect(reload).toHaveBeenCalledTimes(1);
    });

    it(`tells the singletons apart: one being re-run is not a reason to reload for another`, () => {
        reloadOnHotUpdate(`/src/composables/chat/useChat.ts`, hot);
        reloadOnHotUpdate(`/src/composables/chat/chatChannel.ts`, hot);
        reloadOnHotUpdate(`/src/composables/floating.ts`, hot);

        expect(reload).not.toHaveBeenCalled();

        reloadOnHotUpdate(`/src/composables/floating.ts?t=1788553354564`, hot);

        expect(reload).toHaveBeenCalledTimes(1);
    });

    // The record lives on the window, not this module: this module is re-evaluated by the very updates it catches, so
    // a module-level Set would be replaced and remember nothing.
    it(`survives its own module being re-evaluated`, async () => {
        reloadOnHotUpdate(`/src/composables/chat/useChat.ts`, hot);

        const { reloadOnHotUpdate: reborn } = await freshImport<typeof import("./hotReload")>("./hotReload", import.meta.url);
        reborn(`/src/composables/chat/useChat.ts?t=1788553354564`, hot);

        expect(reload).toHaveBeenCalledTimes(1);
    });
});
