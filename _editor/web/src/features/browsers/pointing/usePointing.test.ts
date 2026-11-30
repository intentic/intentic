// Point mode's gestures, against a picture that answers like the sandbox: a hover shows the element under the pointer, a
// click picks it with its still, a drag picks an area, Escape leaves, and what is picked is kept until it is taken.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { InspectedElement } from "@intentic/sandbox-contract/browser-wire";
import { effectScope } from "vue";
import type { Rect, Size } from "./pointGeometry";
import { usePointing, type Pointing } from "./usePointing";
import type { Inspection } from "./viewAsks";

// A 1280 × 800 picture of a 640 × 400 viewport (a 2× display), painted 1:2 in a 640 × 400 element at the origin: a
// client pixel is two picture pixels and one CSS pixel of the page.
const PICTURE: Size = { width: 1280, height: 800 };
const VIEWPORT: Size = { width: 640, height: 400 };

const BUTTON: InspectedElement = {
    tag: `button`,
    role: `button`,
    name: `Buy`,
    selector: `#buy`,
    locator: `getByRole('button', { name: 'Buy' })`,
    bounds: { x: 100, y: 50, width: 80, height: 20 },
};

interface Rig {
    readonly pointing: Pointing;
    readonly inspected: { x: number; y: number }[];
    readonly captured: Rect[];
    readonly stop: () => void;
}

const rig = (answer: (x: number, y: number) => InspectedElement | undefined = () => BUTTON): Rig => {
    const inspected: { x: number; y: number }[] = [];
    const captured: Rect[] = [];
    const picture = document.createElement(`canvas`);
    picture.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 640, height: 400 });
    const scope = effectScope();
    const pointing = scope.run(() =>
        usePointing({
            view: {
                inspect: async (x, y): Promise<Inspection> => {
                    inspected.push({ x, y });
                    return { url: `https://shop.test/`, title: `Shop`, viewport: VIEWPORT, element: answer(x, y) };
                },
                capture: async (rect) => {
                    captured.push(rect);
                    return new Blob([`still`], { type: `image/webp` });
                },
                size: () => PICTURE,
            },
            picture: () => picture,
        }),
    );
    if (pointing === undefined) {
        throw new Error(`no scope`);
    }
    return { pointing, inspected, captured, stop: () => scope.stop() };
};

const pointer = (clientX: number, clientY: number, button = 0): PointerEvent => new PointerEvent(`pointermove`, { clientX, clientY, button });

// The test DOM's Blob is not one its URL can mint an address for, and it decodes no image: a pick's thumbnail is any
// address, and its still is one the composer gets no image of (pointImage.ts draws nothing it cannot decode).
const before = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL, createImageBitmap: globalThis.createImageBitmap };
beforeAll(() => {
    let made = 0;
    URL.createObjectURL = () => `blob:still-${(made += 1)}`;
    URL.revokeObjectURL = () => undefined;
    globalThis.createImageBitmap = () => Promise.reject(new Error(`no decoder here`));
});
afterAll(() => {
    URL.createObjectURL = before.createObjectURL;
    URL.revokeObjectURL = before.revokeObjectURL;
    globalThis.createImageBitmap = before.createImageBitmap;
});

test(`a hover shows the element under the pointer, its box on the picture and its name`, async () => {
    const { pointing, inspected, stop } = rig();
    pointing.start();
    pointing.move(pointer(70, 30));
    await waitFor(() => expect(pointing.hover.value?.label).toBe(`button "Buy"`));
    expect(inspected[0]).toEqual({ x: 140, y: 60 });
    expect(pointing.hover.value).toEqual({ box: { x: 200, y: 100, width: 160, height: 40 }, label: `button "Buy"` });
    pointing.leave();
    expect(pointing.hover.value).toBeUndefined();
    stop();
});

