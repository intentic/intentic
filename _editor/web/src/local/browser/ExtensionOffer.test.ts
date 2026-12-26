import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { reactive } from "vue";
import type { LocalBrowserExtension, LocalBrowserHost } from "../../app/environments/localHost";
import { mounting } from "../../testing/mounting";
import ExtensionOffer from "./ExtensionOffer.vue";

// The row that adds a store's extension: what it reaches is read out before it is added, and what is added is what was
// read out.

const ID = `ddkjiahejlhfcafbddmgiahcphecmpfh`;
const EXTENSION: LocalBrowserExtension = {
    id: ID,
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

const offered = (asked: boolean, offerExtension = jest.fn(async () => EXTENSION)) => {
    const did: string[] = [];
    const host = unstubbed<LocalBrowserHost>(`host`, {
        offerExtension,
        addExtension: async (_, id, version) => void did.push(`add ${id} ${version}`),
    });
    const props = reactive({ host, extension: { store: `chrome` as const, id: ID }, asked, onDone: () => void did.push(`done`) });
    const place = mount(ExtensionOffer, props, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] });
    const press = (label: string): void => [...place.querySelectorAll(`button`)].find((one) => one.textContent?.includes(label))?.click();
    const isRead = (): Promise<void> => waitFor(() => expect(place.textContent).toContain(`Quiet Pages`));
    return { did, place, press, props, offerExtension, isRead };
};

it.each([
    [`at the store's own button`, true],
    [`at a press here, beside a page with no button that works`, false],
])(`reads an extension out %s, and adds the version it showed at the next press`, async (_where, asked) => {
    const row = offered(asked);
    expect(row.offerExtension).toHaveBeenCalledTimes(asked ? 1 : 0);
    if (!asked) {
        row.press(`Add to browser`);
    }
    await row.isRead();
    expect(row.did).toEqual([]);
    row.press(`Add to browser`);
    await waitFor(() => expect(row.did).toEqual([`add ${ID} 1.2`, `done`]));
});

it(`says why it could not be read, and reads it again at the store's next press`, async () => {
    const row = offered(true, jest.fn(async () => EXTENSION).mockRejectedValueOnce(new Error(`The store could not be reached.`)));
    await waitFor(() => expect(row.place.querySelector(`[role=alert]`)?.textContent).toBe(`The store could not be reached.`));
    row.props.extension = { store: `chrome`, id: ID };
    await row.isRead();
    expect(row.place.querySelector(`[role=alert]`)).toBeNull();
});
