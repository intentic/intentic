// The light is where it belongs by the time it is seen: what arrives on a screen still under the picture of the one being
// left moves it at once. On a screen in sight it stays up where it is until what arrived has settled.
import "@intentic/testing/dom";
import { isOpening, turn } from "@intentic/ui/motion";
import { type App, createApp, h } from "vue";
import DuskLight from "./DuskLight.vue";

const PAGE = { left: 0, top: 0, right: 1000, bottom: 760, width: 1000, height: 760 };
// Over the right half of the picture.
const PLATE = { left: 480, top: 0, right: 1000, bottom: 760, width: 520, height: 760 };

const after = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
let app: App;
let host: HTMLElement;
const litAt = (): string => host.querySelector<HTMLElement>(`.board-light`)!.style.getPropertyValue(`--light-x`);
const plate = (): HTMLElement => Object.assign(document.createElement(`div`), { className: `plate` });
const shows = async (): Promise<void> => {
    host = document.body.appendChild(document.createElement(`div`));
    app = createApp({
        render: () => h(`div`, [h(DuskLight, { plates: `.plate, .first` }), h(`div`, { class: `first` }), h(`div`, { class: `later` })]),
    });
    app.mount(host);
    await after();
};
const arrives = async (): Promise<void> => {
    host.querySelector(`.later`)!.append(plate());
    await after(20);
};

beforeEach(() => {
    jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(function (this: Element) {
        const box = this.className === `plate` ? PLATE : this.className === `first` ? { ...PAGE, right: 0, width: 0 } : PAGE;
        return { ...box, x: box.left, y: box.top, toJSON: () => `` };
    });
});
afterEach(() => {
    app.unmount();
    host.remove();
    jest.restoreAllMocks();
    Reflect.deleteProperty(document, `startViewTransition`);
});

it(`moves at once for what arrives before the screen is seen`, async () => {
    const finished = Promise.withResolvers<void>();
    let change = (): Promise<void> => Promise.resolve();
    Object.assign(document, {
        startViewTransition: (update: () => Promise<void>) => {
            change = update;
            return {
                ready: new Promise(() => undefined),
                finished: finished.promise,
                updateCallbackDone: new Promise(() => undefined),
                skipTransition: finished.resolve,
            };
        },
    });
    void turn(shows);
    await change();
    const alone = litAt();
    await arrives();
    expect([isOpening(), litAt() === alone, Number.parseFloat(litAt()) < PLATE.left]).toEqual([true, false, true]);
    finished.resolve();
    await after();
});

it(`stays where it is for what arrives on a screen in sight`, async () => {
    await shows();
    const alone = litAt();
    await arrives();
    expect([isOpening(), alone === ``, litAt()]).toEqual([false, false, alone]);
});
