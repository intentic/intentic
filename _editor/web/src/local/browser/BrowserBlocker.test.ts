import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import type { LocalBrowserBlocker, LocalBrowserHost } from "../../app/environments/localHost";
import { mounting } from "../../testing/mounting";
import BrowserBlocker from "./BrowserBlocker.vue";

// The shield in the address bar: what its card's switches ask the app for.

const mount = mounting();

// Nothing has a box here, and a card whose anchor has none takes it for gone and closes.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24)));
afterEach(() => jest.restoreAllMocks());

const shieldOver = (state: Partial<LocalBrowserBlocker> = {}, url: string | undefined = `https://www.news.example/today`) => {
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
            url,
            state: { on: true, notices: false, strict: true, here: true, counts: true, ...state },
            stopped: 0,
            menu: undefined,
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

it(`is not there where nothing is kept out`, () => {
    expect(shieldOver({ on: false, here: false }).shield).toBeNull();
});
