import "@intentic/testing/dom";
import { beginResizeGesture } from "@intentic/ui";
import { createApp, nextTick } from "vue";
import { type BarLine, holdsLine, placeLine, provideBarLine } from "./barLine";

// Where the chat's bar and the message being answered share one line, from the boxes on screen (barLine.ts).
describe(`the line at the top of a chat`, () => {
    // An 870px panel with its corner of two presses, and the reading column centred in it with a gutter on each side.
    const wide = { left: 100, right: 790, padLeft: 28, padRight: 30 };
    // The same docked at 464px, where the corner stands over the column.
    const narrow = { left: 0, right: 464, padLeft: 28, padRight: 30 };
    const glyph = 44;

    it(`leaves a message its own place where the corner is clear of the column`, () => {
        expect(placeLine({ glyph, head: 80, corner: 790, column: wide })).toEqual({
            room: `beside`,
            inset: 0,
            opens: true,
            end: 760,
            first: 668,
            held: 704,
        });
        // Half a pixel of rounding is not a corner over the text.
        expect(placeLine({ glyph, head: 80, corner: 789.6, column: wide })).toMatchObject({ room: `beside`, inset: 0 });
    });

    it(`begins a chat on the line in a docked panel too, drawn in from the corner and clear of the head`, () => {
        expect(placeLine({ glyph, head: 80, corner: 394, column: narrow })).toEqual({
            room: `under`,
            inset: 70,
            opens: true,
            end: 364,
            first: 272,
            held: 308,
        });
        // The desktop window's own buttons widen the corner of a panel that had the room without them.
        expect(placeLine({ glyph, head: 80, corner: 652.4, column: wide })).toMatchObject({ room: `under`, inset: 138, opens: true });
    });

    it(`begins it under the line where the head takes more of the column than the message has to give`, () => {
        // Who reads the chat and its day, beside the glyph: past a fifth of the 406px of text.
        const place = placeLine({ glyph, head: 160, corner: 394, column: narrow });
        expect(place.opens).toBe(false);
        // Held, a message has all but the glyph all the same.
        expect(place.held).toBe(308);
        expect(placeLine({ glyph, head: 160, corner: 790, column: wide }).opens).toBe(true);
    });

    it(`gives nothing of a panel drawn too narrow to have any`, () => {
        expect(placeLine({ glyph, head: glyph, corner: -20, column: { left: 0, right: 10, padLeft: 8, padRight: 8 } })).toEqual({
            room: `under`,
            inset: 30,
            opens: false,
            end: -28,
            first: 0,
            held: 0,
        });
    });
});

describe(`a message has the line`, () => {
    // The scroll of one turn into the next, as `watchLine` tells it: each top, and whether the line is taken after it.
    const through = (tops: readonly number[]): boolean[] => {
        let held = false;
        return tops.map((top) => (held = holdsLine(top, held)));
    };

    it(`from when it sticks, and not as it comes up under the head`, () => {
        expect(through([Number.POSITIVE_INFINITY, 40, 8, 0])).toEqual([false, false, false, true]);
    });

    it(`through the gap to the next one, whichever way it is scrolled`, () => {
        expect(through([0, 60, 20, 0])).toEqual([true, true, true, true]);
    });

    it(`until no message is near: the top of the chat, or a turn nobody's message opened`, () => {
        expect(through([0, Number.POSITIVE_INFINITY, 60])).toEqual([true, false, false]);
        expect(through([0, 400])).toEqual([true, false]);
    });
});

describe(`the column moving without resizing`, () => {
    // A box at a place on screen, as the browser would report it.
    const at = (element: HTMLElement, box: () => { readonly left: number; readonly width: number }): HTMLElement => {
        element.getBoundingClientRect = () => DOMRect.fromRect({ x: box().left, y: 0, width: box().width, height: 40 });
        return element;
    };

    it(`places the line where the column comes to rest, while it still slides there`, async () => {
        let left = 240;
        let line: BarLine | undefined;
        const app = createApp({
            setup: () => {
                line = provideBarLine(() => true);
                return () => undefined;
            },
        });
        app.mount(document.createElement(`div`));
        const content = document.body.appendChild(document.createElement(`div`));
        const column = at(content.appendChild(document.createElement(`div`)), () => ({ left, width: 700 }));
        const boxed = (from: number, width: number): HTMLElement => at(document.createElement(`div`), () => ({ left: from, width }));
        line?.bar({ bar: boxed(100, 1000), head: boxed(112, 60), glyph: boxed(112, 30), corner: boxed(1000, 100) });
        line?.seat(column);
        await nextTick();
        expect(line?.place.value).toMatchObject({ room: `beside`, first: 756 });

        // The rail has come: the column rests 120px further left, and is drawn where it was, about to slide over.
        content.style.setProperty(`margin-left`, `120px`);
        line?.moved();
        expect(line?.place.value).toMatchObject({ room: `beside`, first: 636 });

        // Arrived, and read again: nothing changes.
        left = 120;
        content.style.removeProperty(`margin-left`);
        line?.moved();
        expect(line?.place.value).toMatchObject({ first: 636 });

        content.remove();
        app.unmount();
    });
});

describe(`the panel dragged wider`, () => {
    it(`is read once the hand lets go, not on every frame of the drag`, async () => {
        let resized = (): void => {};
        const [observer, frame] = [globalThis.ResizeObserver, globalThis.requestAnimationFrame];
        globalThis.ResizeObserver = class {
            constructor(told: () => void) {
                resized = told;
            }
            observe(): void {}
            unobserve(): void {}
            disconnect(): void {}
        } as unknown as typeof ResizeObserver;
        globalThis.requestAnimationFrame = (run) => {
            run(0);
            return 0;
        };
        try {
            let width = 700;
            let line: BarLine | undefined;
            const boxed = (left: number, wide: () => number): HTMLElement => {
                const element = document.createElement(`div`);
                element.getBoundingClientRect = () => DOMRect.fromRect({ x: left, y: 0, width: wide(), height: 40 });
                return element;
            };
            const app = createApp({
                setup: () => {
                    line = provideBarLine(() => true);
                    return () => undefined;
                },
            });
            app.mount(document.createElement(`div`));
            line?.bar({ bar: boxed(0, () => 1000), head: boxed(12, () => 60), glyph: boxed(12, () => 30), corner: boxed(930, () => 70) });
            line?.seat(boxed(0, () => width));
            await nextTick();
            const before = line?.place.value;

            const letGo = beginResizeGesture();
            width = 800;
            resized();
            expect(line?.place.value).toBe(before);
            letGo();
            await nextTick();
            await nextTick();
            expect(line?.place.value?.first).toBeGreaterThan(before?.first ?? 0);
            app.unmount();
        } finally {
            globalThis.ResizeObserver = observer;
            globalThis.requestAnimationFrame = frame;
        }
    });
});
