// The moon in the address bar: one press turns the page, and its card says how the page looks and what others do.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, reactive } from "vue";
import type { LocalBrowserDark, LocalBrowserHost, LocalBrowserLook } from "../../app/environments/localHost";
import BrowserDark from "./BrowserDark.vue";

let app: App | undefined;
// Nothing has a box here, and a card whose anchor has none takes it for gone and closes.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24)));
afterEach(() => {
    app?.unmount();
    jest.restoreAllMocks();
});

const mount = async (look: LocalBrowserLook | undefined, url: string | undefined = `https://site.example/`) => {
    const asked: unknown[] = [];
    const props = reactive({
        host: unstubbed<LocalBrowserHost>(`host`, {
            dark: async (when) => void asked.push([`all`, when]),
            darkSite: async (on) => void asked.push([`site`, on]),
        }),
        url,
        look: look as LocalBrowserLook | undefined,
        when: `never` as LocalBrowserDark,
        menu: undefined,
    });
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({ render: () => h(BrowserDark, props) });
    app.use(PrimeVue, { unstyled: true });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    await installI18n(app);
    app.mount(place);
    const card = (): HTMLElement | null => document.querySelector(`[role=dialog]`);
    return { asked, props, card, moon: () => place.querySelector(`button`) };
};

describe(`the moon`, () => {
    it(`turns a light page at once, and opens its card with it`, async () => {
        const page = await mount(`off`);
        expect(page.moon()?.getAttribute(`aria-pressed`)).toBe(`false`);
        page.moon()?.click();
        expect(page.asked).toEqual([[`site`, true]]);
        await waitFor(() => expect(page.card()?.textContent).toContain(`Shown as it was made`));
        page.props.look = `ours`;
        await waitFor(() => expect(page.card()?.textContent).toContain(`Light by itself, shown in the dark`));
        expect(page.moon()?.getAttribute(`aria-pressed`)).toBe(`true`);
    });

    it(`turns back a page made dark here, and one dark by itself`, async () => {
        for (const look of [`ours`, `own`] as const) {
            const page = await mount(look);
            page.moon()?.click();
            expect(page.asked).toEqual([[`site`, false]]);
            app?.unmount();
        }
    });

    it(`says for every other site when it is dark`, async () => {
        const page = await mount(`off`);
        page.moon()?.click();
        await waitFor(() => expect(page.card()).not.toBe(null));
        const choice = [...(page.card()?.querySelectorAll<HTMLElement>(`[role=radio], button`) ?? [])].find((one) => one.textContent?.trim() === `With Intentic`);
        choice?.click();
        expect(page.asked).toEqual([[`site`, true], [`all`, `app`]]);
    });

    it(`is not over a page that is no site's`, async () => {
        const page = await mount(undefined, `about:blank`);
        expect(page.moon()).toBe(null);
    });
});
