import "@intentic/testing/dom";
import { effectScope, nextTick, ref } from "vue";
import { recall, remember, useRailMemory } from "@intentic/ui";

// The rules a remembered rail choice must keep, each a way of getting this wrong that is worse than not remembering at
// all: overriding a link somebody sent, opening a view on a repository that no longer exists, or quietly re-narrowing a
// scope the reader had deliberately widened.
//
// The barrel reaches window.matchMedia (useDevice) at import: hence jsdom.

const kept = (): unknown => recall(`rail.test.scope`, `place`);
const keep = (value: string): void => remember(`rail.test.scope`, `place`, value);

// A rail lives inside a component, so its watchers need a scope that can dispose them; running them loose would leak a
// pair of watchers into every later test. Returns the ref a rail's controls write through, and the disposer.
const mount = (choice: ReturnType<typeof ref<string | undefined>>, options: () => readonly string[]) => {
    const scope = effectScope();
    const picked = scope.run(() => useRailMemory(`test.scope`, choice, options));
    if (picked === undefined) {
        throw new Error(`effect scope did not run`);
    }
    return { picked, stop: () => scope.stop() };
};

beforeEach(() => {
    localStorage.clear();
});

describe(`useRailMemory`, () => {
    it(`restores the last choice once the rail knows what it can offer`, async () => {
        keep(`intentic`);
        const choice = ref<string | undefined>(undefined);
        const options = ref<string[]>([]);

        const { stop } = mount(choice, () => options.value);
        // Nothing to validate against yet, so nothing is restored: the report has not landed.
        expect(choice.value).toBeUndefined();

        options.value = [`registry`, `intentic`];
        await nextTick();
        expect(choice.value).toBe(`intentic`);
        stop();
    });

    // A choice already in the URL is somebody being deliberate: a shared link, a bookmark, the Back button. It is also
    // what the next bare visit should open on.
    it(`leaves a deep link alone, and remembers it`, async () => {
        keep(`intentic`);
        const choice = ref<string | undefined>(`registry`);

        const { stop } = mount(choice, () => [`registry`, `intentic`]);
        await nextTick();
        expect(choice.value).toBe(`registry`);
        expect(kept()).toBe(`registry`);
        stop();
    });

    // The check that lets one remembered value sit behind every workspace: a name not on offer here cannot select an
    // empty list.
    it(`ignores a remembered value the rail no longer offers`, async () => {
        keep(`deleted-repo`);
        const choice = ref<string | undefined>(undefined);

        const { stop } = mount(choice, () => [`registry`, `intentic`]);
        await nextTick();
        expect(choice.value).toBeUndefined();
        stop();
    });

    // The rail tile links to the view's bare address, so clicking it while the view is already open empties the URL
    // without remounting anything. That is not a pick, and the view must come back to where the reader left it.
    it(`restores again when the address goes bare under a mounted rail`, async () => {
        const choice = ref<string | undefined>(undefined);
        const { picked, stop } = mount(choice, () => [`registry`, `intentic`]);
        await nextTick();

        picked.value = `intentic`;
        await nextTick();
        expect(kept()).toBe(`intentic`);

        choice.value = undefined;
        await nextTick();
        // Widened again: the assignment above narrows the property to undefined, and the rail's watcher wrote it back.
        expect(choice.value as string | undefined).toBe(`intentic`);
        stop();
    });

    it(`remembers and restores an empty-string workspace-root repository when offered`, async () => {
        const choice = ref<string | undefined>(undefined);
        const options = () => [``, `intentic`];
        const { picked, stop } = mount(choice, options);
        await nextTick();

        picked.value = ``;
        await nextTick();
        expect(choice.value).toBe(``);

        choice.value = undefined;
        await nextTick();
        expect(choice.value as string | undefined).toBe(``);

        // Picking undefined ("All") clears the remembered root selection.
        picked.value = undefined;
        await nextTick();
        expect(choice.value).toBeUndefined();
        stop();
    });

    // An address holds nothing about how long ago it was left, so the rail asks: past a weekend the view opens on everything.
    it(`lets a choice go once its reader has been away longer than a place is kept`, async () => {
        remember(`rail.test.scope`, `place`, `intentic`, undefined, Date.now() - 73 * 60 * 60_000);
        const choice = ref<string | undefined>(undefined);

        const { stop } = mount(choice, () => [`registry`, `intentic`]);
        await nextTick();
        expect(choice.value).toBeUndefined();
        stop();
    });
});
