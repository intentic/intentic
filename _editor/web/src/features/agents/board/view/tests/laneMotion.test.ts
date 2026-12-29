import "@intentic/testing/dom";
import { FOLD_MS } from "@intentic/ui/motion";
import { stubReducedMotion } from "@intentic/ui/testing";
import { type App, createApp, defineComponent, h, nextTick, ref, shallowRef, type VNode } from "vue";
import type { FleetLane } from "../../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { fleetAgent } from "../../../../../testing/fleetAgent";
import { LANE_ORDER } from "../laneGroups";
import { useLaneMotion } from "../laneMotion";

const lanesOf = (active: string[], finished: string[]): Record<FleetLane, FleetAgent[]> => ({
    attention: [],
    active: active.map((id) => fleetAgent(id)),
    finished: finished.map((id) => fleetAgent(id)),
});
const Card = defineComponent({
    props: { id: { type: String, required: true } },
    setup: (props) => () => h(`div`, { "aria-label": props.id }),
});

const animations: { readonly id: string | null; readonly keyframes: Keyframe[]; readonly duration: unknown }[] = [];
// What moved and from where: the flight's `transform`, a slide's `translate`; the flight's lift, on an effect of its own, has neither.
const moved = () =>
    animations.flatMap(({ id, keyframes, duration }) => {
        const from = keyframes[0]![`transform`] ?? keyframes[0]![`translate`];
        return from === undefined ? [] : [{ id, from, duration }];
    });
let app: App | undefined;
// Where the fake layout stands an element, all of them 300 by 100; a test may redraw it.
let place: (el: Element) => { left: number; top: number };

beforeEach(() => {
    animations.length = 0;
    // jsdom neither lays out nor animates.
    Object.defineProperty(Element.prototype, `animate`, {
        configurable: true,
        value(this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions): Animation {
            animations.push({ id: this.getAttribute(`aria-label`), keyframes, duration: options.duration });
            return { onfinish: null } as unknown as Animation;
        },
    });
    place = (el) => {
        const section = el.closest<HTMLElement>(`section[data-lane]`);
        return {
            left: LANE_ORDER.indexOf(section?.dataset[`lane`] as FleetLane) * 300,
            top: section === null ? 0 : [...section.children].indexOf(el) * 100,
        };
    };
    jest.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(function (this: Element) {
        const { left, top } = place(this);
        return new DOMRect(left, top, 300, 100);
    });
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    Reflect.deleteProperty(Element.prototype, `animate`);
    jest.restoreAllMocks();
});

type Motion = ReturnType<typeof useLaneMotion>;
// A board drawn the way AgentsView draws it, each card a component registered through its `:ref`.
const mountBoard = (initial: Record<FleetLane, FleetAgent[]>, lane: (motion: Motion, agents: FleetAgent[], shift: number) => VNode[]) => {
    // What opens above the cards and stands them lower (a tray, a card come back).
    const shift = ref(0);
    const host = {
        lanes: shallowRef(initial),
        filtering: ref(false),
        drag: { draggedId: ref<string | undefined>(undefined), dragging: ref(false) },
        folds: () => String(shift.value),
    };
    const root = document.createElement(`div`);
    document.body.replaceChildren(root);
    let registered: Motion | undefined;
    app = createApp(
        defineComponent(() => {
            const motion = (registered = useLaneMotion(host));
            return () => LANE_ORDER.map((key) => h(`section`, { key, "data-lane": key }, lane(motion, host.lanes.value[key], shift.value)));
        }),
    );
    app.mount(root);
    return { host, shift, cardEl: (id: string) => root.querySelector<HTMLElement>(`[aria-label="${id}"]`)!, elementOf: (id: string) => registered!.elementOf(id) };
};
const cardOf = (motion: Motion, id: string): VNode => h(Card, { key: id, id, ref: (el) => motion.setCardEl(id, el) });
const unitOf = (motion: Motion, id: string, ...tray: VNode[]): VNode => h(`div`, { key: id, "data-fold-unit": ``, "aria-label": `unit ${id}` }, [cardOf(motion, id), ...tray]);

