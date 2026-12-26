// When the strip for a selected card out of sight stands, and at which edge: the layout an observer would report is played
// here, since the DOM lays nothing out.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { nextTick, ref, shallowRef } from "vue";
import { inSetup } from "../../../../testing/inSetup";
import { edgeOf, inSight, useSelectionDock } from "./selectionDock";

it.each([
    [`a whole card`, { isIntersecting: true, shown: 96, height: 96 }, true],
    [`its title and little else`, { isIntersecting: true, shown: 24, height: 96 }, true],
    [`a sliver at the lane's edge`, { isIntersecting: true, shown: 12, height: 96 }, false],
    [`half of a row hardly taller than a line`, { isIntersecting: true, shown: 16, height: 30 }, true],
    [`one scrolled off`, { isIntersecting: false, shown: 0, height: 96 }, false],
])(`calls %s found or lost`, (_what, seen, found) => {
    expect(inSight(seen)).toBe(found);
});

it.each([
    [`above`, { top: -60, height: 90 }],
    [`below`, { top: 900, height: 90 }],
    // Not drawn at all: cut from Finished's foot.
    [`below`, { top: 0, height: 0 }],
] as const)(`points %s`, (edge, card) => {
    expect(edgeOf(card, { top: 100, height: 500 })).toBe(edge);
});

describe(`the strip`, () => {
    // Tells the strip what an observer saw of the card.
    let see: (shown: boolean) => void = () => undefined;
    class PlayedObserver {
        constructor(heard: IntersectionObserverCallback) {
            see = (shown) => {
                const seen = { isIntersecting: shown, intersectionRect: DOMRect.fromRect({ height: shown ? 90 : 0 }), boundingClientRect: DOMRect.fromRect({ height: 90 }) };
                heard([seen as IntersectionObserverEntry], this as unknown as IntersectionObserver);
            };
        }
        observe(): void {}
        disconnect(): void {}
    }
    beforeEach(() => {
        jest.useFakeTimers();
        stubGlobal(`IntersectionObserver`, PlayedObserver);
    });
    afterEach(() => {
        jest.useRealTimers();
        unstubAllGlobals();
        document.body.replaceChildren();
    });

    const lane = (at: { readonly top: number }): HTMLElement => {
        document.body.innerHTML = `<section data-lane="attention"><div data-lane-box><article></article></div></section>`;
        const card = document.querySelector(`article`)!;
        card.getBoundingClientRect = () => DOMRect.fromRect({ y: at.top, height: 90 });
        card.closest<HTMLElement>(`[data-lane-box]`)!.getBoundingClientRect = () => DOMRect.fromRect({ y: 100, height: 500 });
        return card;
    };
    const dockOf = (card: HTMLElement | undefined) =>
        inSetup(() => useSelectionDock({ card: () => card, narrow: ref(false), page: shallowRef(undefined), uncover: () => undefined })).result;

    it(`stands at the edge the card went past, and goes as the card is back`, async () => {
        const { docked } = dockOf(lane({ top: -60 }));
        await nextTick();
        see(false);
        expect(docked.value).toBeUndefined();
        await advanceTimersByTimeAsync(300);
        expect(docked.value).toEqual({ lane: `attention`, edge: `above` });
        see(true);
        expect(docked.value).toBeUndefined();
    });

    it(`says nothing of a card that is only passing out of sight`, async () => {
        const { docked } = dockOf(lane({ top: 900 }));
        await nextTick();
        see(false);
        await advanceTimersByTimeAsync(100);
        see(true);
        await advanceTimersByTimeAsync(1_000);
        expect(docked.value).toBeUndefined();
    });

    it(`has nothing to stand for while nothing is selected`, async () => {
        const { docked, show } = dockOf(undefined);
        await advanceTimersByTimeAsync(1_000);
        show();
        expect(docked.value).toBeUndefined();
    });
});
