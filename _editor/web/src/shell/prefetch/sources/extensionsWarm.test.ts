import type { Disposable, ViewRegistration } from "@intentic/extension-api";
import { effectScope, ref, watchEffect } from "vue";

// The registry's rail table asks who is reading (a guest gets two tiles); this is about warming, so everyone is the owner.
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ isGuest: ref(false) }) }));

import { registerView } from "../../../workbench/views/registry";
import { queryClient } from "../../../lib/queryPersistence";
import { extensionsWarmSource } from "./extensionsWarm";

/* The rail is mostly extensions: eight of its fourteen tiles, and before this source existed not one of them was warmed. */

const view = (id: string, warm?: ViewRegistration[`warm`]): ViewRegistration => ({
    id,
    label: id,
    surface: `rail`,
    detect: () => [{ key: id, title: id, icon: `wrench` }],
    view: () => Promise.resolve({}),
    ...(warm === undefined ? {} : { warm }),
});

const open: Disposable[] = [];
const register = (owner: string, registration: ViewRegistration): void => {
    open.push(registerView(owner, registration));
};

afterEach(() => {
    for (const entry of open.splice(0)) {
        entry.dispose();
    }
    queryClient.clear();
});

describe(`the extensions' wish list`, () => {
    it(`warms into the very entry the view's own query reads`, async () => {
        const key = [`maintenance-runs`, `sbx`];
        register(
            `ext-maintenance`,
            view(`maintenance`, () => [{ queryKey: key, queryFn: () => Promise.resolve([`a run`]) }]),
        );

        const wish = extensionsWarmSource()[0];
        expect(wish?.have()).toBe(false);
        await wish?.read();

        expect(wish?.have()).toBe(true);
        // The view mounts and finds it sitting there instead of drawing a skeleton.
        expect<unknown>(queryClient.getQueryData(key)).toEqual([`a run`]);
    });

    // Every key in the app ends with the open sandbox's id as a ref that half the app watches (activeSandbox.ts
    // `sandboxKey`). With plain keys here alone, no wish of any extension was ever read ahead and nothing said so.
    it(`takes a key as the app makes it, ending in a watched ref, and is another wish in another sandbox`, () => {
        const sandbox = ref(`one`);
        const scope = effectScope();
        scope.run(() => watchEffect(() => void sandbox.value));
        register(
            `ext-automations`,
            view(`automations`, () => [{ queryKey: [`automations.list`, sandbox], queryFn: () => Promise.resolve([]) }]),
        );
        const here = extensionsWarmSource().map((task) => task.key);
        expect(here).toHaveLength(1);
        sandbox.value = `two`;
        expect(extensionsWarmSource().map((task) => task.key)).not.toEqual(here);
        scope.stop();
    });

    it(`contains one extension's broken wish list rather than losing everybody else's`, () => {
        const noise = jest.spyOn(console, `error`).mockImplementation(() => undefined);
        register(
            `ext-broken`,
            view(`broken`, () => {
                throw new Error(`no host yet`);
            }),
        );
        register(
            `ext-fine`,
            view(`fine`, () => [{ queryKey: [`fine`], queryFn: () => Promise.resolve(1) }]),
        );

        expect(extensionsWarmSource().map((task) => task.key)).toEqual([`section:["fine"]`]);
        noise.mockRestore();
    });

    it(`stops wanting anything once the view is disposed`, () => {
        const disposable = registerView(
            `ext-gone`,
            view(`gone`, () => [{ queryKey: [`gone`], queryFn: () => Promise.resolve(1) }]),
        );
        expect(extensionsWarmSource()).toHaveLength(1);

        disposable.dispose();

        // A wish list outliving its view is the loader warming a screen nobody can reach.
        expect(extensionsWarmSource()).toEqual([]);
    });
});
