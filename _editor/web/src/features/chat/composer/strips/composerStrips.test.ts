import "@intentic/testing/dom";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import ComposerStrips from "./ComposerStrips.vue";
import { STRIP_PRIORITY, STRIP_SEATS, stripsDrawn } from "./composerStrips";

// Pins the composerMore rule as carried to the strips over the box: the most pressing strip present stands alone against
// the box, the rest wait behind "N more", and opened they stand in priority order with the least pressing furthest away.

describe(`which strips stand over the composer`, () => {
    it(`draws the most pressing strip present alone, and counts the rest`, () => {
        expect(stripsDrawn([], false)).toEqual({ drawn: new Set(), folded: 0 });
        expect(stripsDrawn([`queue`], false)).toEqual({ drawn: new Set([`queue`]), folded: 0 });
        expect(stripsDrawn([`status`, `dock`, `queue`], false)).toEqual({ drawn: new Set([`dock`]), folded: 2 });
        // The reader's own press outranks what waits on them: an armed edit leads over the dock.
        expect(stripsDrawn([`dock`, `edit`], false)).toEqual({ drawn: new Set([`edit`]), folded: 1 });
    });

    it(`draws every strip present once opened`, () => {
        expect(stripsDrawn([`status`, `dock`, `queue`], true)).toEqual({ drawn: new Set([`dock`, `queue`, `status`]), folded: 0 });
    });

    it(`seats the least pressing furthest from the box`, () => {
        expect(STRIP_SEATS.at(-1)).toBe(STRIP_PRIORITY[0]);
        expect(STRIP_SEATS[0]).toBe(STRIP_PRIORITY.at(-1));
    });
});

describe(`the strips as drawn`, () => {
    const mount = async () => {
        // Which strips have something to say; the dock's frame is drawn either way and hides itself when it has no line.
        const showing = ref({ queue: true, status: true, dock: false, edit: false });
        const host = document.createElement(`div`);
        document.body.appendChild(host);
        const app = createApp(
            defineComponent(() => () =>
                h(ComposerStrips, null, {
                    edit: () => (showing.value.edit ? [h(`p`, `editing`)] : []),
                    dock: () => [h(`section`, { style: showing.value.dock ? `` : `display: none` }, `dock`)],
                    queue: () => (showing.value.queue ? [h(`p`, `queued`)] : []),
                    status: () => (showing.value.status ? [h(`p`, `status`)] : []),
                }),
            ),
        );
        app.mount(host);
        const settle = async (): Promise<void> => {
            await nextTick();
            // The strips are read once a frame, in the frame that draws them.
            await new Promise((resolve) => requestAnimationFrame(resolve));
            await nextTick();
        };
        await settle();
        const drawn = (): string[] =>
            [...host.querySelectorAll<HTMLElement>(`[data-strip]`)].filter((seat) => !seat.classList.contains(`hidden`) && seat.textContent !== ``).map((seat) => seat.dataset[`strip`] ?? ``);
        const more = (): HTMLButtonElement | null => host.querySelector(`[data-strips-more]`);
        return { showing, drawn, more, settle, unmount: () => app.unmount() };
    };

    it(`stands the most pressing strip alone, opens the rest on "N more", and follows a strip that arrives`, async () => {
        const strips = await mount();
        expect(strips.drawn()).toEqual([`queue`]);
        expect(strips.more()?.textContent).toContain(`1 more`);
        strips.more()?.click();
        await strips.settle();
        expect(strips.drawn()).toEqual([`status`, `queue`]);
        expect(strips.more()?.getAttribute(`aria-expanded`)).toBe(`true`);
        strips.more()?.click();
        await strips.settle();

        // The dock's frame showing a line outranks the queue; an armed edit outranks both.
        strips.showing.value = { ...strips.showing.value, dock: true };
        await strips.settle();
        expect(strips.drawn()).toEqual([`dock`]);
        expect(strips.more()?.textContent).toContain(`2 more`);
        strips.showing.value = { ...strips.showing.value, edit: true };
        await strips.settle();
        expect(strips.drawn()).toEqual([`edit`]);

        // One strip left: nothing to fold, no affordance.
        strips.showing.value = { queue: false, status: false, dock: false, edit: true };
        await strips.settle();
        expect(strips.drawn()).toEqual([`edit`]);
        expect(strips.more()).toBeNull();
        strips.unmount();
    });
});
