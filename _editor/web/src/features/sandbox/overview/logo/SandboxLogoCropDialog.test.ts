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
jest.mock(`./logoCrop`, () => ({ ...actual, trimmedRect, encodeView }));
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
    // The 560px mark fills the 48px preview edge to edge.
    expect(largestPreview().style.width).toBe(`${(48 * 1024) / 560}px`);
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
    expect(largestPreview().style.width).toBe(`48px`);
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

it(`stays open with the reason when the save fails`, async () => {
    write.mockRejectedValueOnce(new Error(`Logo too large`));
    await mount();
    button(`Save`).click();
    await waitFor(() => expect(document.querySelector(`[role="alert"]`)?.textContent).toBe(`Logo too large`));
    expect(closed).not.toHaveBeenCalled();
});
