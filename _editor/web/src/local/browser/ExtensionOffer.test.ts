// The row that adds a store's extension: read out at once where the store's own button was pressed, and again at the next
// press where it could not be.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, reactive } from "vue";
import type { LocalBrowserExtension, LocalBrowserHost } from "../../app/environments/localHost";
import ExtensionOffer from "./ExtensionOffer.vue";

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

let app: App | undefined;
afterEach(() => app?.unmount());

const mount = async (asked: boolean, answers: (() => Promise<LocalBrowserExtension>)[] = []) => {
    const did: string[] = [];
    const host = unstubbed<LocalBrowserHost>(`host`, {
        offerExtension: async (store, id) => {
            did.push(`offer ${store} ${id}`);
            return await (answers.shift() ?? (async () => EXTENSION))();
        },
        addExtension: async (_, id, version) => void did.push(`add ${id} ${version}`),
    });
    const props = reactive({ host, extension: { store: `chrome` as const, id: ID }, asked, onDone: () => void did.push(`done`) });
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({ render: () => h(ExtensionOffer, props) });
    app.use(PrimeVue, { unstyled: true });
    app.component(`Icon`, IconStub);
    await installI18n(app);
    app.mount(place);
    const press = (label: string): void => [...place.querySelectorAll(`button`)].find((one) => one.textContent?.includes(label))?.click();
    return { did, place, press, props };
};

describe(`adding a store's extension`, () => {
    it(`reads it out at the store's own button, and adds what was shown at the press here`, async () => {
        const row = await mount(true);
        await waitFor(() => expect(row.place.textContent).toContain(`Quiet Pages`));
        row.press(`Add to browser`);
        await waitFor(() => expect(row.did).toEqual([`offer chrome ${ID}`, `add ${ID} 1.2`, `done`]));
    });

    it(`waits for a press of its own beside a page with no button that works`, async () => {
        const row = await mount(false);
        expect(row.did).toEqual([]);
        row.press(`Add to browser`);
        await waitFor(() => expect(row.place.textContent).toContain(`Quiet Pages`));
    });

    it(`says why it could not be read, goes at Cancel, and reads it again at the store's next press`, async () => {
        const row = await mount(true, [() => Promise.reject(new Error(`The store could not be reached.`))]);
        await waitFor(() => expect(row.place.querySelector(`[role=alert]`)?.textContent).toBe(`The store could not be reached.`));
        row.press(`Cancel`);
        expect(row.did.at(-1)).toBe(`done`);
        row.props.extension = { store: `chrome`, id: ID };
        await waitFor(() => expect(row.place.textContent).toContain(`Quiet Pages`));
        expect(row.place.querySelector(`[role=alert]`)).toBe(null);
    });
});
