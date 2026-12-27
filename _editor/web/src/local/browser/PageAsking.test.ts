import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import type { App } from "vue";
import type { LocalBrowserAsking, LocalBrowserHost } from "../../app/environments/localHost";
import { mounting } from "../../testing/mounting";
import PageAsking from "./PageAsking.vue";
import PageSharing from "./PageSharing.vue";

// The row a page's ask is answered in, and the one that says what came of it for the screen.

const mount = mounting();
const plugins = { plugins: [(app: App) => app.use(PrimeVue, { unstyled: true })] };
const buttons = (place: HTMLElement): (string | undefined)[] => [...place.querySelectorAll(`button`)].map((one) => one.textContent?.trim());
const press = (place: HTMLElement, label: string): void =>
    [...place.querySelectorAll(`button`)].find((one) => one.textContent?.trim() === label)?.click();

const asked = (permissions: LocalBrowserAsking[`permissions`]) => {
    const answer = jest.fn<LocalBrowserHost[`answer`]>(async () => undefined);
    const place = mount(PageAsking, { host: { answer }, asking: { id: 4, site: `https://meet.test`, permissions } }, plugins);
    return { answer, place };
};

it(`lets a site see the screen this once, and offers no more`, async () => {
    const { answer, place } = asked([`screen`]);
    expect(place.textContent).toContain(`See your screen`);
    expect(buttons(place)).toEqual([`Block`, `Allow`]);
    press(place, `Allow`);
    await waitFor(() => expect(answer).toHaveBeenCalledWith(4, `once`));
});

it(`keeps a yes to anything else, or gives it for this visit`, async () => {
    const { answer, place } = asked([`camera`]);
    expect(buttons(place)).toEqual([`Block`, `This time`, `Allow`]);
    press(place, `Allow`);
    await waitFor(() => expect(answer).toHaveBeenCalledWith(4, `allow`));
});

it(`says who sees the screen, and ends it`, async () => {
    const stopSharing = jest.fn<LocalBrowserHost[`stopSharing`]>(async () => undefined);
    const place = mount(PageSharing, { host: { stopSharing }, sharing: { tab: 7, site: `https://meet.test` } }, plugins);
    expect(place.textContent).toContain(`meet.test sees your screen`);
    press(place, `Stop`);
    await waitFor(() => expect(stopSharing).toHaveBeenCalledWith(7));
});
