// What a sandbox has on the bar while its page is loaded again.
import { effectScope, nextTick, shallowRef } from "vue";
import type { LocalBrowserTab } from "../../../app/environments/localHost";
import { useHeldBar } from "./heldBar";

const tab = (change: Partial<LocalBrowserTab>): LocalBrowserTab => ({
    id: 1,
    url: `https://app.test/`,
    loading: false,
    back: false,
    forward: false,
    drawn: `editor`,
    ...change,
});
const bar = [{ id: `search`, icon: `search`, label: `Search` }];
const held = (first: LocalBrowserTab) => {
    const front = shallowRef<LocalBrowserTab | undefined>(first);
    const shown = effectScope().run(() => useHeldBar(front));
    const at = async (now: LocalBrowserTab | undefined) => {
        front.value = now;
        await nextTick();
        return [shown?.value.items.length, shown?.value.gone];
    };
    return { at, now: () => [shown?.value.items.length, shown?.value.gone] };
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it(`stays where it was through a reload, with nobody to be told`, async () => {
    const { at, now } = held(tab({ bar }));
    expect(now()).toEqual([1, false]);
    expect(await at(tab({ loading: true }))).toEqual([1, true]);
    expect(await at(tab({}))).toEqual([1, true]);
    expect(await at(tab({ bar }))).toEqual([1, false]);
    jest.runAllTimers();
    expect(now()).toEqual([1, false]);
});

it(`goes where the page that came has nothing there`, async () => {
    const { at, now } = held(tab({ bar }));
    await at(tab({ loading: true }));
    await at(tab({}));
    jest.runAllTimers();
    expect(now()).toEqual([0, false]);
});

it(`goes at once with its tab, its page or its crash`, async () => {
    expect(await held(tab({ bar })).at(tab({ id: 2 }))).toEqual([0, false]);
    expect(await held(tab({ bar })).at(tab({}))).toEqual([0, false]);
    expect(await held(tab({ bar })).at(tab({ loading: true, crashed: true }))).toEqual([0, false]);
    expect(await held(tab({ bar })).at(undefined)).toEqual([0, false]);
});
