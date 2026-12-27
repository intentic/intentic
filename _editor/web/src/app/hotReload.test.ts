import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { reloadOnHotUpdate } from "./hotReload";

// Guards a dev-only singleton against Vite's hot update, which re-executes a changed module and everything up to
// the accepting boundary, so a singleton sitting under one is silently re-evaluated (two stores, one window); this
// pins that second evaluation reloading the page.

// A module's hot context as Vite injects it: a new one at every evaluation, over data the module keeps between them.
// `undefined` in a production build.
const evaluated = (data: object): NonNullable<ImportMeta["hot"]> => ({ data }) as unknown as NonNullable<ImportMeta["hot"]>;

it(`reloads when a singleton is re-evaluated, its own module re-evaluated or not, and for no other singleton`, async () => {
    const reload = jest.fn();
    // jsdom refuses a real navigation; the assertion is only that reload was called.
    Object.defineProperty(window, `location`, { configurable: true, value: { reload } });
    const chat = {};
    reloadOnHotUpdate(evaluated(chat));
    const { reloadOnHotUpdate: reborn } = await freshImport<typeof import("./hotReload")>("./hotReload", import.meta.url);
    reborn(evaluated({}));
    expect(reload).not.toHaveBeenCalled();
    reborn(evaluated(chat));
    expect(reload).toHaveBeenCalledTimes(1);
});
