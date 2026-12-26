import "@intentic/testing/dom";
import { effectScope, nextTick, type Ref, ref } from "vue";
import { type Keep, recall, remember, rememberPer, useRemembered } from "@intentic/ui";

// What a view gets back when its reader returns to it: the last thing set, for as long as its kind keeps it, in the sandbox
// it was set in, and never a value the view no longer offers.

const HOUR = 60 * 60_000;
const NOW = 1_800_000_000_000;

// A view as the router mounts and unmounts it: its refs live in a scope, and leaving disposes it.
const visit = <T>(setup: () => T): { readonly view: T; readonly leave: () => void } => {
    const scope = effectScope();
    const view = scope.run(setup);
    if (view === undefined) {
        throw new Error(`effect scope did not run`);
    }
    return { view, leave: () => scope.stop() };
};

const sandbox = ref<string | undefined>(`one`);

beforeEach(() => {
    localStorage.clear();
    sandbox.value = `one`;
    rememberPer(() => sandbox.value);
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
});

afterEach(() => {
    jest.useRealTimers();
    rememberPer(() => undefined);
});

describe(`useRemembered`, () => {
    it(`is what it was left at on the way back`, () => {
        const first = visit(() => useRemembered(`audit.action`, `all`, `filter`));
        first.view.value = `deploy`;
        first.leave();

        expect(visit(() => useRemembered(`audit.action`, `all`, `filter`)).view.value).toBe(`deploy`);
    });

    it(`keeps a filter for the working day and a place over a weekend, a look for good`, () => {
        const set = visit(() => ({
            filter: useRemembered(`v.filter`, ``, `filter`),
            place: useRemembered(`v.place`, ``, `place`),
            look: useRemembered(`v.look`, ``, `look`),
        }));
        set.view.filter.value = `set`;
        set.view.place.value = `set`;
        set.view.look.value = `set`;
        set.leave();
        const after = (ms: number): readonly (string | undefined)[] => {
            jest.setSystemTime(NOW + ms);
            return [`filter`, `place`, `look`].map((kind) => {
                const kept = recall(`v.${kind}`, kind as Keep);
                return kept === undefined ? undefined : String(kept);
            });
        };

        expect(after(8 * HOUR)).toEqual([`set`, `set`, `set`]);
        expect(after(15 * HOUR)).toEqual([undefined, `set`, `set`]);
        expect(after(64 * HOUR)).toEqual([undefined, `set`, `set`]);
        expect(after(24 * 30 * HOUR)).toEqual([undefined, undefined, `set`]);
    });

    it(`counts from when its reader left, not from when they set it`, () => {
        const day = visit(() => useRemembered(`v.q`, ``, `filter`));
        day.view.value = `deploy`;
        jest.setSystemTime(NOW + 10 * HOUR);
        day.leave();
        jest.setSystemTime(NOW + 20 * HOUR);

        expect(visit(() => useRemembered(`v.q`, ``, `filter`)).view.value).toBe(`deploy`);
    });

    it(`forgets one set back to what it is without a choice`, () => {
        const view = visit(() => useRemembered(`v.q`, ``, `filter`));
        view.view.value = `deploy`;
        view.view.value = ``;
        view.leave();

        expect(recall(`v.q`, `filter`)).toBeUndefined();
    });

    it(`reads as the fallback once a kept value is no longer offered`, () => {
        remember(`v.tab`, `place`, `retired`);

        expect(visit(() => useRemembered<string>(`v.tab`, `all`, `place`, [`all`, `mine`])).view.value).toBe(`all`);
    });

    it(`reads as the fallback when what is kept is of another shape`, () => {
        remember(`v.open`, `place`, [`a`]);

        expect(visit(() => useRemembered(`v.open`, `none`, `place`)).view.value).toBe(`none`);
    });

    it(`keeps each sandbox's own, a look in every one`, async () => {
        const view: { readonly view: { q: Ref<string>; order: Ref<string> } } = visit(() => ({
            q: useRemembered(`v.q`, ``, `filter`),
            order: useRemembered(`v.order`, `newest`, `look`),
        }));
        view.view.q.value = `deploy`;
        view.view.order.value = `oldest`;

        sandbox.value = `two`;
        await nextTick();
        expect([view.view.q.value, view.view.order.value]).toEqual([``, `oldest`]);

        view.view.q.value = `other`;
        sandbox.value = `one`;
        await nextTick();
        expect(view.view.q.value).toBe(`deploy`);
    });
});
