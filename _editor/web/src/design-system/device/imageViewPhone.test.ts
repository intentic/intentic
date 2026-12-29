import "@intentic/testing/dom";
import { ImageView } from "@intentic/ui";
import { h, nextTick, ref } from "vue";
import { mounting } from "../../testing/mounting";

// Read once when the kit is imported (useDevice), so the phone is said by the module itself.
jest.mock(`../../../../ui/src/composables/useDevice.js`, () => ({
    useDevice: () => ({ device: ref(`mobile`), mobile: ref(true), coarse: ref(true), keyboardInset: ref(0), keyboardOpen: ref(false) }),
}));

const draw = mounting();
const observer = globalThis.ResizeObserver;
afterEach(() => {
    globalThis.ResizeObserver = observer;
});

const PANE = { width: 384, height: 780 };
const show = async (picture: { width: number; height: number }): Promise<{ pane: HTMLElement; placed: () => string }> => {
    globalThis.ResizeObserver = class {
        constructor(private readonly heard: () => void) {}
        observe(el: Element): void {
            Object.defineProperties(el, { clientWidth: { value: PANE.width }, clientHeight: { value: PANE.height } });
            this.heard();
        }
        unobserve(): void {}
        disconnect(): void {}
    } as unknown as typeof ResizeObserver;
    draw(() => h(ImageView, { src: `data:image/png;base64,iVBORw0KGgo=` }));
    await nextTick();
    const img = document.querySelector(`img`)!;
    Object.defineProperties(img, { naturalWidth: { value: picture.width }, naturalHeight: { value: picture.height } });
    img.dispatchEvent(new Event(`load`));
    await nextTick();
    return { pane: document.querySelector<HTMLElement>(`[role="group"]`)!, placed: () => img.style.transform };
};
const pointer = (type: string, clientY: number): PointerEvent => new PointerEvent(type, { pointerId: 1, button: 0, clientX: 0, clientY, bubbles: true });

it(`steps into a tall picture where it was read to, and back to its rest from there`, async () => {
    const { pane, placed } = await show({ width: 768, height: 9000 });
    expect(placed()).toBe(`translate3d(0px, 0px, 0px) scale(0.5)`);

    pane.setPointerCapture = () => {};
    pane.dispatchEvent(pointer(`pointerdown`, 500));
    pane.dispatchEvent(pointer(`pointermove`, 400));
    pane.dispatchEvent(pointer(`pointerup`, 400));
    await nextTick();
    expect(placed()).toBe(`translate3d(0px, -100px, 0px) scale(0.5)`);

    pane.dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));
    await nextTick();
    expect(placed()).toBe(`translate3d(0px, -250px, 0px) scale(1.25)`);

    pane.dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));
    await nextTick();
    expect(placed()).toBe(`translate3d(0px, 0px, 0px) scale(0.5)`);
});
