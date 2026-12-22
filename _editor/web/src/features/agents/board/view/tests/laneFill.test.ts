import "@intentic/testing/dom";
import { SETTLES, stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { nextStep, useLaneFill } from "../laneFill";

// Pins how Finished draws many cards arriving at once: what is in sight on the press's own frame, the rest behind it with
// their height held, all of them in the end; a few cards simply mount, and a card about to be scrolled to is never missing.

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
    const cards = (): FleetAgent[] => Array.from({ length: held.value }, (_unused, at) => ({ id: `${at}` }) as FleetAgent);
    let fill!: ReturnType<typeof useLaneFill>;
    const Lane = defineComponent(() => {
        fill = useLaneFill({
            board,
            view,
            lanes: { groupsFor: (lane) => (lane === `finished` ? [{ key: `lane`, shown: cards() }] : []) },
            reveal: async () => {
                await nextTick();
                revealed.push(drawn());
            },
        });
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
    return { held, view, fill, drawn, rest, whole, revealed };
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

it(`mounts a few cards at once, as any arrival`, async () => {
    const lane = mountLane(7);
    lane.held.value = 15;
    await nextTick();
    expect([lane.drawn(), lane.rest(), lane.fill.filling.value]).toEqual([15, 0, false]);
});

it(`draws everything at once for a card about to be scrolled to`, async () => {
    const lane = mountLane(7);
    lane.held.value = 81;
    await nextTick();
    expect(lane.drawn()).toBeLessThan(20);
    await lane.fill.reveal(`80`);
    expect(lane.revealed).toEqual([81]);
});

it(`stops waiting for the lane to settle once the part not drawn yet is scrolled into sight`, async () => {
    // The lane never settles, so nothing but the spacer coming into sight can draw the rest.
    stubGlobal(`setTimeout`, () => 0);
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

it(`halves a step that overran its budget and grows one that did not`, () => {
    expect([nextStep(8, 20), nextStep(1, 20), nextStep(2, 1), nextStep(8, 1)]).toEqual([4, 1, 3, 8]);
});
