import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { nextTick, shallowReactive } from "vue";
import type { LocalBrowserExtension, LocalBrowserHost } from "../../app/environments/localHost";
import { mounting } from "../../testing/mounting";
import BrowserExtensions from "./BrowserExtensions.vue";

// The list of extensions, which Intentic's own is in on every computer.

const EXTENSION: LocalBrowserExtension = {
    id: `ddkjiahejlhfcafbddmgiahcphecmpfh`,
    store: `chrome`,
    name: `Quiet Pages`,
    version: `1.2`,
    icon: null,
    reach: { everySite: true, sites: [], uses: [] },
    on: true,
    popup: true,
    options: false,
    waiting: false,
};

const mount = mounting();
// Nothing has a box here, and a card whose anchor has none takes it for gone and closes.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24)));
afterEach(() => jest.restoreAllMocks());

const opened = async (list: readonly LocalBrowserExtension[] | undefined) => {
    const did: unknown[] = [];
    const props = shallowReactive<{ here: boolean; [prop: string]: unknown }>({
        host: unstubbed<LocalBrowserHost>(`host`, {}),
        list,
        own: true,
        here: true,
        onOwn: () => did.push(`own`),
        onTurnOwn: (on: boolean) => did.push(on),
    });
    const place = mount(BrowserExtensions, props, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] });
    place.querySelector(`button`)?.click();
    await waitFor(() => expect(document.querySelector(`[data-extension]`)).not.toBeNull());
    const rows = [...document.querySelectorAll<HTMLElement>(`[data-extension]`)];
    return { did, props, rows, card: document.querySelector<HTMLElement>(`[role=dialog]`) };
};

it(`has Intentic's own where the engine runs none of a store's, to open and to turn off`, async () => {
    const { did, rows, card } = await opened(undefined);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain(`Intentic`);
    expect(card?.textContent).not.toContain(`Chrome Web Store`);
    rows[0]?.querySelector<HTMLElement>(`[role=switch]`)?.click();
    await waitFor(() => expect(did).toEqual([false]));
    rows[0]?.querySelector(`button`)?.click();
    await waitFor(() => expect(did).toEqual([false, `own`]));
});

it(`has it before those of a store, and no way to remove it`, async () => {
    const { rows, card } = await opened([EXTENSION]);
    expect(rows.map((row) => row.textContent?.includes(`Quiet Pages`))).toEqual([false, true]);
    expect(rows.map((row) => row.querySelector(`[aria-label^=Remove]`) !== null)).toEqual([false, true]);
    expect(card?.textContent).toContain(`Chrome Web Store`);
});

it(`is put away with its button, and not back by itself at the next website`, async () => {
    const { props } = await opened([EXTENSION]);
    props.here = false;
    await waitFor(() => expect(document.querySelector(`[data-extension]`)).toBeNull());
    props.here = true;
    await waitFor(() => expect(document.querySelector(`button`)).not.toBeNull());
    await nextTick();
    expect(document.querySelector(`[data-extension]`)).toBeNull();
});
