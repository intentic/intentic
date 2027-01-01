import "@intentic/testing/dom";
import { defineComponent, h, nextTick, ref } from "vue";
import * as actualUi from "@intentic/ui";
import { CHAT_SURFACE } from "../../../../models/conversations/tools/chatToolSurface";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import { type ChatShot, shotKey } from "./shots";

// The kit's box is stood in by one that draws its slot while open. Snapshotted first: a namespace is a live binding.
const realUi = { ...actualUi };
jest.doMock("@intentic/ui", () => ({
    ...realUi,
    Modal: defineComponent({
        props: { open: Boolean },
        emits: [`update:open`, `show`],
        setup:
            (props, { slots }) =>
            () =>
                props.open ? h(`div`, slots[`default`]?.()) : null,
    }),
}));

// What the caches answer per path; a path they don't hold is gone. Originals arrive only once a case says so.
const files = new Map<string, string>();
const originals = new Map<string, string>();
const viewAsks = new Set<string>();
const downloads: string[] = [];
jest.doMock("../../../../models/workspace/home/thumbnails", () => ({
    picture: (_agent: string | undefined, path: string, size: string) => {
        if (size === `original`) {
            return originals.has(path) ? { url: originals.get(path) } : undefined;
        }
        if (size === `view`) {
            viewAsks.add(path);
        }
        return { url: files.get(path) };
    },
    downloadOriginal: async (_agent: string | undefined, path: string) => {
        downloads.push(path);
    },
}));

const { default: ChatShotViewer } = await import("./ChatShotViewer.vue");
const { checkoutPictures } = await import("./checkoutPictures");

const shotAt = (turnId: number, name: string): ChatShot => ({ key: shotKey(name, `${name}.png`), path: `${name}.png`, toolId: name, turnId });
// Two turns: two pictures from the first prompt, one from the second.
const SHOTS = [shotAt(1, `before`), shotAt(1, `after`), shotAt(7, `dark`)] as const;
const PROMPTS = new Map([
    [1, `Fix the header`],
    [7, `Now the dark theme`],
]);

const mount = mounting();
const openFile = jest.fn<(path: string) => void>();
const open = ref(true);
const viewer = (start: string): HTMLElement => {
    open.value = true;
    return mount(
        () =>
            h(ChatShotViewer, {
                open: open.value,
                "onUpdate:open": (value: boolean) => (open.value = value),
                shots: SHOTS,
                start,
                source: checkoutPictures(() => undefined),
                prompts: PROMPTS,
            }),
        {},
        { provides: [provided(CHAT_SURFACE, { imageUrl: () => undefined, openFile })] },
    );
};

const title = (element: HTMLElement): string | undefined => element.querySelector(`h2`)?.textContent?.trim();
const drawn = (element: HTMLElement): string | null | undefined => element.querySelector(`img[alt]:not([alt=""])`)?.getAttribute(`src`);
const press = async (element: HTMLElement, key: string): Promise<void> => {
    element.querySelector(`[tabindex="-1"]`)!.dispatchEvent(new KeyboardEvent(`keydown`, { key, bubbles: true }));
    await nextTick();
};
const button = (element: HTMLElement, label: string): HTMLButtonElement => element.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

beforeEach(() => {
    files.clear();
    originals.clear();
    viewAsks.clear();
    for (const { path } of SHOTS) {
        files.set(path, `blob:${path}`);
    }
});

it(`opens at the shot asked for with its neighbours on their way, or at the first when that one is gone`, () => {
    const element = viewer(SHOTS[1].key);
    expect(title(element)).toBe(`after`);
    expect(element.querySelector(`header p`)?.textContent?.replace(/\s+/g, ` `).trim()).toBe(`2 of 3 · Fix the header`);
    expect(viewAsks).toEqual(new Set(SHOTS.map(({ path }) => path)));
    expect(title(viewer(`gone\nnowhere.png`))).toBe(`before`);
});

it(`walks the conversation with the keys, holding at either end, and jumps from the filmstrip`, async () => {
    const element = viewer(SHOTS[0].key);
    for (const [key, name] of [
        [`ArrowLeft`, `before`],
        [`ArrowRight`, `after`],
        [`End`, `dark`],
        [`ArrowRight`, `dark`],
        [`Home`, `before`],
    ] as const) {
        await press(element, key);
        expect(title(element)).toBe(name);
    }
    element.querySelectorAll<HTMLButtonElement>(`nav button`)[2]!.click();
    await nextTick();
    expect(title(element)).toBe(`dark`);
});

it(`draws the view until the original arrives, and says a picture with nothing on disk is gone`, async () => {
    files.delete(SHOTS[1].path);
    const element = viewer(SHOTS[0].key);
    expect(drawn(element)).toBe(`blob:before.png`);
    originals.set(SHOTS[0].path, `blob:original`);
    // The stand-in cache is not reactive, so stepping away and back is what reads it again.
    await press(element, `ArrowRight`);
    expect(element.textContent).toContain(`No longer available`);
    await press(element, `ArrowLeft`);
    expect(drawn(element)).toBe(`blob:original`);
});

it(`downloads the original, and hands Open file to the surface as it closes`, () => {
    const element = viewer(SHOTS[2].key);
    button(element, `Download`).click();
    expect(downloads).toEqual([SHOTS[2].path]);
    button(element, `Open file`).click();
    expect(openFile.mock.calls).toEqual([[SHOTS[2].path]]);
    expect(open.value).toBe(false);
});
