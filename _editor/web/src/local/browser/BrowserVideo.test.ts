import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { defineComponent, h, onMounted, ref } from "vue";
import type { LocalBrowserH264 } from "../../app/environments/localHost";
import { mounting } from "../../testing/mounting";
import BrowserVideo from "./BrowserVideo.vue";

const mount = mounting();

// Nothing has a box here, and a card whose anchor has none takes it for gone and closes.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24)));
afterEach(() => jest.restoreAllMocks());

const card = (video: LocalBrowserH264) => {
    const h264 = jest.fn(async (_on: boolean) => undefined);
    const restart = jest.fn(async (_now: boolean) => undefined);
    const host = { h264, restart, h264Licence: async () => `the terms` };
    const Opened = defineComponent(() => {
        const its = ref<{ open: () => void }>();
        onMounted(() => its.value?.open());
        return () => h(BrowserVideo, { ref: its, host, video, menu: document.body });
    });
    mount(Opened, {}, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] });
    return { h264, restart };
};
const words = (): string => document.body.textContent ?? ``;
const press = (label: string): void => [...document.querySelectorAll(`button`)].find((one) => one.textContent?.includes(label))?.click();

// What Cisco asks for to pay the licence: whose it is, its terms, and a way to turn it off.
it(`says whose it is, shows the terms and turns it off`, async () => {
    const { h264 } = card({ on: true, comes: false, restart: false });
    await waitFor(() => expect(words()).toContain(`OpenH264 Video Codec provided by Cisco Systems, Inc.`));
    expect(words()).not.toContain(`Restart browser`);
    press(`Licence`);
    await waitFor(() => expect(words()).toContain(`the terms`));
    document.querySelector<HTMLElement>(`[role=switch]`)?.click();
    await waitFor(() => expect(h264.mock.calls).toEqual([[false]]));
});

it(`offers the restart it takes to hold`, async () => {
    const { restart } = card({ on: false, comes: false, restart: true });
    await waitFor(() => expect(words()).toContain(`Restart browser`));
    press(`Restart browser`);
    await waitFor(() => expect(restart.mock.calls).toEqual([[true]]));
});
