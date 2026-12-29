import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import PrimeVue from "primevue/config";
import { nextTick, shallowReactive } from "vue";
import type { LocalBrowserHost, LocalBrowserState, LocalBrowserTab } from "../../../app/environments/localHost";
import { mounting } from "../../../testing/mounting";
import type { OpenFace } from "../opener/openThings";
import BrowserStage from "./BrowserStage.vue";
import type { Joining } from "./useTabCarry";

// What is about to stand beside what is in front is shown there first, by its mark and its name, and is gone once it is let go.

const mount = mounting();

const NEWS: LocalBrowserTab = { id: 1, url: `https://news.test/`, title: `News`, loading: false, back: false, forward: false };
const newsFace: OpenFace = { label: `News`, icon: `globe` };

const held = async (face: OpenFace, { seesThrough = false } = {}) => {
    const state: LocalBrowserState = { tabs: [NEWS], active: 1, laid: [1], closed: [] };
    const joining: Joining = { id: 2, face, by: 1, byFace: newsFace, side: `right` };
    const props = shallowReactive<Record<string, unknown> & { joining: Joining | undefined }>({
        host: unstubbed<LocalBrowserHost>(`host`, { seesThrough, place: async () => undefined, picture: async () => undefined, onDialogs: () => () => {} }),
        state,
        roster: undefined,
        act: async () => undefined,
        carried: undefined,
        joining,
        aimed: undefined,
        bar: { bar: 40, folded: false },
    });
    const stage = mount(BrowserStage, props, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] });
    await nextTick();
    const shown = () => stage.querySelector<HTMLElement>(`.split-landing`);
    const letGo = async (): Promise<void> => {
        props.joining = undefined;
        await nextTick();
    };
    return { shown, letGo };
};

it.each<[string, OpenFace, string]>([
    [`an app by its own mark`, { label: `GIMP`, icon: `box`, app: { color: `#5c5543` } }, `G`],
    [`a site by its icon`, { label: `Docs`, icon: `globe`, favicon: `data:image/png;base64,AA==` }, `data:image/png;base64,AA==`],
    [`a site with none by its first letter`, { label: `Wiki`, icon: `globe` }, `W`],
    [
        `a sandbox by its logo`,
        { label: `Shop`, icon: `box`, place: { name: `Shop`, image: `data:image/png;base64,BB==` } },
        `data:image/png;base64,BB==`,
    ],
])(`shows %s, with its name, where it is about to stand`, async (_what, face, mark) => {
    const { shown } = await held(face);
    const drawn = shown()?.querySelector(`[aria-hidden="true"]`);
    expect([
        drawn?.querySelector(`img`)?.getAttribute(`src`) ?? drawn?.textContent?.trim(),
        shown()?.querySelector(`.landing-name`)?.textContent,
    ]).toEqual([mark, face.label]);
});

// A hole in the page with something fading in it is an empty plate for as long as that takes.
it(`goes at once over a page that is cut out under it, and fades over one it is seen through to`, async () => {
    const cut = await held(newsFace);
    await cut.letGo();
    // What is kept there until the page is back is marked as leaving.
    expect(cut.shown()?.matches(`:not([data-leaving])`) ?? false).toBe(false);
    const through = await held(newsFace, { seesThrough: true });
    await through.letGo();
    expect(through.shown()?.classList.contains(`landing-leave-active`)).toBe(true);
});

// Something opened from the + over a program's window: that window's picture was up under the list, and stayed in the place
// of whatever came next. Under the next window nobody saw it; with both closed it stood over the new tab (jurek, 2026-12-29).
it(`puts a window's picture away with its tab, whatever has the place then`, async () => {
    jest.useFakeTimers();
    const box = jest.spyOn(Element.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 1000, 600));
    const [drawing, draws] = [globalThis.createImageBitmap, jest.spyOn(HTMLCanvasElement.prototype, `getContext`).mockReturnValue(null)];
    globalThis.createImageBitmap = async () => ({ width: 1000, height: 600, close: () => {} });
    const program = (id: number, title: string): LocalBrowserTab => ({ ...NEWS, id, url: `intentic-window:${id}`, title, program: `app` });
    const [steam, discord] = [program(1, `Steam`), program(2, `Discord`)];
    const props = shallowReactive<Record<string, unknown> & { state: LocalBrowserState }>({
        host: unstubbed<LocalBrowserHost>(`host`, {
            seesThrough: true,
            place: async () => undefined,
            picture: async () => new Blob([`a window`]),
            dialogs: async () => new Blob([`its dialog`]),
            onDialogs: () => () => {},
        }),
        state: { tabs: [steam], active: 1, laid: [], closed: [] },
        roster: undefined,
        act: async () => undefined,
        carried: undefined,
        joining: undefined,
        aimed: undefined,
        bar: { bar: 40, folded: false },
    });
    const stage = mount(BrowserStage, props, { plugins: [(app) => app.use(PrimeVue, { unstyled: true })] });
    // The browser's own page is nothing that hangs over it.
    stage.id = `app`;
    const menu = document.createElement(`div`);
    const pictures = () => [...stage.querySelectorAll(`canvas`)].filter((canvas) => !canvas.hidden).length;
    const settled = async (): Promise<number> => {
        await jest.advanceTimersByTimeAsync(400);
        return pictures();
    };
    try {
        await settled();
        document.body.append(menu);
        // Of the window, and of what stands over that.
        expect(await settled()).toBe(2);
        // Picked there, the other one's tab comes to the front as the list goes.
        props.state = { tabs: [steam, discord], active: 2, laid: [], closed: [] };
        menu.remove();
        expect(await settled()).toBe(0);
    } finally {
        menu.remove();
        jest.useRealTimers();
        box.mockRestore();
        draws.mockRestore();
        globalThis.createImageBitmap = drawing;
    }
});
