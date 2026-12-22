import {
    defineComponent,
    Fragment,
    h,
    isVNode,
    nextTick,
    type PropType,
    shallowRef,
    type VNode,
    type VNodeArrayChildren,
    watch,
    withMemo,
} from "vue";
import { fillClock, nextStep } from "./fillClock.js";

// A LONG LIST OPENS ON WHAT IS IN SIGHT, AND DRAWS THE REST BEHIND IT. A list handed 150 rows at once (a tab pressed, a
// filter cleared, a page opened) mounted all of them in the press's own task: 150-440ms with the press unanswered, on
// every settings tab and extension that lists anything (the whole app measured in a production build, 2026-12-22), for a
// screenful the reader sees. So a burst of rows draws the first screenful and a spacer the height of the rest, which
// gives the scrollbar its length from the first frame; the others mount a few at a time while the page is idle, or on
// the next frame wherever the spacer comes into sight. Only drawing is held back: nothing about the list's data changes,
// and a second later every row is on the page.
//
// It wraps the rows where they are written, `<ListFill><Row v-for /></ListFill>`, and finds the `v-for` in what its slot
// drew. <RowGroup> wraps its own, so a list of rows needs nothing; a list drawn any other way is wrapped by hand. What is
// not a `v-for` (a note, a heading, a "show more") always draws. Lists that reach the thousands are windowed instead
// (the web app's useRowWindow), which also takes rows off the page again.

// More rows than this arriving together are filled in; fewer simply mount.
const BURST = 12;
// What a list draws at once when the lists drawn with it have taken the window's height already.
const ASIDE = 6;
// How many rows a step first tries, and how many it may grow to where they are cheap.
const FIRST_STEP = 6;
const STEP_MOST = 64;
// A row (px) until some are drawn to measure: the app's compact row, so a first screenful is never short.
const PITCH_PX = 40;
// Vue's marks on the fragment a `v-for` compiles to, with and without keys (PatchFlags in @vue/shared).
const UNKEYED = 256;
const LIST_FLAGS = 128 | UNKEYED;

// ONE SCREENFUL FOR EVERYTHING DRAWN TOGETHER, not one for each list: a page of five days, or of four groups, drew five
// screenfuls of rows for the one in sight. The lists of one pass over the page take their rows out of the same height,
// in the order they are drawn, which is top to bottom; the next pass starts over.
// allow(module-state): the height taken in the pass running now, about the window's own drawing and not a sandbox.
let taken = 0;
const takeRows = (fresh: number, pitch: number): number => {
    if (taken === 0) {
        queueMicrotask(() => {
            taken = 0;
        });
    }
    const room = Math.max(ASIDE, Math.ceil((globalThis.innerHeight - taken) / pitch) + 1);
    const rows = fresh <= BURST ? fresh : Math.min(fresh, room);
    taken += rows * pitch;
    return rows;
};

const isFragment = (node: unknown): node is VNode & { readonly children: VNodeArrayChildren } =>
    isVNode(node) && node.type === Fragment && Array.isArray(node.children);
const isList = (node: VNode): boolean => node.patchFlag > 0 && (node.patchFlag & LIST_FLAGS) !== 0;

// The name a row is told apart by: its key under the list it is in, or its place where the list has none (a `<slot v-for>`
// gives every row the same key, the slot's name).
const nameOf = (list: VNode, at: number, row: VNode, place: number): string =>
    `${at}:${String((list.patchFlag & UNKEYED) === 0 ? (row.key ?? place) : place)}`;

type EachRow = (row: VNode, name: string) => void;
const eachRow = (nodes: VNodeArrayChildren, each: EachRow, lists = { seen: 0 }): void => {
    for (const node of nodes) {
        if (!isFragment(node)) {
            continue;
        }
        if (!isList(node)) {
            eachRow(node.children, each, lists);
            continue;
        }
        const at = lists.seen++;
        node.children.forEach((row, place) => isVNode(row) && each(row, nameOf(node, at, row, place)));
    }
};

// The same row object drawn twice is a row Vue leaves alone (what `v-memo` does): a step then costs its new rows only, not
// a render of every row before them.
const kept = (row: VNode): VNode => (Reflect.has(row, `memo`) ? row : withMemo([], () => row, [], 0));

// The slot's own nodes with the rows held back left out, and the spacer where the first of them would stand.
const withoutHeld = (nodes: VNodeArrayChildren, now: ReadonlySet<string>, spacer: () => VNode): VNodeArrayChildren => {
    let lists = 0;
    let spaced = false;
    const rowsOf = (list: VNode & { readonly children: VNodeArrayChildren }): VNodeArrayChildren => {
        const at = lists++;
        const rows: VNodeArrayChildren = [];
        list.children.forEach((row, place) => {
            if (!isVNode(row)) {
                rows.push(row);
            } else if (now.has(nameOf(list, at, row, place))) {
                rows.push(kept(row));
            } else if (!spaced) {
                spaced = true;
                rows.push(spacer());
            }
        });
        return rows;
    };
    const cut = (within: VNodeArrayChildren): VNodeArrayChildren =>
        within.map((node) =>
            isFragment(node) ? h(Fragment, { key: node.key ?? undefined }, isList(node) ? rowsOf(node) : cut(node.children)) : node,
        );
    return cut(nodes);
};

