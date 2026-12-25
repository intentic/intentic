import { fillScreen } from "./fullScreen";

// What the Android app reads off the page as it gives an element the screen (web/WebHost.kt `fill`).
const marked = (): string | undefined => document.querySelector<HTMLElement>(`[data-wide]`)?.dataset[`wide`];

let full: Element | null = null;
const filled = (element: Element | null): void => {
    full = element;
    document.dispatchEvent(new Event(`fullscreenchange`));
};

beforeEach(() => {
    Object.defineProperty(document, `fullscreenElement`, { configurable: true, get: () => full });
});

afterEach(() => {
    filled(null);
    document.body.replaceChildren();
});

it(`says which way its picture lies from before it asks until it leaves the screen`, async () => {
    const box = document.createElement(`div`);
    document.body.append(box);
    let asked: string | undefined;
    box.requestFullscreen = async () => {
        asked = marked();
        filled(box);
    };
    await fillScreen(box, true);
    expect([asked, marked()]).toEqual([`true`, `true`]);
    filled(null);
    expect(marked()).toBeUndefined();
});

it(`leaves nothing behind where the page may not take the screen`, async () => {
    const box = document.createElement(`div`);
    document.body.append(box);
    box.requestFullscreen = () => Promise.reject(new TypeError(`refused`));
    await expect(fillScreen(box, false)).rejects.toThrow(`refused`);
    expect(marked()).toBeUndefined();
});
