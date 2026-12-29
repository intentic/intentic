import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import type { LocalBrowserBlocker, LocalBrowserHides, LocalBrowserHost } from "../../app/environments/localHost";
import { mounting } from "../../testing/mounting";
import BrowserBlocker from "./BrowserBlocker.vue";

// The shield in the address bar: what its card's switches ask the app for.

const mount = mounting();

// Nothing has a box here, and a card whose anchor has none takes it for gone and closes.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24)));
afterEach(() => jest.restoreAllMocks());

const shieldOver = (state: Partial<LocalBrowserBlocker> = {}, refused = false, hides?: LocalBrowserHides) => {
    const asked: unknown[] = [];
    const place = mount(
        BrowserBlocker,
        {
            host: unstubbed<LocalBrowserHost>(`host`, {
                blocker: async (on, notices, strict) => void asked.push([`all`, on, notices, strict]),
                blockerSite: async (on) => {
                    asked.push([`site`, on]);
                    throw new Error(`That could not be saved.`);
                },
            }),
            url: `https://www.news.example/today`,
            state: { on: true, notices: false, strict: true, here: true, counts: true, ...state },
            stopped: 0,
            refused,
            hides,
            onHide: (how: string) => void asked.push([`hide`, how]),
        },
        { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] },
    );
    const shield = place.querySelector(`button`);
    return {
        asked,
        shield,
        switches: async (): Promise<readonly HTMLElement[]> => {
            shield?.click();
            await waitFor(() => expect(document.querySelector(`[role=dialog] [role=switch]`)).not.toBeNull());
            return [...document.querySelectorAll<HTMLElement>(`[role=dialog] [role=switch]`)];
        },
    };
};

it(`turns this site, the others, the cookie notices and the stricter privacy, each by its own switch, and says what failed`, async () => {
    const { asked, switches } = shieldOver();
    for (const each of await switches()) {
        each.click();
    }
    await waitFor(() =>
        expect(asked).toEqual([
            [`site`, false],
            [`all`, false, false, true],
            [`all`, true, true, true],
            [`all`, true, false, false],
        ]),
    );
    await waitFor(() => expect(document.querySelector(`[role=alert]`)?.textContent).toBe(`That could not be saved.`));
});

it(`tells an app that knows no stricter privacy nothing of it`, async () => {
    const { asked, switches } = shieldOver({ strict: undefined });
    const each = await switches();
    expect(each).toHaveLength(3);
    each[2]?.click();
    await waitFor(() => expect(asked).toEqual([[`all`, true, true, undefined]]));
});

it(`says of a site that asked about cookies that it was told no`, async () => {
    await shieldOver({ refuses: true }, true).switches();
    const said = document.querySelector(`[role=dialog]`)?.textContent;
    expect(said).toContain(`Cookies rejected`);
    expect(said).toContain(`Reject cookies`);
});

it(`promises no more of an app that only hides the notices`, async () => {
    await shieldOver().switches();
    const said = document.querySelector(`[role=dialog]`)?.textContent;
    expect(said).toContain(`Hide cookie notices`);
    expect(said).not.toContain(`Reject`);
});

it(`stays where nothing is kept out anywhere, being the way to have it so again`, async () => {
    const { asked, switches } = shieldOver({ on: false, here: false });
    (await switches())[1]?.click();
    await waitFor(() => expect(asked).toEqual([[`all`, true, false, true]]));
});

it(`lets the person point at what is to go from this site, and has all of that shown again`, async () => {
    const { asked, switches } = shieldOver({}, false, { count: 2 });
    await switches();
    const press = (name: string): void =>
        [...document.querySelectorAll<HTMLElement>(`[role=dialog] button`)].find((one) => one.textContent?.includes(name))?.click();
    expect(document.querySelector(`[role=dialog]`)?.textContent).toContain(`2 hidden by you`);
    press(`Show again`);
    press(`Hide something on this page`);
    expect(asked).toEqual([
        [`hide`, `all`],
        [`hide`, `on`],
    ]);
    await waitFor(() => expect(document.querySelector(`[role=dialog]`)).toBeNull());
});
