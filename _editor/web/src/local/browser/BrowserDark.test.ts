import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import PrimeVue from "primevue/config";
import type { LocalBrowserHost, LocalBrowserLook } from "../../app/environments/localHost";
import { mounting } from "../../testing/mounting";
import BrowserDark from "./BrowserDark.vue";

const mount = mounting();

const moonOver = (look: LocalBrowserLook, url: string) => {
    const darkSite = jest.fn(async (_on: boolean) => undefined);
    const props = { host: unstubbed<LocalBrowserHost>(`host`, { darkSite }), url, look, when: `never`, menu: undefined };
    const place = mount(BrowserDark, props, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] });
    return { darkSite, moon: place.querySelector(`button`) };
};

it.each<[string, LocalBrowserLook, boolean]>([
    [`light`, `off`, true],
    [`made dark here`, `ours`, false],
    [`dark by itself`, `own`, false],
])(`turns a page that is %s the other way at one press`, (_as, look, on) => {
    const { darkSite, moon } = moonOver(look, `https://site.example/`);
    moon?.click();
    expect(darkSite.mock.calls).toEqual([[on]]);
});

it(`is not over a page that is no site's`, () => {
    expect(moonOver(`off`, `about:blank`).moon).toBeNull();
});
