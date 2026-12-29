import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { defineComponent, h, ref } from "vue";
import type { LocalBrowserHost, LocalBrowserTranslate, LocalBrowserTranslation } from "../../../app/environments/localHost";
import { mounting } from "../../../testing/mounting";
import BrowserTranslate from "./BrowserTranslate.vue";

const mount = mounting();

// Nothing has a box here, and a card whose anchor has none takes it for gone and closes.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24)));
afterEach(() => jest.restoreAllMocks());

type Page = NonNullable<LocalBrowserTranslation[`page`]>;
const GERMAN: Page = { from: `de`, read: false, on: false, offered: true, can: true, fetch: 26_700_000, came: null, failed: null };

const over = (page: Partial<Page> | null, state: Partial<LocalBrowserTranslation> = {}) => {
    const acts: LocalBrowserTranslate[] = [];
    const host = unstubbed<LocalBrowserHost>(`host`, {
        translation: async () => ({ from: [`de`, `en`, `fr`], to: [`de`, `en`, `pl`] }),
        translate: async (act) => void acts.push(act),
        onTranslate: () => () => undefined,
    });
    const its = ref<{ open: () => void; isListed: boolean }>();
    const told = { page: page === null ? null : { ...GERMAN, ...page }, to: `en`, choices: {}, kept: 0, ...state };
    const Shown = defineComponent(() => () => h(BrowserTranslate, { ref: its, host, tab: 7, state: told, menu: document.body }));
    const place = mount(Shown, {}, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] });
    return { acts, its, sign: place.querySelector(`button`) };
};
const words = (): string => document.body.textContent ?? ``;
const press = (label: string): void =>
    [...document.querySelectorAll<HTMLElement>(`[role=dialog] button, [role=dialog] [role=radio]`)]
        .find((one) => one.textContent?.includes(label))
        ?.click();

it(`says what comes, from whom and how much before anything is fetched`, async () => {
    const { acts, sign } = over({});
    expect(sign?.getAttribute(`aria-label`)).toBe(`Translate into English`);
    sign?.click();
    await waitFor(() => expect(words()).toContain(`Needs 25 MB from Mozilla, once. The page's text stays on this computer.`));
    expect(acts).toEqual([]);
    document.querySelector<HTMLElement>(`[role=switch]`)?.click();
    await waitFor(() => expect(acts).toEqual([{ does: `on`, id: 7 }]));
});

it.each<[string, Partial<Page>, string, LocalBrowserTranslate]>([
    [`translates at one press what it has the files for`, { fetch: 0 }, `Translate into English`, { does: `on`, id: 7 }],
    [`shows the original at the next`, { fetch: 0, on: true, offered: false }, `Show the original`, { does: `off`, id: 7 }],
    [`ends what is on its way`, { on: true, offered: false, came: 4 }, `Show the original`, { does: `off`, id: 7 }],
])(`%s`, async (_what, page, label, act) => {
    const { acts, sign } = over(page);
    expect(sign?.getAttribute(`aria-label`)).toBe(label);
    sign?.click();
    await waitFor(() => expect(acts).toEqual([act]));
});

it.each<[string, Partial<Page> | null]>([
    [`no site's`, null],
    [`in a language they read`, { read: true, offered: false }],
    [`of a language it was told never to translate`, { offered: false }],
])(`has no sign over a page that is %s`, (_what, page) => {
    expect(over(page).sign).toBeNull();
});

it(`shows from the menu what was said of a language, wherever the reader is, and lets them change it`, async () => {
    const { acts, its, sign } = over(null, { choices: { fr: `never` }, kept: 71_400_000 });
    expect(sign).toBeNull();
    expect(its.value?.isListed).toBe(true);
    its.value?.open();
    await waitFor(() => expect(words()).toContain(`Pages in French`));
    expect(words()).toContain(`68 MB kept on this computer`);
    expect(words()).not.toContain(`Translate this page`);
    press(`Always`);
    press(`Remove`);
    await waitFor(() => expect(acts).toEqual([{ does: `choose`, language: `fr`, choice: `always` }, { does: `forget` }]));
});

it(`is in no menu where there is nothing to say or to change`, () => {
    expect(over(null).its.value?.isListed).toBe(false);
});

it(`says that the download did not finish, and leaves the switch to try again`, async () => {
    const { sign } = over({ failed: `network` });
    sign?.click();
    await waitFor(() => expect(document.querySelector(`[role=alert]`)?.textContent).toBe(`The download from Mozilla did not finish.`));
});

it(`goes on with a long page at a press`, async () => {
    const { acts, sign } = over({ on: true, offered: false, fetch: 26_700_000, failed: `long` });
    sign?.click();
    await waitFor(() => expect(words()).toContain(`This page is very long`));
    expect(document.querySelector(`[role=alert]`)).toBeNull();
    press(`Translate the rest`);
    await waitFor(() => expect(acts.at(-1)).toEqual({ does: `on`, id: 7 }));
});
