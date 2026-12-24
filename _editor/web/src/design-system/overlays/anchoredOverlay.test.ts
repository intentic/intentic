import "@intentic/testing/dom";
import { AnchoredOverlay } from "@intentic/ui";
import { createApp, defineComponent, h, ref } from "vue";

// jsdom: the @intentic/ui barrel reaches window.matchMedia at import (stubbed in bun.setup.ts). ResizeObserver is
// stubbed too, though unused here.

// Complements anchorPlacement.test.ts: that file pins the computed geometry, this one pins that it reaches the DOM.
// Assertions check the box's own `style` attribute, since the bug was placement applied then stripped a frame later.

// The composer's model pill near the bottom of a 1024×768 jsdom window, with a picker above it.
const PILL = { top: 560, left: 24, width: 120, height: 32 };
const PANEL = { top: 0, left: 0, width: 418, height: 300 };

const rect = (r: { top: number; left: number; width: number; height: number }): DOMRect => ({
    ...r,
    right: r.left + r.width,
    bottom: r.top + r.height,
    x: r.left,
    y: r.top,
    toJSON: () => r,
});

// Every microtask the open path chains through: the watcher's tick, and the render its placement queues.
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const open = ref(false);
const anchor = ref<HTMLElement>();
let app: ReturnType<typeof createApp> | undefined;

// `layer`: the z-index of a layer the pill sits in, a modal's mask as PrimeVue stacks one (1101).
const mountPicker = ({ layer, ...props }: { restoreFocus?: boolean; layer?: number; beside?: string } = {}): void => {
    jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(rect(PANEL));
    app = createApp(
        defineComponent({
            setup: () => () =>
                h(`div`, { style: layer === undefined ? undefined : { position: `fixed`, zIndex: String(layer) } }, [
                    h(`button`, { ref: anchor }, `gpt-5`),
                    h(
                        AnchoredOverlay,
                        {
                            ...props,
                            anchor: anchor.value,
                            modelValue: open.value,
                            "onUpdate:modelValue": (value: boolean) => {
                                open.value = value;
                            },
                        },
                        () => h(`div`, `models`),
                    ),
                ]),
        }),
    );
    const container = document.createElement(`div`);
    document.body.appendChild(container);
    app.mount(container);
    // The pill's real box; jsdom reports 0×0 by default, which would read as an anchor that has gone away.
    anchor.value!.getBoundingClientRect = () => rect(PILL);
};

const boxStyle = (): CSSStyleDeclaration => {
    const box = document.body.querySelector<HTMLElement>(`.ui-anchored`);
    expect(box, `the overlay is open, so its box is in the anchor's document`).not.toBeNull();
    // Checks the whole `style` attribute rather than `box.style.left`, since the bug was the attribute vanishing.
    expect(box!.getAttribute(`style`), `the box kept an inline style`).not.toBeNull();
    return box!.style;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    open.value = false;
    document.body.replaceChildren();
    jest.restoreAllMocks();
});

it(`leaves the placement on the box instead of stripping it a frame later`, async () => {
    mountPicker();
    open.value = true;
    await settle();

    const style = boxStyle();
    expect(style.left).toBe(`24px`); // the pill's own left edge (cross: start)
    expect(style.top).toBe(`252px`); // 560 − 8 gap − 300 tall
    expect(style.maxHeight).toBe(`544px`); // the room above the pill, less the viewport margin
    expect(style.getPropertyValue(`--ui-anchored-arrow`)).toBe(`60px`); // the pill's centre, in the box
    // The parking transform is cleared, not merely left hiding the box off-screen.
    expect(style.transform).toBe(``);
    expect(document.body.querySelector(`.ui-anchored`)?.className).toContain(`ui-anchored-top`);
    // Teleported out of whatever opened it, so the box names its own region for analytics (productWords.ts AREAS).
    expect(document.body.querySelector(`.ui-anchored`)?.getAttribute(`data-area`)).toBe(`popover`);
});

it(`places it again on every open, not only the first`, async () => {
    mountPicker();
    open.value = true;
    await settle();
    open.value = false;
    await settle();
    open.value = true;
    await settle();

    expect(boxStyle().top).toBe(`252px`);
});

// A panel a press opened hands focus back to what was pressed, so Tab carries on from there. One the pointer raised
// (a hover preview) says not to: its anchor never had focus, and taking it on a mouse's say-so moves the keyboard's place.
it(`hands focus back to its anchor on close, unless told not to`, async () => {
    mountPicker();
    open.value = true;
    await settle();
    open.value = false;
    await settle();
    expect(document.activeElement).toBe(anchor.value ?? null);

    app?.unmount();
    document.body.replaceChildren();
    mountPicker({ restoreFocus: false });
    open.value = true;
    await settle();
    open.value = false;
    await settle();
    expect(document.activeElement).toBe(document.body);
});

// The account rows beside the model picker write the picker's own pick, so a press on one is not a press away from it.
it(`stays open for a press on what stands beside it, and closes for a press anywhere else`, async () => {
    mountPicker({ beside: `[data-account-pick]` });
    const row = document.createElement(`button`);
    row.dataset[`accountPick`] = ``;
    const name = document.createElement(`span`);
    row.append(name);
    const elsewhere = document.createElement(`p`);
    document.body.append(row, elsewhere);
    open.value = true;
    await settle();

    name.dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
    expect(open.value).toBe(true);
    elsewhere.dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
    expect(open.value).toBe(false);
});

// The anchor is usually a template ref, so it arrives a render after the overlay mounts, with the panel still shut. A
// close handing focus back must not fire then: it put a focus ring, and its tooltip, on the page's first control.
it(`leaves focus where it was when its anchor arrives with the panel shut`, async () => {
    mountPicker();
    await settle();
    expect(anchor.value).toBeInstanceOf(HTMLElement);
    expect(document.activeElement).toBe(document.body);
});

// The panel goes to <body>, out of its anchor's stacking, so a fixed tier lost to a modal's mask: the Run dialog's
// Fix with agent caret opened its model picker under the dialog, out of reach.
it(`paints one above the layer its anchor sits in, and on the overlay tier otherwise`, async () => {
    mountPicker();
    open.value = true;
    await settle();
    expect(boxStyle().zIndex).toBe(`1000`);
    open.value = false;
    await settle();

    app?.unmount();
    document.body.replaceChildren();
    mountPicker({ layer: 1101 });
    open.value = true;
    await settle();
    expect(boxStyle().zIndex).toBe(`1102`);
});

// A modal listens for Escape on the document, registered before the panel opened from it, so a key that reached the
// document closed the modal along with the panel.
it(`keeps an Escape pressed inside it from reaching the modal it was opened from`, async () => {
    const modalHeard = jest.fn();
    document.addEventListener(`keydown`, modalHeard);
    try {
        mountPicker({ layer: 1101 });
        open.value = true;
        await settle();
        const inside = document.body.querySelector<HTMLElement>(`.ui-anchored-surface > *`)!;
        inside.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true }));
        await settle();

        expect(open.value).toBe(false);
        expect(modalHeard).not.toHaveBeenCalled();
    } finally {
        document.removeEventListener(`keydown`, modalHeard);
    }
});
