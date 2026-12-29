import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { provided } from "../../testing/inSetup";
import { mounting } from "../../testing/mounting";
import { BROWSING_SOURCE } from "./omnibox/browsingSource";
import Omnibox from "./Omnibox.vue";

const mount = mounting();
const NOTHING_VISITED = provided(BROWSING_SOURCE, {
    history: async () => ({ profile: `_own`, cursor: `1`, full: true, entries: [], removed: [], terms: [], profiles: [`_own`] }),
    forget: async () => 0,
    suggest: async (q: string) => ({ q, suggestions: [] }),
});
const ADDRESS = `https://shop.test/a?utm_source=x`;

const copied = async (from: number, to: number, passes?: string): Promise<string | undefined> => {
    mount(
        Omnibox,
        { value: ADDRESS, editable: true, passes },
        { plugins: [(app) => app.use(PrimeVue, { unstyled: true })], provides: [NOTHING_VISITED] },
    );
    await nextTick();
    const input = document.querySelector(`input`);
    input?.setSelectionRange(from, to);
    let put: string | undefined;
    const event = Object.assign(new Event(`copy`, { bubbles: true, cancelable: true }), {
        clipboardData: { setData: (_kind: string, text: string) => (put = text) },
    });
    input?.dispatchEvent(event);
    mount.unmount();
    return put;
};

it(`copies the whole address as it is passed on, and a part of it as it is`, async () => {
    const passes = `https://shop.test/a`;
    expect(await copied(0, ADDRESS.length, passes)).toBe(passes);
    expect(await copied(8, ADDRESS.length, passes)).toBeUndefined();
    expect(await copied(0, ADDRESS.length)).toBeUndefined();
});
