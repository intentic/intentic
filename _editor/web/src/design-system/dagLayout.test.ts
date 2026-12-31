import { type DagEdge, type DagNode, type DagPlacement, laneKey, layoutDag, layoutSignature, smoothPath, wrapLines } from "@intentic/ui/dag";

// DagGraph refits its viewport when this signature changes; lives here because @intentic/ui ships no test runner. Each
// case below is a way two graphs can differ without differing in node count, since a count is not an identity.

const node = (id: string): DagNode<undefined> => ({ id, data: undefined });
const card = (id: string, order: number): DagNode<undefined> => ({ ...node(id), order });
const edge = (from: string, to: string): DagEdge => ({ from, to });
const options = { direction: `LR` as const, nodeWidth: 208, nodeHeight: 64 };
const sig = (nodes: readonly DagNode<undefined>[], edges: readonly DagEdge[] = [], overrides = {}) =>
    layoutSignature(nodes as readonly DagNode<never>[], edges, { ...options, ...overrides });

// Spacing moves every node, so the fit must change with it; restating the default moves nothing, and neither does what
// only draws (a selection dims half the graph on every click).
it(`layoutSignature changes with what moves a card, and with nothing else`, () => {
    const plain = sig([node(`a`), node(`b`)], [edge(`a`, `b`)]);
    expect(sig([node(`a`), node(`b`)], [edge(`a`, `b`)], { nodeSep: 14 })).not.toBe(plain);
    expect(sig([node(`a`), node(`b`)], [edge(`a`, `b`)], { rankSep: 56 })).not.toBe(plain);
    expect(sig([node(`a`), node(`b`)], [edge(`b`, `a`)])).not.toBe(plain);
    expect(sig([node(`a`), node(`b`)], [edge(`a`, `b`)], { rankSep: 88, nodeSep: 28 })).toBe(plain);
    expect(
        sig(
            [{ ...node(`a`), dimmed: true, tooltip: `a tip` }, node(`b`)],
            [{ ...edge(`a`, `b`), dimmed: true, accent: `text-warning`, kind: `dev` }],
        ),
    ).toBe(plain);
});

