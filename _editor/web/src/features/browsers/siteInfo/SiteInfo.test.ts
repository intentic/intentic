import "@intentic/testing/dom";
import { type App, computed, ref } from "vue";
import PrimeVue from "primevue/config";
import { mounting } from "../../../testing/mounting";
import SiteInfo from "./SiteInfo.vue";
import type { SiteInfoTools } from "./useSiteInfo";

// What the padlock's card says of the page in front.

const mount = mounting();
const plugins = { plugins: [(app: App) => app.use(PrimeVue, { unstyled: true })] };

const said = (of: { secure: boolean; dangerous?: boolean }): string => {
    const tools = {
        open: ref(true),
        anchor: ref(document.body),
        origin: computed(() => `https://shop.test`),
        site: ref(undefined),
        error: ref(undefined),
    } as unknown as SiteInfoTools;
    mount(SiteInfo, { tools, ...of }, plugins);
    return document.body.textContent ?? ``;
};

it(`never calls a site that does harm secure, however its page travels`, () => {
    const text = said({ secure: true, dangerous: true });
    expect(text).toContain(`Dangerous site`);
    expect(text).not.toContain(`Connection is secure`);
});

it(`says how the page of any other site travels`, () => {
    expect(said({ secure: true })).toContain(`Connection is secure`);
});