test(`a click picks the element with a still around it; a drag picks the area it spans`, async () => {
    const { pointing, captured, stop } = rig();
    pointing.start();
    pointing.down(pointer(70, 30));
    pointing.up(pointer(70, 30));
    await waitFor(() => expect(pointing.picks.value).toHaveLength(1));
    const [first] = pointing.picks.value;
    expect(first?.facts).toEqual({ kind: `element`, url: `https://shop.test/`, title: `Shop`, viewport: VIEWPORT, element: BUTTON, note: `` });
    expect(first?.box).toEqual({ x: 200, y: 100, width: 160, height: 40 });
    // The still covers the element with room around it, never less than the minimum.
    expect(captured[0]).toEqual({ x: 160, y: 50, width: 240, height: 140 });
    expect(first?.thumb).toMatch(/^blob:/u);

    pointing.down(pointer(300, 200));
    pointing.move(pointer(400, 260));
    expect(pointing.drag.value).toEqual({ x: 600, y: 400, width: 200, height: 120 });
    pointing.up(pointer(400, 260));
    await waitFor(() => expect(pointing.picks.value).toHaveLength(2));
    expect(pointing.picks.value[1]?.facts).toEqual({ kind: `region`, url: `https://shop.test/`, title: `Shop`, viewport: VIEWPORT, rect: { x: 300, y: 200, width: 100, height: 60 }, note: `` });
    expect(captured[1]).toEqual({ x: 600, y: 400, width: 200, height: 120 });
    stop();
});

test(`a click where there is nothing says so and keeps nothing`, async () => {
    const { pointing, stop } = rig(() => undefined);
    pointing.start();
    pointing.down(pointer(10, 10));
    pointing.up(pointer(10, 10));
    await waitFor(() => expect(pointing.missed.value).toBe(true));
    expect(pointing.picks.value).toHaveLength(0);
    stop();
});

test(`a press off the picture, or with another button, picks nothing`, async () => {
    const { pointing, inspected, stop } = rig();
    pointing.start();
    pointing.down(pointer(700, 10));
    pointing.up(pointer(700, 10));
    pointing.down(pointer(70, 30, 2));
    pointing.up(pointer(70, 30, 2));
    await Promise.resolve();
    expect(inspected).toEqual([]);
    expect(pointing.picks.value).toHaveLength(0);
    stop();
});

test(`Escape leaves Point mode and keeps the picks; one in a tray field only leaves the field`, async () => {
    const { pointing, stop } = rig();
    pointing.start();
    pointing.down(pointer(70, 30));
    pointing.up(pointer(70, 30));
    await waitFor(() => expect(pointing.picks.value).toHaveLength(1));

    const tray = document.createElement(`div`);
    tray.dataset[`pointTray`] = ``;
    const field = document.createElement(`input`);
    tray.append(field);
    document.body.append(tray);
    field.focus();
    field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true }));
    expect(pointing.on.value).toBe(true);
    expect(document.activeElement).not.toBe(field);

    const behind = jest.fn();
    window.addEventListener(`keydown`, behind);
    window.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape` }));
    window.removeEventListener(`keydown`, behind);
    expect(pointing.on.value).toBe(false);
    expect(behind).not.toHaveBeenCalled();
    expect(pointing.picks.value).toHaveLength(1);
    tray.remove();
    stop();
});

test(`taking the set hands the composer the text and an image per pick, and empties the set`, async () => {
    const { pointing, stop } = rig();
    pointing.start();
    pointing.down(pointer(70, 30));
    pointing.up(pointer(70, 30));
    await waitFor(() => expect(pointing.picks.value).toHaveLength(1));
    const [first] = pointing.picks.value;
    if (first !== undefined) {
        first.note = `wrong colour`;
    }
    pointing.note.value = `Look at this`;
    const draft = await pointing.take();
    expect(draft.text.startsWith(`Look at this\n\n`)).toBe(true);
    expect(draft.text).toContain(`1. button "Buy" <button> — wrong colour`);
    expect(draft.text).toContain("   selector: `#buy`");
    expect(draft.text).toContain(`   box: 100,50 80×20`);
    expect(pointing.picks.value).toEqual([]);
    expect(pointing.note.value).toBe(``);
    stop();
});