// Corrects two things dagre gets wrong on its own: it drifts a root rightward under the jobs it feeds, and it spreads a
// rank enough to inflate a diagram's width unnecessarily.
describe(`layoutDag`, () => {
    const place = (nodes: readonly DagNode<undefined>[], edges: readonly DagEdge[]): DagPlacement =>
        layoutDag(nodes as readonly DagNode<never>[], edges, options);
    const placeDown = (nodes: readonly DagNode<undefined>[], edges: readonly DagEdge[]): DagPlacement =>
        layoutDag(nodes as readonly DagNode<never>[], edges, { ...options, direction: `TB` });
    const columnOf = (placed: DagPlacement, id: string): number => Math.round(placed.nodes.get(id)?.x ?? Number.NaN);
    const topOf = (placed: DagPlacement, id: string): number => Math.round(placed.nodes.get(id)?.y ?? Number.NaN);

    it(`starts every column at the same top, and never overlaps two cards in one`, () => {
        const placed = place([node(`a`), node(`b`), node(`c`), node(`d`)], [edge(`a`, `b`), edge(`a`, `c`), edge(`a`, `d`)]);
        const columns = new Map<number, string[]>();
        for (const id of [`a`, `b`, `c`, `d`]) {
            const column = columnOf(placed, id);
            columns.set(column, [...(columns.get(column) ?? []), id]);
        }
        expect(columns.size).toBe(2);
        for (const members of columns.values()) {
            const tops = members.map((id) => topOf(placed, id)).toSorted((one, other) => one - other);
            expect(tops[0]).toBe(0);
            // Consecutive cards are at least a card apart, so a column is a stack rather than a pile.
            for (const [index, top] of tops.slice(1).entries()) {
                expect(top - (tops[index] ?? 0)).toBeGreaterThanOrEqual(options.nodeHeight);
            }
        }
    });

    // An edge keeps its source's row and turns once, at the end, so a fan-out's lines overlap into one stroke near the
    // source and peel apart near their targets. Turning at the target's row instead would run the stroke across the
    // whole diagram.
    it(`keeps its source's row and turns once, in the gutter before its target`, () => {
        // `z` leads to `b`, so it takes the top of the first column and `a` the row below, which nothing stands on.
        const placed = place([node(`a`), node(`z`), node(`b`), node(`c`)], [edge(`z`, `b`), edge(`b`, `c`), edge(`a`, `c`)]);
        expect(topOf(placed, `a`)).toBeGreaterThan(topOf(placed, `b`));
        const turns = placed.lanes.get(laneKey(`a`, `c`)) ?? [];
        expect(turns).toHaveLength(1);
        // On `a`'s row, not `c`'s, and in the last gutter, past `b`'s column.
        expect(turns[0]?.y).toBe(topOf(placed, `a`) + options.nodeHeight / 2);
        expect(turns[0]?.x).toBeGreaterThan(columnOf(placed, `b`) + options.nodeWidth);
    });

    // A line crossing a card's face reads as going through it, whatever the z-order says. Where its row is blocked, an
    // edge steps into a lane early and back out late, keeping the detour as short as the obstruction.
    it(`steps around a card standing on its row, and back onto it after`, () => {
        // Two cards in the middle column leave a gap between them; `a` and the first of them share a row.
        const placed = place([node(`a`), node(`b1`), node(`b2`), node(`d`)], [edge(`a`, `b1`), edge(`a`, `b2`), edge(`a`, `d`), edge(`b1`, `d`)]);
        const turns = placed.lanes.get(laneKey(`a`, `d`)) ?? [];
        expect(turns).toHaveLength(2);
        const clear = (point: { readonly y: number }): boolean =>
            [`b1`, `b2`].every((id) => point.y <= topOf(placed, id) || point.y >= topOf(placed, id) + options.nodeHeight);
        expect(turns.every(clear)).toBe(true);
        // The lane stays inside the picture; routing above the topmost card would be free but wrong.
        expect(turns.every((point) => point.y > topOf(placed, `b1`))).toBe(true);
    });

    // A forge draws a run its own way; a caller reproducing that picture fixes every card's place, and the layout keeps
    // it exactly, even where its own pass would have chosen otherwise.
    it(`stacks each column in the caller's order when every node carries one`, () => {
        // `dead` above `feeder` is the opposite of what the layout's own pass picks (see above).
        const placed = place(
            [card(`root`, 0), card(`dead`, 0), card(`feeder`, 1), card(`tail`, 0)],
            [edge(`root`, `dead`), edge(`root`, `feeder`), edge(`feeder`, `tail`)],
        );
        expect(topOf(placed, `dead`)).toBe(0);
        expect(topOf(placed, `feeder`)).toBe(options.nodeHeight + 28);
        // Columns are still dependency depth, one card's width and one gap apart.
        expect(columnOf(placed, `root`)).toBe(0);
        expect(columnOf(placed, `feeder`)).toBe(options.nodeWidth + 88);
        expect(columnOf(placed, `tail`)).toBe(2 * (options.nodeWidth + 88));
    });

    // A turn taken at a short card's own edge would run across the taller card beside it in its row.
    it(`turns below the whole row, not just below its own card`, () => {
        const sized = (id: string, order: number, box: { height?: number; width?: number } = {}): DagNode<undefined> => ({
            ...node(id),
            order,
            ...box,
        });
        // `b1` is wide enough to stand under `a`, so the line from `a` to `d` has to step sideways before it drops.
        const placed = placeDown(
            [sized(`a`, 0), sized(`tall`, 1, { height: 240 }), sized(`b1`, 0, { width: 400 }), sized(`b2`, 1), sized(`d`, 0)],
            [edge(`a`, `b1`), edge(`tall`, `b2`), edge(`a`, `d`), edge(`b1`, `d`), edge(`b2`, `d`)],
        );
        const turns = placed.lanes.get(laneKey(`a`, `d`)) ?? [];
        expect(turns).toHaveLength(2);
        expect(turns.every((point) => point.y > topOf(placed, `tall`) + 240)).toBe(true);
    });

    // A stage too wide for the frame wraps, each line drawn as a rank of its own a gutter below the one before. The cards
    // nothing waits on go first, so the one the next stage waits on sits on the last line, right above it.
    it(`wraps a row too wide for the frame, putting what the next row waits on last`, () => {
        const cards: readonly DagNode<undefined>[] = [card(`root`, 0), card(`a`, 0), card(`b`, 1), card(`c`, 2), card(`tail`, 0)];
        const placed = layoutDag(
            // SAFETY: the layout never reads a node's payload, so an undefined one stands in for any.
            cards as readonly DagNode<never>[],
            [edge(`root`, `a`), edge(`root`, `b`), edge(`root`, `c`), edge(`a`, `tail`)],
            { ...options, direction: `TB`, wrapAt: 2 * options.nodeWidth + 28 },
        );
        const rowGap = options.nodeHeight + 88;
        expect(topOf(placed, `b`)).toBe(rowGap);
        expect(topOf(placed, `c`)).toBe(rowGap);
        expect(topOf(placed, `a`)).toBe(2 * rowGap);
        expect(topOf(placed, `tail`)).toBe(3 * rowGap);
    });

    // A frame far wider than the run it holds: the host centres the picture's box, so room counted in that no card or line
    // stands in put a run of two short branches 150px right of the middle.
    it(`boxes the picture alone, however wide the frame it may wrap to`, () => {
        const cards: readonly DagNode<undefined>[] = [card(`install`, 0), card(`check`, 0), card(`unit`, 1), card(`build`, 0), card(`e2e`, 0), card(`deploy`, 0)];
        const wires = [edge(`install`, `check`), edge(`install`, `unit`), edge(`check`, `build`), edge(`build`, `e2e`), edge(`e2e`, `deploy`), edge(`unit`, `deploy`)];
        // SAFETY: the layout never reads a node's payload, so an undefined one stands in for any.
        const placed = layoutDag(cards as readonly DagNode<never>[], wires, { ...options, direction: `TB`, wrapAt: 8 * options.nodeWidth });
        const lefts = [...placed.nodes.values()].map((at) => at.x);
        expect(placed.extent.x).toBe(0);
        expect(Math.min(...lefts)).toBeCloseTo(0);
        expect(Math.max(...lefts) + options.nodeWidth).toBeCloseTo(placed.extent.width);
    });

    // A line drawn across a card reads as going through it. An edge that skips rows gets a lane kept free in every row
    // it passes, so the cards there move aside for it rather than it squeezing between them.
    it(`keeps a lane free through every row a long edge passes`, () => {
        const placed = placeDown(
            [card(`a`, 0), card(`b1`, 0), card(`b2`, 1), card(`d`, 0)],
            [edge(`a`, `b1`), edge(`a`, `b2`), edge(`b1`, `d`), edge(`a`, `d`)],
        );
        const [passing] = placed.lanes.get(laneKey(`a`, `d`)) ?? [];
        const lane = passing?.x ?? Number.NaN;
        for (const id of [`b1`, `b2`]) {
            const left = columnOf(placed, id);
            expect(lane < left - 6 || lane > left + options.nodeWidth + 6).toBe(true);
        }
    });

    // The caller's order is where the layout starts, not where it must end: two chains drawn crossed come out side by
    // side.
    it(`reorders a row whose caller order crosses lines it need not`, () => {
        const placed = place([card(`a1`, 0), card(`b1`, 1), card(`b2`, 0), card(`a2`, 1)], [edge(`a1`, `a2`), edge(`b1`, `b2`)]);
        expect(topOf(placed, `a2`) < topOf(placed, `b2`)).toBe(topOf(placed, `a1`) < topOf(placed, `b1`));
    });

    it(`still lays out a graph with a cycle in it`, () => {
        // Depth is undefined around a cycle, so the node it would leave unplaced is cut loose and placed from whatever
        // dependency did resolve. What must not happen is nothing being placed.
        const placed = place([node(`a`), node(`b`), node(`c`), node(`d`)], [edge(`a`, `b`), edge(`b`, `c`), edge(`c`, `a`), edge(`c`, `d`)]);
        expect(columnOf(placed, `a`)).toBeLessThan(columnOf(placed, `b`));
        expect(columnOf(placed, `b`)).toBeLessThan(columnOf(placed, `c`));
        expect(columnOf(placed, `c`)).toBeLessThan(columnOf(placed, `d`));
    });
});

