import "@intentic/testing/dom";
import { installI18n } from "@intentic/ui/i18n";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, reactive } from "vue";
import CardAhead from "./CardAhead.vue";

let app: App | undefined;
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    app?.unmount();
    jest.useRealTimers();
});

const mount = async (covered: boolean) => {
    const props = reactive({ covered });
    const place = document.createElement(`div`);
    app = createApp({ render: () => h(CardAhead, props) });
    app.use(PrimeVue, { unstyled: true });
    await installI18n(app);
    app.mount(place);
    const after = async (ms: number): Promise<boolean> => {
        jest.advanceTimersByTime(ms);
        await nextTick();
        return place.querySelector(`.ui-anchored`) !== null;
    };
    return { place, props, after };
};

describe(`a card drawn ahead`, () => {
    it(`comes once, a while after the page does, and goes again`, async () => {
        const { props, after } = await mount(true);
        expect([await after(800), await after(200), await after(700)]).toEqual([false, true, false]);
        props.covered = false;
        await nextTick();
        props.covered = true;
        await nextTick();
        expect(await after(1000)).toBe(false);
    });

    it(`has the pressed button with it, whose plate is as dear to draw as the card`, async () => {
        const { place, after } = await mount(true);
        await after(1000);
        expect(place.querySelector(`.ui-picked`)).not.toBeNull();
        await after(700);
        expect(place.childElementCount).toBe(0);
    });

    it(`is never where no page lies over it`, async () => {
        const { props, after } = await mount(false);
        expect(await after(2000)).toBe(false);
        props.covered = true;
        await nextTick();
        expect(await after(1000)).toBe(true);
        props.covered = false;
        await nextTick();
        expect(await after(0)).toBe(false);
    });
});
