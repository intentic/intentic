import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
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

// A stage keeps the page being left in the document until the next is whole, and a card's transition can end there.
it(`reads nothing for a card's transition that ends once the board is gone`, async () => {
    const Board = defineComponent(() => {
        const { scroller, grid, attach } = useCornerFit({
            drawn: () => true,
            narrow: ref(false),
            view: ref(view(false)),
            filtering: ref(false),
            hiddenFinished: ref(0),
            tailRow: () => false,
            beside: () => undefined,
        });
        return () => h(`div`, { ref: scroller }, [h(`div`, { ref: grid }, [h(`div`, { ref: attach, "data-lane-box": `` })])]);
    });
    const host = document.createElement(`div`);
    document.body.replaceChildren(host);
    const app = createApp(Board);
    app.mount(host);
    await nextTick();
    // The read mounting asked for has run: one still due would hold back any other.
    await new Promise((drawn) => requestAnimationFrame(drawn));
    await new Promise((drawn) => requestAnimationFrame(drawn));
    const box = host.querySelector(`[data-lane-box]`);
    app.unmount();
    const frames = jest.spyOn(globalThis, `requestAnimationFrame`);
    try {
        box?.dispatchEvent(new Event(`transitionend`));
        expect(box).not.toBeNull();
        expect(frames).not.toHaveBeenCalled();
    } finally {
        frames.mockRestore();
    }
});