// The same route as lanePath with no corner on it: where the line changes lane it sweeps across the gutter in one
// S-curve, so it leaves its card and enters the next along the flow, and a fan-out opens from one point.
describe(`smoothPath`, () => {
    it(`never sweeps back past its own source when the gutter is wider than the room`, () => {
        // The turn sits 20px past the source: the sweep is 40px long rather than the gutter's 80.
        expect(smoothPath({ x: 0, y: 0 }, { x: 300, y: 100 }, [{ x: 20, y: 0 }], 80)).toBe(`M 0 0 C 20 0 20 100 40 100 L 300 100`);
    });
});

// A stage wider than the frame wraps rather than shrinking every name: onto as few lines as fit, split where the
// longest line comes out shortest, in its own order.
it.each([
    [`as few lines as fit, the longer first`, Array.from({ length: 7 }, () => 100), 500, [0, 0, 0, 0, 1, 1, 1]],
    [`evenly rather than leaving one card on the last`, Array.from({ length: 6 }, () => 96), 600, [0, 0, 0, 1, 1, 1]],
    [`by width, not by count`, [300, 300, 100, 100], 450, [0, 1, 2, 2]],
])(`wrapLines splits %s`, (_how, widths, frame, lines) => {
    expect(wrapLines(widths, frame, 24)).toEqual(lines);
});
