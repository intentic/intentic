import "@intentic/testing/dom";
import { beginResizeGesture } from "@intentic/ui";
import { createApp, nextTick } from "vue";
import { type BarLine, holdsLine, placeLine, provideBarLine } from "./barLine";

// Where the chat's bar and the message being answered share one line, from the boxes on screen (barLine.ts).
describe(`the line at the top of a chat`, () => {
    // An 870px panel with its corner of two presses, and the reading column centred in it with a gutter on each side.
    const wide = { left: 100, right: 790, padLeft: 28, padRight: 30 };

    it(`stands a message between the name and the corner where the corner is clear of the column`, () => {
        // 85% of the 632px of text is a message's at most, so the name ends 12px short of where the widest one starts.
        expect(placeLine({ corner: 790, column: wide })).toEqual({ room: `beside`, inset: 0, name: 210, free: 550 });
        // Half a pixel of rounding is not a corner over the text.
        expect(placeLine({ corner: 789.6, column: wide }).room).toBe(`beside`);
    });

    it(`draws a held message in from the corner where the two would meet`, () => {
        expect(placeLine({ corner: 394, column: { left: 0, right: 464, padLeft: 28, padRight: 30 } })).toMatchObject({ room: `under`, inset: 70 });
        // The desktop window's own buttons widen the corner of a panel that had the room without them.
        expect(placeLine({ corner: 652.4, column: wide })).toMatchObject({ room: `under`, inset: 138 });
    });

    it(`gives nothing of a panel drawn too narrow to have any`, () => {
        expect(placeLine({ corner: -20, column: { left: 0, right: 10, padLeft: 8, padRight: 8 } })).toEqual({
            room: `under`,
            inset: 30,
            name: 0,
            free: 2,
        });
    });
});

describe(`a message has the line`, () => {
    // The scroll of one turn into the next, as `watchLine` tells it: each top, and whether the line is taken after it.
    const through = (tops: readonly number[]): boolean[] => {
        let held = false;
        return tops.map((top) => (held = holdsLine(top, held)));
    };

    it(`from when it sticks, and not as it comes up under the name`, () => {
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
        line?.bar(
            at(document.createElement(`div`), () => ({ left: 100, width: 1000 })),
            at(document.createElement(`div`), () => ({ left: 1030, width: 70 })),
        );
        line?.seat(column);
        await nextTick();
        expect(line?.place.value).toMatchObject({ room: `beside`, name: 233 });

        // The rail has come: the column rests 120px further left, and is drawn where it was, about to slide over.
        content.style.setProperty(`translate`, `120px 0`);
        line?.moved();
        expect(line?.place.value).toMatchObject({ room: `beside`, name: 113 });

        // Arrived, and read again: nothing changes.
        left = 120;
        content.style.removeProperty(`translate`);
        line?.moved();
        expect(line?.place.value).toMatchObject({ name: 113 });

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
            line?.bar(boxed(0, () => 1000), boxed(930, () => 70));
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
            expect(line?.place.value?.free).toBeGreaterThan(before?.free ?? 0);
            app.unmount();
        } finally {
            globalThis.ResizeObserver = observer;
            globalThis.requestAnimationFrame = frame;
        }
    });
});