// What a row stands on the page as: its element, or where it has no one of its own the next to it.
const elementOf = (row: VNode | undefined): Element | undefined => {
    const el: unknown = row?.el;
    return el instanceof Element ? el : el instanceof Node && el.nextSibling instanceof Element ? el.nextSibling : undefined;
};

const FillRows = defineComponent({
    name: `FillRows`,
    props: {
        nodes: { type: Array as PropType<VNode[]>, required: true },
        pitch: { type: Number, default: PITCH_PX },
        least: { type: Number, default: 0 },
    },
    setup(props) {
        // How many rows are drawn, from the top; unbounded at rest.
        const limit = shallowRef(Number.POSITIVE_INFINITY);
        const upTo = (): number => Math.max(limit.value, props.least);
        // The rows on the page now, which stay on it wherever a change of the list moves them.
        let drawn: ReadonlySet<string> = new Set();
        let first: VNode | undefined;
        let pitch = props.pitch;
        let spacer: Element | undefined;
        let size = FIRST_STEP;
        // The height a row adds, off all those above the spacer (also right where they stand two to a line). Read once, in the
        // first step, when the frame that drew them has laid them out: never as the rows are handed over, in the middle of
        // the press's own drawing, where it would have the browser lay the page out twice.
        let measured = false;
        const measure = (): void => {
            const from = elementOf(first);
            if (measured || from === undefined || spacer === undefined) {
                return;
            }
            measured = true;
            const height = spacer.getBoundingClientRect().top - from.getBoundingClientRect().top;
            pitch = height > 0 ? height / upTo() : pitch;
        };

        const clock = fillClock(() => {
            const started = performance.now();
            measure();
            const step = clock.stepOf(size);
            let total = 0;
            eachRow(props.nodes, () => total++);
            limit.value = upTo() + step >= total ? Number.POSITIVE_INFINITY : upTo() + step;
            void nextTick(() => {
                size = nextStep(step, performance.now() - started, STEP_MOST);
                if (limit.value !== Number.POSITIVE_INFINITY) {
                    clock.next();
                }
            });
        });
        const attach: typeof clock.attach = (el) => {
            spacer = el instanceof Element ? el : undefined;
            clock.attach(el);
        };

        // Before the render that would draw them, whatever handed the list its rows.
        watch(
            () => props.nodes,
            (nodes) => {
                let fresh = 0;
                eachRow(nodes, (_row, name) => {
                    fresh += drawn.has(name) ? 0 : 1;
                });
                // Handed over again while it is still filling: it goes on from where it was.
                if (fresh > BURST && limit.value !== Number.POSITIVE_INFINITY) {
                    return;
                }
                const rows = fresh === 0 ? 0 : takeRows(fresh, pitch);
                if (rows === fresh) {
                    clock.cancel();
                    limit.value = Number.POSITIVE_INFINITY;
                    return;
                }
                size = FIRST_STEP;
                measured = false;
                limit.value = rows;
                clock.moving();
                void nextTick(clock.next);
            },
            { immediate: true },
        );

        return () => {
            const now = new Set<string>();
            let at = 0;
            let held = 0;
            first = undefined;
            const open = limit.value === Number.POSITIVE_INFINITY;
            eachRow(props.nodes, (row, name) => {
                first ??= row;
                if (at++ < upTo() || drawn.has(name)) {
                    now.add(name);
                } else {
                    held += 1;
                }
            });
            drawn = now;
            if (open || held === 0) {
                return props.nodes;
            }
            return withoutHeld(props.nodes, now, () =>
                h(`div`, {
                    key: `fill-rest`,
                    ref: attach,
                    "aria-hidden": `true`,
                    "data-fill-rest": held,
                    style: { height: `${Math.round(held * pitch)}px`, width: `100%`, gridColumn: `1 / -1`, flex: `none` },
                }),
            );
        };
    },
});

/**
 * Draws the long `v-for` in its slot a screenful first and the rest behind it. `pitch` is the height (px) a row adds where
 * that is nothing like a list row's 40 (a tile is its height over the tiles to a line), so the first screenful is neither
 * three of them nor all. `least` is how many rows from the top must stand at once, for a list that opens scrolled to one.
 */
export const ListFill = defineComponent({
    name: `ListFill`,
    props: { pitch: { type: Number, default: PITCH_PX }, least: { type: Number, default: 0 } },
    // Its own component so that a step draws the rows held in `nodes` again, never the slot: a slot drawn again is new
    // rows all through, each of which Vue would have to render.
    setup(props, { slots }) {
        return () => h(FillRows, { nodes: slots[`default`]?.() ?? [], pitch: props.pitch, least: props.least });
    },
});
