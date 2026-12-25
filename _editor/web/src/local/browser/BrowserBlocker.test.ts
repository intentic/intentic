// The shield in the address bar: what it says of the page in front, and what its card's switches ask the app for.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, reactive } from "vue";
import type { LocalBrowserBlocker, LocalBrowserHost } from "../../app/environments/localHost";
import BrowserBlocker from "./BrowserBlocker.vue";

let app: App | undefined;
// Nothing has a box here, and a card whose anchor has none takes it for gone and closes.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24)));
afterEach(() => {
    app?.unmount();
    jest.restoreAllMocks();
});

const mount = async (given: { state?: Partial<LocalBrowserBlocker>; url?: string | undefined; stopped?: number } = {}) => {
    const asked: unknown[] = [];
    const host = unstubbed<LocalBrowserHost>(`host`, {
        blocker: async (on, notices, strict) => void asked.push([`all`, on, notices, strict]),
        blockerSite: async (on) => {
            asked.push([`site`, on]);
            if (!on) {
                throw new Error(`That could not be saved.`);
            }
        },
    });
    const props = reactive({
        host,
        url: `url` in given ? given.url : `https://www.news.example/today`,
        state: { on: true, notices: false, strict: true, here: true, counts: true, ...given.state },
        stopped: given.stopped ?? 0,
        menu: undefined,
    });
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({ render: () => h(BrowserBlocker, props) });
    app.use(PrimeVue, { unstyled: true });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    await installI18n(app);
    app.mount(place);
    const shield = (): HTMLElement | null => place.querySelector(`button`);
    const card = (): HTMLElement | null => document.querySelector(`[role=dialog]`);
    const open = async (): Promise<HTMLElement> => {
        shield()?.click();
        await waitFor(() => expect(card()).not.toBe(null));
        return card() as HTMLElement;
    };
    const switches = (of: HTMLElement): HTMLElement[] => [...of.querySelectorAll<HTMLElement>(`[role=switch]`)];
    return { asked, shield, open, switches, props };
};

describe(`the shield`, () => {
    it(`says what was kept out of the page, and for a site let through that nothing is`, async () => {
        const page = await mount({ stopped: 3 });
        const card = await page.open();
        expect(card.textContent).toContain(`3 ads and trackers kept out of this page`);
        page.props.stopped = 0;
        await waitFor(() => expect(card.textContent).toContain(`No ads or trackers on this page`));
        page.props.state = { ...page.props.state, here: false };
        await waitFor(() => expect(card.textContent).toContain(`Ads and trackers are let in`));
    });

    it(`says no number where the engine gives none`, async () => {
        const page = await mount({ state: { counts: false } });
        expect((await page.open()).textContent).toContain(`Ads and trackers are kept out`);
    });

    it(`is not there where nothing is kept out, nor over a page that is no site's`, async () => {
        expect((await mount({ state: { on: false, here: false } })).shield()).toBe(null);
        app?.unmount();
        expect((await mount({ url: undefined })).shield()).toBe(null);
    });

    it(`turns this site, the others, the cookie notices and the stricter privacy, each by its own switch, and says what failed`, async () => {
        const page = await mount();
        const card = await page.open();
        const [here, everywhere, notices, strict] = page.switches(card);
        here?.click();
        everywhere?.click();
        notices?.click();
        strict?.click();
        await waitFor(() =>
            expect(page.asked).toEqual([
                [`site`, false],
                [`all`, false, false, true],
                [`all`, true, true, true],
                [`all`, true, false, false],
            ]),
        );
        await waitFor(() => expect(card.querySelector(`[role=alert]`)?.textContent).toBe(`That could not be saved.`));
    });

    it(`has no switch for stricter privacy in an app that knows none, and tells it nothing of it`, async () => {
        const page = await mount({ state: { strict: undefined } });
        const switches = page.switches(await page.open());
        expect(switches).toHaveLength(3);
        switches[2]?.click();
        await waitFor(() => expect(page.asked).toEqual([[`all`, true, true, undefined]]));
    });
});