describe(`cards on their own`, () => {
    const drawn = (initial: Record<FleetLane, FleetAgent[]>) => mountBoard(initial, (motion, agents) => agents.map((agent) => cardOf(motion, agent.id)));

    it(`forgets a card whose render removed it`, async () => {
        const { host, elementOf } = drawn(lanesOf([`a1`], []));
        expect(elementOf(`a1`)).toBeInstanceOf(HTMLElement);
        host.lanes.value = lanesOf([], []);
        await nextTick();
        expect(elementOf(`a1`)).toBeUndefined();
    });

    it(`flies a card into its new lane, hiding the copy it leaves, and closes the ranks behind it`, async () => {
        const { host, cardEl, elementOf } = drawn(lanesOf([`a1`, `a2`], []));
        const leaving = cardEl(`a1`);
        host.lanes.value = lanesOf([`a2`], [`a1`]);
        await nextTick();
        expect(elementOf(`a1`)).toBe(cardEl(`a1`));
        expect(leaving.style.opacity).toBe(`0`);
        expect(moved()).toEqual([
            { id: `a1`, from: `translate3d(-300px, 0px, 0) scale(1.02)`, duration: 260 },
            { id: `a2`, from: `0 100px`, duration: FOLD_MS },
        ]);
    });

    it(`flies nothing in from nowhere: a card that was folded away appears where it now is`, async () => {
        const { host, cardEl } = drawn(lanesOf([], [`a1`]));
        cardEl(`a1`).getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
        host.lanes.value = lanesOf([`a1`], []);
        await nextTick();
        expect(moved()).toEqual([]);
    });

    it(`leaves the ranks alone under a filter, and never moves the card in the pointer's hand`, async () => {
        const { host } = drawn(lanesOf([`a1`, `a2`, `a3`], []));
        host.filtering.value = true;
        host.drag.draggedId.value = `a1`;
        host.drag.dragging.value = true;
        host.lanes.value = lanesOf([`a2`, `a3`], [`a1`]);
        await nextTick();
        expect(animations).toEqual([]);
    });

    it(`moves nothing for a reader who asked for less motion`, async () => {
        const restore = stubReducedMotion(true);
        const { host } = drawn(lanesOf([`a1`, `a2`], []));
        host.lanes.value = lanesOf([`a2`], [`a1`]);
        await nextTick();
        expect(animations).toEqual([]);
        restore();
    });

    // A running slide holds a compositor layer per card. jsdom's window is 768px tall, so the eighth card is the last in it.
    it(`slides only the cards in sight, however long the lane behind them`, async () => {
        const rest = Array.from({ length: 40 }, (_, at) => `b${at}`);
        const { host } = drawn(lanesOf([`a1`, ...rest], []));
        host.lanes.value = lanesOf(rest, [`a1`]);
        await nextTick();
        expect(moved().flatMap(({ id }) => (id === `a1` ? [] : [id]))).toEqual(rest.slice(0, 8));
    });
});

it(`slides the cards below a tray that opened, each carrying the rows riding under it`, async () => {
    const { shift } = mountBoard(lanesOf([`a1`, `a2`], []), (motion, agents, by) =>
        agents.map((agent, at) => h(unitOf(motion, agent.id, ...(at === 1 ? [cardOf(motion, `a2 child`)] : [])), { "data-top": at * (100 + by) })),
    );
    place = (el) => ({ left: 300, top: Number(el.closest(`[data-fold-unit]`)?.getAttribute(`data-top`)) + (el.getAttribute(`aria-label`) === `a2 child` ? 30 : 0) });
    shift.value = 50;
    await nextTick();
    expect(moved()).toEqual([{ id: `unit a2`, from: `0 -50px`, duration: FOLD_MS }]);
});

// A group as LaneGroupBlock draws it: a head and its rows on one panel, 40 above them.
describe(`a group's panel`, () => {
    const routines = (order: string[]) => {
        const board = mountBoard(lanesOf([], order), (motion, agents, by) =>
            agents.length === 0 ? [] : [h(`div`, { "data-lane-panel": ``, "aria-label": `routines`, "data-top": by }, agents.map((agent) => unitOf(motion, agent.id)))],
        );
        place = (el) => {
            const unit = el.closest(`[data-fold-unit]`);
            const top = Number(el.closest(`[data-lane-panel]`)?.getAttribute(`data-top`));
            return { left: 600, top: unit === null ? top : top + 40 + [...unit.parentElement!.children].indexOf(unit) * 100 };
        };
        return board;
    };

    it(`slides with its head and plate as one, no row on its own`, async () => {
        const { shift } = routines([`r1`, `r2`]);
        shift.value = 90;
        await nextTick();
        expect(moved()).toEqual([{ id: `routines`, from: `0 -90px`, duration: FOLD_MS }]);
    });

    it(`stays where it stands when a new run reorders its rows`, async () => {
        const { host } = routines([`r1`, `r2`]);
        host.lanes.value = lanesOf([], [`r2`, `r1`]);
        await nextTick();
        expect(moved()).toEqual([
            { id: `unit r1`, from: `0 -100px`, duration: FOLD_MS },
            { id: `unit r2`, from: `0 100px`, duration: FOLD_MS },
        ]);
    });

    // Folded, it has no row to be found by, and jumped to its place under cards still sliding to theirs.
    it(`slides under the cards closing ranks over it while it is folded`, async () => {
        const { host } = mountBoard(lanesOf([`a1`, `a2`], []), (motion, agents) => [
            ...agents.map((agent) => unitOf(motion, agent.id)),
            h(`div`, { "data-lane-panel": ``, "aria-label": `folded` }),
        ]);
        place = (el) => {
            const row = el.closest(`[data-fold-unit], [data-lane-panel]`)!;
            return { left: 300, top: [...row.parentElement!.children].indexOf(row) * 100 };
        };
        host.lanes.value = lanesOf([`a2`], []);
        await nextTick();
        expect(moved().filter(({ id }) => id === `folded`)).toEqual([{ id: `folded`, from: `0 100px`, duration: FOLD_MS }]);
    });
});
