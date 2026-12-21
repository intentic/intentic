import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import * as actual from "./logoCrop";
import type { CropView, Picture } from "./logoCrop";

// jsdom has no 2d canvas: the pixels' trim and the encode are stood in for, the geometry between them is the real one.
const trimmedRect = jest.fn<(picture: Picture) => actual.Rect | undefined>();
const encodeView = jest.fn<(source: CanvasImageSource, size: actual.Size, view: CropView, frame: number) => string>();
jest.doMock(`./logoCrop`, () => ({ ...actual, trimmedRect, encodeView }));
const { default: SandboxLogoCropDialog } = await import("./SandboxLogoCropDialog.vue");

let app: App | undefined;
const write = jest.fn<(image: string) => Promise<void>>();
const closed = jest.fn<() => void>();
// A 1024px icon on a transparent canvas, its mark in the middle 560px: the picture that asked for this dialog.
const picture: Picture = { url: `blob:icon`, image: new Image(), width: 1024, height: 1024 };
const mark = { x: 232, y: 232, width: 560, height: 560 };

const mount = async (): Promise<void> => {
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({ render: () => h(SandboxLogoCropDialog, { picture, name: `Home lab`, write, onClose: closed }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(root);
    await nextTick();
};
const button = (label: string): HTMLButtonElement =>
    [...document.querySelectorAll<HTMLButtonElement>(`button`)].find((candidate) => candidate.textContent?.trim() === label)!;
const stage = (): HTMLElement => document.querySelector<HTMLElement>(`[data-crop-stage]`)!;
const largestPreview = (): HTMLImageElement => document.querySelector<HTMLImageElement>(`[data-crop-preview] img`)!;
const stagePicture = (): HTMLImageElement => document.querySelector<HTMLImageElement>(`[data-crop-stage] img`)!;
const guide = (axis: `x` | `y`): Element | null => document.querySelector(`[data-crop-guide="${axis}"]`);
const percent = (value: string): number => Number(value.replace(/%$/, ``));
/** The part of the picture between source pixels `from` and `to`, as percentages of the box its <img> sits in. */
const span = (img: HTMLImageElement, from: number, to: number, axis: `x` | `y`): [number, number] => {
    const start = percent(axis === `x` ? img.style.left : img.style.top);
    const length = percent(axis === `x` ? img.style.width : img.style.height);
    return [start + (from / 1024) * length, start + (to / 1024) * length];
};
const savedView = (): CropView => encodeView.mock.calls[0]![2];

beforeEach(() => {
    trimmedRect.mockReset().mockReturnValue(mark);
    encodeView.mockReset().mockReturnValue(`data:image/webp;base64,CROPPED`);
    write.mockReset().mockResolvedValue(undefined);
    closed.mockClear();
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`opens framed on the picture's content, its empty margin trimmed`, async () => {
    await mount();
    expect(button(`Trim margins`).getAttribute(`aria-pressed`)).toBe(`true`);
    // The 560px mark fills the preview edge to edge, and exactly the stage's frame, inset a tenth of the stage.
    for (const axis of [`x`, `y`] as const) {
        const [start, end] = span(largestPreview(), mark.x, mark.x + mark.width, axis);
        expect(start).toBeCloseTo(0);
        expect(end).toBeCloseTo(100);
        const [left, right] = span(stagePicture(), mark.x, mark.x + mark.width, axis);
        expect(left).toBeCloseTo(10);
        expect(right).toBeCloseTo(90);
    }
    button(`Save`).click();
    await waitFor(() => expect(write).toHaveBeenCalledWith(`data:image/webp;base64,CROPPED`));
    expect(savedView()).toEqual({ scale: 256 / 560, cx: 512, cy: 512 });
    expect(closed).toHaveBeenCalledTimes(1);
});

it(`opens on the whole picture, and offers no trim, where there is no margin to trim`, async () => {
    trimmedRect.mockReturnValue(undefined);
    await mount();
    expect(button(`Trim margins`)).toBeUndefined();
    expect(button(`Whole image`).getAttribute(`aria-pressed`)).toBe(`true`);
});

it(`puts the picture back whole, and moves it from the keyboard`, async () => {
    await mount();
    button(`Whole image`).click();
    await nextTick();
    expect(button(`Whole image`).getAttribute(`aria-pressed`)).toBe(`true`);
    expect(largestPreview().style.width).toBe(`100%`);
    stage().dispatchEvent(new KeyboardEvent(`keydown`, { key: `+`, bubbles: true }));
    stage().dispatchEvent(new KeyboardEvent(`keydown`, { key: `ArrowRight`, bubbles: true }));
    await nextTick();
    expect(button(`Whole image`).getAttribute(`aria-pressed`)).toBe(`false`);
    button(`Save`).click();
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(savedView().scale).toBeCloseTo(0.25 * 1.1);
    // The picture moved right under the frame, so the frame now centres on a point left of the middle.
    expect(savedView().cx).toBeLessThan(512);
});

it(`snaps a drag onto the frame's middle, showing the guide while it holds`, async () => {
    await mount();
    // A 400px stage: its frame is 320 screen pixels, 0.8 frame pixels each.
    stage().getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 400 });
    const pointer = (type: string, x: number): void => {
        stage().dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: `mouse`, button: 0, clientX: x, clientY: 200, bubbles: true }));
    };
    pointer(`pointerdown`, 200);
    pointer(`pointermove`, 204);
    await nextTick();
    expect(guide(`x`)).not.toBeNull();
    expect(guide(`y`)).not.toBeNull();
    expect(button(`Trim margins`).getAttribute(`aria-pressed`)).toBe(`true`);
    // Past the pull it follows the pointer: the picture 20 screen pixels right, the frame's centre left of the mark's.
    pointer(`pointermove`, 220);
    await nextTick();
    expect(guide(`x`)).toBeNull();
    expect(guide(`y`)).not.toBeNull();
    const [left] = span(stagePicture(), mark.x, mark.x + mark.width, `x`);
    expect(left).toBeCloseTo(10 + (20 / 400) * 100);
    // Back within reach it is pulled onto the middle again, and letting go puts the guides away.
    pointer(`pointermove`, 195);
    await nextTick();
    expect(guide(`x`)).not.toBeNull();
    pointer(`pointerup`, 195);
    await nextTick();
    expect(guide(`x`)).toBeNull();
    expect(guide(`y`)).toBeNull();
    button(`Save`).click();
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(savedView()).toEqual({ scale: 256 / 560, cx: 512, cy: 512 });
});

it(`stays open with the reason when the save fails`, async () => {
    write.mockRejectedValueOnce(new Error(`Logo too large`));
    await mount();
    button(`Save`).click();
    await waitFor(() => expect(document.querySelector(`[role="alert"]`)?.textContent).toBe(`Logo too large`));
    expect(closed).not.toHaveBeenCalled();
});
