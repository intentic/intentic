// A binary diff draws the bytes it fetched; jsdom, since the pictures in the DOM are what is asserted.
import { appSaves } from "../../../../testing/appSaves";
import { h } from "vue";
import { mounting } from "../../../../testing/mounting";

// jsdom's object URLs are opaque; naming them by byte length lets a test tell which blob an <img> holds.
globalThis.URL.createObjectURL = (blob: Blob) => `blob:fake/${blob.size}`;
globalThis.URL.revokeObjectURL = () => {};
globalThis.createImageBitmap = ((blob: Blob) =>
    Promise.resolve({ width: blob.size * 10, height: blob.size, close: () => {} })) as unknown as typeof createImageBitmap;

const fetched: string[] = [];
jest.doMock("../../../../client/sandbox/sandboxClient", () => ({
    sandboxBlob: (path: string) => {
        fetched.push(path);
        return path === `/missing` ? Promise.reject(new Error(`Request failed (404).`)) : Promise.resolve(new Blob([path]));
    },
}));

const { default: BinaryDiffView } = await import("../BinaryDiffView.vue");
const { registerViewer } = await import("../../../../workbench/views/viewerRegistry");

const mount = mounting();
// The fetches, the decoded sizes and the comparison each run their own promise chain; a macrotask turn drains them.
const turn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const drawn = async (props: { path: string; before?: string; after?: string }): Promise<HTMLElement> => {
    const element = mount(BinaryDiffView, props);
    await turn();
    return element;
};
const pictures = (element: Element): (string | null)[] => [...element.querySelectorAll(`img`)].map((image) => image.getAttribute(`src`));

beforeEach(() => void (fetched.length = 0));

it(`draws each side's own bytes, sized, with the change a rounded size would hide`, async () => {
    const element = await drawn({ path: `shots/rg-2.png`, before: `/12`, after: `/123` });
    expect(pictures(element)).toEqual([`blob:fake/3`, `blob:fake/4`]);
    for (const said of [`30 × 3`, `40 × 4`, `+1 B`]) {
        expect(element.textContent).toContain(said);
    }
});

it.each([
    [`an added file's one side alone`, { path: `rg-5.png`, after: `/123` }, [`blob:fake/4`], `After`],
    [`the side that loaded beside the reason the other did not`, { path: `logo.png`, before: `/missing`, after: `/123` }, [`blob:fake/4`], `Request failed (404).`],
    [`a line saying so when there are no bytes on either end`, { path: `logo.png` }, [], `neither side`],
])(`draws %s`, async (_, props, images, said) => {
    const element = await drawn(props);
    expect(pictures(element)).toEqual(images);
    expect(element.textContent).toContain(said);
});

it(`offers the bytes of a binary with no visual form instead of a blank pane`, async () => {
    const element = await drawn({ path: `fonts/Inter.woff2`, after: `/123` });
    const download = element.querySelector<HTMLButtonElement>(`button[aria-label*="Download"]`);
    expect(await appSaves(() => download?.click())).toEqual([`after-Inter.woff2`]);
});

// The editing viewer reads a workspace path through its own backend; a diff side is bytes at a rev-spec, which it
// cannot open, so the render-only viewer under it draws the panes, one instance per side.
it(`draws a claimed format with the viewer that can take bytes, each side fed its own`, async () => {
    const claim = { extensions: [`docx`], owner: `intentic.viewers` };
    const FakeDoc = { props: { blob: Blob }, render: (it: { blob?: Blob }) => h(`article`, String(it.blob?.size)) };
    const render = registerViewer({ ...claim, id: `docx`, fetch: `blob`, edit: false, component: async () => FakeDoc });
    const office = registerViewer({ ...claim, id: `office`, fetch: `path`, edit: true, component: async () => ({ render: () => h(`iframe`) }) });
    try {
        const element = await drawn({ path: `brief.docx`, before: `/12`, after: `/123` });
        expect([...element.querySelectorAll(`article`)].map((node) => node.textContent)).toEqual([`3`, `4`]);
        expect(element.querySelector(`iframe`)).toBeNull();
    } finally {
        office.dispose();
        render.dispose();
    }
});

// Two same-shaped captures a pixel apart cannot be told apart across two panes; laid over each other they can.
it(`lays two pictures over each other in one pane when swipe is picked, the after one clipped at the handle`, async () => {
    const element = await drawn({ path: `shots/board.png`, before: `/12`, after: `/123` });
    [...element.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Swipe`)?.click();
    await turn();
    const overlay = element.querySelector(`[role="slider"]`)!;
    expect(pictures(overlay)).toEqual([`blob:fake/3`, `blob:fake/4`]);
    expect(overlay.querySelectorAll(`img`)[1]?.getAttribute(`style`)).toContain(`inset(0px 0px 0px 50%)`);
});
