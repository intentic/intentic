import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import PrimeVue from "primevue/config";
import { nextTick, ref, shallowReactive } from "vue";
import type { LocalBrowserHost, LocalBrowserState, LocalBrowserTab } from "../../../app/environments/localHost";
import type { HistoryOverlay } from "../../../features/browsers/history/historyOverlay";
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
        host: unstubbed<LocalBrowserHost>(`host`, { seesThrough, place: async () => undefined, picture: async () => undefined }),
        state,
        // SAFETY: closed, and nothing of it is asked for but that.
        library: { shown: ref(false) } as unknown as HistoryOverlay,
        roster: undefined,
        act: async () => undefined,
        carried: undefined,
        joining,
        aimed: undefined,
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
