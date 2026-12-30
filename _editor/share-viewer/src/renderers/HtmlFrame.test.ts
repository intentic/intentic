import { type App, createApp, nextTick } from "vue";
import HtmlFrame from "./HtmlFrame.vue";

let app: App | undefined;

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

// A site's pages load the same scripts, so each page needs a window none of them has run in.
it(`draws another page of the site in a new frame when the one on screen asks for it, and nothing else`, async () => {
    const files = [`index.html`, `two.html`, `app.js`].map((path) => ({ path, type: path.endsWith(`.js`) ? `text/javascript` : `text/html`, bytes: new Uint8Array() }));
    const element = document.body.appendChild(document.createElement(`div`));
    app = createApp(HtmlFrame, { entry: `index.html`, files });
    app.mount(element);
    const frameOf = (): HTMLIFrameElement => {
        const frame = element.querySelector(`iframe`);
        if (frame === null) {
            throw new Error(`no frame`);
        }
        return frame;
    };
    // The page the frame on screen is handed once it has loaded, however often it loads.
    const handed = (): unknown[] => {
        const entries: unknown[] = [];
        const { contentWindow } = frameOf();
        Object.defineProperty(contentWindow, `postMessage`, { configurable: true, value: (render: { readonly entry: string }) => void entries.push(render.entry) });
        frameOf().dispatchEvent(new Event(`load`));
        frameOf().dispatchEvent(new Event(`load`));
        return entries;
    };
    const ask = async (openPage: string, source: Window | null): Promise<void> => {
        window.dispatchEvent(new MessageEvent(`message`, { data: { openPage }, source }));
        await nextTick();
    };
    expect(handed()).toEqual([`index.html`]);
    const first = frameOf();
    const address = window.location.href;
    await ask(`two.html`, window);
    await ask(`app.js`, first.contentWindow);
    await ask(`gone.html`, first.contentWindow);
    expect(frameOf()).toBe(first);
    await ask(`two.html#low`, first.contentWindow);
    expect(frameOf()).not.toBe(first);
    expect(handed()).toEqual([`two.html#low`]);
    expect(window.location.href).toBe(address);
    window.dispatchEvent(new PopStateEvent(`popstate`, { state: null }));
    await nextTick();
    expect(handed()).toEqual([`index.html`]);
});
