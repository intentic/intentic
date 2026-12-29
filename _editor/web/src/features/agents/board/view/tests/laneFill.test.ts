import "@intentic/testing/dom";
import { SETTLES, stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { useLaneFills } from "../laneFill";

const FRAME_MS = 17;

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    unstubAllGlobals();
});

const mountLane = (first: number) => {
    const held = ref(first);
    const view = ref({ archive: false });
    const board = ref<HTMLElement>();
    const revealed: number[] = [];
    const cut = ref(false);
    const cards = (): FleetAgent[] => Array.from({ length: held.value }, (_unused, at) => ({ id: `${at}` }) as FleetAgent);
    const words = ref(``);
    let fill!: ReturnType<typeof useLaneFills>[`fills`][`finished`];
    let reveal!: ReturnType<typeof useLaneFills>[`reveal`];
    const Lane = defineComponent(() => {
        const lanes = useLaneFills({
            board,
            view,
            words,
            groupsFor: (lane) => (lane === `finished` ? [{ key: `lane`, shown: cards(), headed: false }] : []),
            above: () => [],
            across: () => 1,
            docked: () => 0,
            cut: () => cut.value,
            reveal: async () => {
                await nextTick();
                revealed.push(drawn());
            },
        });
        fill = lanes.fills.finished;
        reveal = lanes.reveal;
        return () => {
            const rest = fill.rest(cards());
            return h(`div`, { ref: board }, [
                h(`section`, { "data-lane": `finished` }, [
                    ...fill.drawn(cards()).map((card) => h(`div`, { key: card.id, "data-fold-unit": `` })),
                    rest > 0 ? h(`div`, { ref: (el) => fill.attachSpacer(el as Element | null), "data-rest": rest }) : undefined,
                ]),
            ]);
        };
    });
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp(Lane);
    app.mount(el);
    const drawn = (): number => el.querySelectorAll(`[data-fold-unit]`).length;
    const rest = (): number => Number(el.querySelector<HTMLElement>(`[data-rest]`)?.dataset[`rest`] ?? 0);
    const whole = (): Promise<void> =>
        waitFor(() => expect([drawn(), rest(), fill.filling.value]).toEqual([held.value, 0, false]), { ...SETTLES, interval: 5 });
    return { held, view, words, cut, fill, reveal, drawn, rest, whole, revealed };
};

it(`draws a screenful of a burst with the height of the rest held, then all of it`, async () => {
    const lane = mountLane(7);
    lane.held.value = 81;
    await nextTick();
    const first = lane.drawn();
    expect(first).toBeGreaterThanOrEqual(7);
    expect(first).toBeLessThan(20);
    expect(lane.rest()).toBeGreaterThan(0);
    expect(lane.fill.filling.value).toBe(true);
    await lane.whole();
    expect(lane.drawn()).toBe(81);
});

it(`draws everything at once for a card about to be scrolled to`, async () => {
    const lane = mountLane(7);
    lane.held.value = 81;
    await nextTick();
    expect(lane.drawn()).toBeLessThan(20);
    await lane.reveal(`80`);
    expect(lane.revealed).toEqual([81]);
});

it(`stops waiting for the lane to settle once the part not drawn yet is scrolled into sight`, async () => {
    // The lane never settles, so nothing but the spacer coming into sight can draw the rest.
    // The page's own frames keep their clock: one whose timer never fires asks for no other.
    const clock = globalThis.setTimeout;
    stubGlobal(`setTimeout`, (run: () => void, ms: number) => (ms < FRAME_MS ? clock(run, ms) : 0));
    // Nothing is laid out here, so where the spacer stands is said: under the window, until it is scrolled to.
    let top = 5000;
    const box = jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(() => new DOMRect(0, top, 100, 0));
    let told: (entries: readonly { isIntersecting: boolean }[]) => void = () => {};
    stubGlobal(
        `IntersectionObserver`,
        class {
            constructor(tell: typeof told) {
                told = tell;
            }
            observe(): void {}
            disconnect(): void {}
        },
    );
    try {
        const lane = mountLane(7);
        lane.held.value = 81;
        await nextTick();
        expect(lane.drawn()).toBeLessThan(20);
        top = 0;
        told([{ isIntersecting: true }]);
        await lane.whole();
        expect(lane.drawn()).toBe(81);
    } finally {
        box.mockRestore();
    }
});

it(`starts over in the archive, which shares no cards with the one it replaces`, async () => {
    const lane = mountLane(40);
    expect(lane.drawn()).toBe(40);
    lane.view.value = { archive: true };
    lane.held.value = 30;
    await nextTick();
    expect(lane.drawn()).toBeLessThan(20);
    await lane.whole();
    expect(lane.drawn()).toBe(30);
});

it(`shuts mid-fill back to the few it is handed`, async () => {
    const lane = mountLane(7);
    lane.held.value = 81;
    await nextTick();
    lane.held.value = 7;
    await nextTick();
    await nextTick();
    expect([lane.drawn(), lane.rest(), lane.fill.filling.value]).toEqual([7, 0, false]);
});

it(`starts over from what is in sight for every word it is asked, and lets go of the cards past it`, async () => {
    const lane = mountLane(9);
    lane.words.value = `/se`;
    lane.held.value = 79;
    await nextTick();
    const first = lane.drawn();
    expect(first).toBeLessThan(20);
    expect(lane.rest()).toBeGreaterThan(0);
    await lane.whole();
    expect(lane.drawn()).toBe(79);

    // As many cards as were drawn, but for other words: only a screenful of them is drawn for the letter.
    lane.words.value = `/sea`;
    lane.held.value = 70;
    await nextTick();
    expect(lane.drawn()).toBe(first);
    await lane.whole();
    expect(lane.drawn()).toBe(70);
});

it(`draws more of the same answer behind what is drawn, not in the task that brings it`, async () => {
    const lane = mountLane(9);
    lane.words.value = `/se`;
    lane.held.value = 30;
    await nextTick();
    const first = lane.drawn();
    lane.held.value = 34;
    await nextTick();
    expect(lane.drawn()).toBe(first);
    await lane.whole();
});

it(`gives a cleared lane back whole where the corner cuts it off its cards, and else as far as it was in sight`, async () => {
    const lane = mountLane(60);
    lane.words.value = `/se`;
    lane.held.value = 3;
    await nextTick();
    expect(lane.drawn()).toBe(3);

    lane.cut.value = true;
    lane.words.value = ``;
    lane.held.value = 60;
    await nextTick();
    expect(lane.drawn()).toBe(60);
});

it(`draws a result being stepped to and no more of the lane than that`, async () => {
    const lane = mountLane(9);
    lane.words.value = `/se`;
    lane.held.value = 79;
    await nextTick();
    const first = lane.drawn();
    await lane.reveal(`${first + 4}`);
    expect(lane.revealed).toEqual([first + 6]);
    // One riding under a card is not known to be under one that is drawn.
    await lane.reveal(`child`);
    expect(lane.revealed.at(-1)).toBe(79);
});
