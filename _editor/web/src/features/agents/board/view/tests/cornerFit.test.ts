import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { nextTick, ref } from "vue";
import { inSetup } from "../../../../../testing/inSetup";
import type { BoardView } from "../boardView";
import { useCornerFit } from "../cornerFit";

// What the lane does with the reader's place as the corner takes its room back: the DOM lays nothing out, so the scroll a
// closing report would bring down is played here.

const view = (all: boolean): BoardView => ({ archive: false, all, shown: 50, purged: false, beyond: false });

// Finished listing all of its cards, and scrolled by the reader.
const scrolledLane = async () => {
    const box = document.createElement(`div`);
    document.body.replaceChildren(box);
    // Room enough for what it holds, once it lists no more.
    Object.defineProperty(box, `offsetHeight`, { value: 500 });
    const home = jest.fn();
    Object.assign(box, { scrollTo: home });
    const shown = ref(view(true));
    const { result: fit } = inSetup(() =>
        useCornerFit({ drawn: () => true, narrow: ref(false), view: shown, filtering: ref(false), hiddenFinished: ref(0), tailRow: () => false, beside: () => undefined }),
    );
    fit.attach(box);
    await nextTick();
    const scroll = (to: number): void => {
        box.scrollTop = to;
        box.dispatchEvent(new Event(`scroll`));
    };
    scroll(120);
    return { fit, home, scroll, shrink: () => (shown.value = view(false)) };
};

it(`gives the corner its room back at once, and scrolls until what closes has let the lane down to its top`, async () => {
    const { fit, scroll, shrink } = await scrolledLane();
    expect([fit.crowded.value, fit.cards.value.includes(`overflow-y-auto`)]).toEqual([true, true]);
    shrink();
    await waitFor(() => expect(fit.crowded.value).toBe(false));
    expect(fit.cards.value).toContain(`overflow-y-auto`);
    scroll(40);
    expect(fit.cards.value).toContain(`overflow-y-auto`);
    scroll(0);
    expect(fit.cards.value).not.toContain(`overflow-y-auto`);
});

it(`brings home a lane that stands still short of its top with all its room back`, async () => {
    const { home, shrink } = await scrolledLane();
    shrink();
    await waitFor(() => expect(home).toHaveBeenCalledWith({ top: 0, behavior: expect.any(String) }));
});
