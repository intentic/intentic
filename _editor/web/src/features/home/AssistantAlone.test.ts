// The page Intentic OS has on its desktop: whose assistant is in it, when it says it is there, and which keys it hands on.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { installI18n } from "@intentic/ui/i18n";
import { type App, createApp, defineComponent, h, nextTick, ref, shallowRef } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { RoomTold, RoomWord } from "../../app/environments/presence/assistantRoom";
import { sandboxSummary } from "../../testing/sandboxSummary";

const words: RoomWord[] = [];
let tell: (told: RoomTold) => void = () => {};
const room = await import(`../../app/environments/presence/assistantRoom`);
jest.doMock(`../../app/environments/presence/assistantRoom`, () => ({
    ...room,
    announceRoom: (word: RoomWord) => words.push(word),
    onRoom: (told: (told: RoomTold) => void) => {
        tell = told;
        return () => (tell = () => {});
    },
}));
jest.doMock(`./MasterHomeView.vue`, () => ({ default: defineComponent({ render: () => h(`textarea`, { "data-home": `` }) }) }));
const sandboxes = ref<SandboxSummary[]>([]);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes }) }));
const focusComposer = jest.fn();
jest.doMock(`../../models/conversations/tabs/useChat-tabs`, () => ({ focusComposer }));
const homeConversation = shallowRef<{ draft: { value: string } }>();
jest.doMock(`../../models/home/homeChat`, () => ({ homeConversation }));
const { desktopAssistant } = await import(`../../models/home/desktopAssistant`);
const { default: AssistantAlone } = await import(`./AssistantAlone.vue`);

const ran = (id: string): SandboxSummary => sandboxSummary({ id, name: id, lastSeenAt: `2026-12-27T00:00:00.000Z` });

let app: App | undefined;
const settled = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};
const mount = async (id = `own`) => {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/s/:sandbox/floating/assistant`, component: defineComponent({ render: () => null }) }],
    });
    await router.push(`/s/${id}/floating/assistant`);
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp(AssistantAlone);
    installI18n(app);
    app.use(router).mount(place);
    await settled();
    return { place, at: () => router.currentRoute.value.path, field: () => place.querySelector<HTMLTextAreaElement>(`[data-home]`) };
};
const press = (field: HTMLTextAreaElement | null, key: string, more: KeyboardEventInit = {}): boolean =>
    field?.dispatchEvent(new KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true, ...more })) ?? false;

beforeEach(() => {
    words.length = 0;
    focusComposer.mockClear();
    sandboxes.value = [ran(`own`), ran(`work`)];
    homeConversation.value = { draft: ref(``) };
    desktopAssistant.value = undefined;
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
});

it(`is with the sandbox this PC came with, and says that it is there`, async () => {
    const { at, field } = await mount();
    expect([at(), field() === null, words]).toEqual([`/s/own/floating/assistant`, false, [{ is: `here` }]]);
});

it(`goes to the one that was picked, and shows nothing of the first on the way there`, async () => {
    desktopAssistant.value = `work`;
    sandboxes.value = [];
    const { at, field } = await mount();
    expect([at(), field()]).toEqual([`/s/own/floating/assistant`, null]);
    sandboxes.value = [ran(`own`), ran(`work`)];
    await settled();
    expect([at(), field() === null]).toEqual([`/s/work/floating/assistant`, false]);
});

it(`stays with this PC's own where the picked one is gone`, async () => {
    desktopAssistant.value = `deleted`;
    const { at, field } = await mount();
    expect([at(), field() === null]).toEqual([`/s/own/floating/assistant`, false]);
});

it(`says what could be the name of an app, and lets go of it once that was opened`, async () => {
    await mount();
    const open = homeConversation.value;
    if (open === undefined) {
        throw new Error(`no conversation`);
    }
    open.draft.value = ` disc`;
    await nextTick();
    tell({ is: `took` });
    await nextTick();
    expect([open.draft.value, words.filter(({ is }) => is === `typed`)]).toEqual([
        ``,
        [
            { is: `typed`, text: `disc` },
            { is: `typed`, text: `` },
        ],
    ]);
    tell({ is: `keys` });
    expect(focusComposer).toHaveBeenCalledTimes(1);
});

it(`draws its own part of the picture the strip draws the rest of`, async () => {
    const { place } = await mount();
    tell({ is: `stands`, x: 300, y: 143, width: 1280, height: 760 });
    await nextTick();
    const { left, top, width, height } = place.querySelector<HTMLElement>(`.os-desktop-part`)?.style ?? {};
    expect([left, top, width, height]).toEqual([`-300px`, `-143px`, `1280px`, `760px`]);
});

it(`hands on the arrow down at the end of what is written, and Escape`, async () => {
    const { field } = await mount();
    const written = field();
    words.length = 0;
    press(written, `ArrowDown`, { shiftKey: true });
    written?.addEventListener(`keydown`, (event) => event.preventDefault(), { once: true });
    press(written, `ArrowDown`);
    if (written !== null) {
        written.value = `two\nlines`;
    }
    press(written, `ArrowDown`);
    expect(words).toEqual([]);
    if (written !== null) {
        written.value = `disc`;
        written.setSelectionRange(4, 4);
    }
    expect(press(written, `ArrowDown`)).toBe(false);
    press(written, `Escape`);
    expect(words).toEqual([{ is: `down` }, { is: `away` }]);
});
