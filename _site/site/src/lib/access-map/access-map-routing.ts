// Local SVG routing arithmetic for AccessMapFigure: lays clean rounded-elbow bus lines and circular box-edge sockets
// from measured card rectangles, matching the editor's MapStage geometry without coupling to Vue.

export interface MapRect {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}

export interface MapPoint {
    readonly x: number;
    readonly y: number;
}

export type EdgeState = "rest" | "on" | "off";

export interface RoutedEdge {
    readonly key: string;
    readonly d: string;
    readonly kind: "entry" | "reach";
    readonly state: EdgeState;
    readonly dashed: boolean;
}

export interface RoutedSocket {
    readonly key: string;
    readonly x: number;
    readonly y: number;
    readonly state: EdgeState;
}

export interface MapWireLayout {
    readonly box: MapRect;
    readonly clusters: readonly {
        readonly key: string;
        readonly principals: readonly { readonly id: string; readonly rect: MapRect }[];
    }[];
    readonly groups: readonly {
        readonly key: string;
        readonly rect: MapRect;
        readonly items: readonly { readonly id: string; readonly rect: MapRect }[];
    }[];
}

export interface MapWireLighting {
    readonly principals: readonly string[];
    readonly nodes: Readonly<Record<string, string | undefined>>;
    readonly wires: Readonly<Record<string, string | undefined>>;
}

export interface MapWireDrawing {
    readonly edges: readonly RoutedEdge[];
    readonly sockets: readonly RoutedSocket[];
}

const DOOR_GAP = 22;
const PORT_GAP = 16;
const LANE_GAP = 8;
const LANE_INSET = 6;
const ORDER: Record<EdgeState, number> = { off: 0, rest: 1, on: 2 };

const round = (value: number): number => Math.round(value * 10) / 10;
const midY = (rect: MapRect): number => (rect.top + rect.bottom) / 2;
const stateOf = (lit: boolean, focused: boolean): EdgeState => (!focused ? "rest" : lit ? "on" : "off");

/** Spreads socket coordinates along a box edge, keeping at least `gap` between neighbours and staying inside the corners. */
export const portsAlong = (wanted: readonly number[], from: number, to: number, gap: number): number[] => {
    const inset = Math.min(gap, (to - from) / 2);
    const low = from + inset;
    const high = to - inset;
    const placed: number[] = [];
    for (const want of wanted) {
        const previous = placed.at(-1);
        const floor = previous === undefined ? low : previous + gap;
        placed.push(Math.max(floor, Math.min(high, want)));
    }
    for (let index = placed.length - 1; index >= 0; index -= 1) {
        const next = placed[index + 1];
        const ceiling = next === undefined ? high : next - gap;
        placed[index] = Math.max(low, Math.min(placed[index] ?? low, ceiling));
    }
    return placed;
};

/** Horizontal-vertical-horizontal bus elbow with rounded corners; falls back to a straight line when level. */
export const elbow = (from: MapPoint, to: MapPoint, spine: number, radius = 10): string => {
    const rise = to.y - from.y;
    if (Math.abs(rise) < 0.5) {
        return `M${round(from.x)} ${round(from.y)} H${round(to.x)}`;
    }
    const r = Math.min(radius, Math.abs(rise) / 2, Math.abs(spine - from.x), Math.abs(to.x - spine));
    const down = Math.sign(rise);
    const out = Math.sign(spine - from.x);
    const onward = Math.sign(to.x - spine);
    return [
        `M${round(from.x)} ${round(from.y)}`,
        `H${round(spine - out * r)}`,
        `Q${round(spine)} ${round(from.y)} ${round(spine)} ${round(from.y + down * r)}`,
        `V${round(to.y - down * r)}`,
        `Q${round(spine)} ${round(to.y)} ${round(spine + onward * r)} ${round(to.y)}`,
        `H${round(to.x)}`,
    ].join(" ");
};

const verticalMid = (rects: readonly MapRect[]): number => {
    const low = Math.min(...rects.map((rect) => rect.top));
    const high = Math.max(...rects.map((rect) => rect.bottom));
    return (low + high) / 2;
};

/** Assigns each cluster its own vertical gutter lane, longest travel nearest the box to prevent crossings. */
const lanesFor = (
    entries: readonly { readonly key: string; readonly rects: readonly MapRect[] }[],
    anchors: ReadonlyMap<string, number>,
    near: number,
    far: number,
): Map<string, number> => {
    const room = Math.abs(far - near) - 2 * LANE_INSET;
    const gap = entries.length <= 1 ? 0 : Math.max(2, Math.min(LANE_GAP, room / (entries.length - 1)));
    const away = Math.sign(far - near);
    const travel = (entry: { readonly key: string; readonly rects: readonly MapRect[] }): number =>
        Math.abs(verticalMid(entry.rects) - (anchors.get(entry.key) ?? 0));
    const ranked = [...entries].sort((left, right) => travel(right) - travel(left));
    return new Map(ranked.map((entry, index) => [entry.key, near + away * (LANE_INSET + index * gap)]));
};

/** Wide 3-column layout: elbow bus wires from each principal and to each outward resource, through box-edge sockets. */
export const computeWideWires = (layout: MapWireLayout, lighting: MapWireLighting | undefined): MapWireDrawing => {
    const { box, clusters, groups } = layout;
    const focused = lighting !== undefined;

    const clusterMeta = clusters.filter((cluster) => cluster.principals.length > 0);
    const doorYs = portsAlong(
        clusterMeta.map((cluster) => verticalMid(cluster.principals.map((principal) => principal.rect))),
        box.top,
        box.bottom,
        DOOR_GAP,
    );
    const doors = new Map(clusterMeta.map((cluster, index) => [cluster.key, doorYs[index] ?? midY(box)]));
    const principalsRight = Math.max(...clusterMeta.flatMap((cluster) => cluster.principals.map((principal) => principal.rect.right)), box.left - 48);
    const leftLanes = lanesFor(
        clusterMeta.map((cluster) => ({ key: cluster.key, rects: cluster.principals.map((principal) => principal.rect) })),
        doors,
        box.left,
        principalsRight,
    );

    const groupMeta = groups.filter((group) => group.items.length > 0);
    const portYs = portsAlong(
        groupMeta.map((group) => midY(group.rect)),
        box.top,
        box.bottom,
        PORT_GAP,
    );
    const ports = new Map(groupMeta.map((group, index) => [group.key, portYs[index] ?? midY(box)]));
    const groupsLeft = Math.min(...groupMeta.map((group) => group.rect.left), box.right + 48);
    const rightLanes = lanesFor(
        groupMeta.map((group) => ({ key: group.key, rects: [group.rect] })),
        ports,
        box.right,
        groupsLeft,
    );

    const edges: RoutedEdge[] = [];
    const sockets: RoutedSocket[] = [];

    for (const cluster of clusterMeta) {
        const doorY = doors.get(cluster.key) ?? midY(box);
        const lane = leftLanes.get(cluster.key) ?? (principalsRight + box.left) / 2;
        const clusterLit = cluster.principals.some((principal) => lighting?.principals.includes(principal.id) === true);
        sockets.push({ key: `door:${cluster.key}`, x: round(box.left), y: round(doorY), state: stateOf(clusterLit, focused) });
        for (const principal of cluster.principals) {
            const lit = lighting?.principals.includes(principal.id) === true;
            const wireState = lighting?.wires[`p:${principal.id}`];
            edges.push({
                key: `entry:${principal.id}`,
                d: elbow({ x: principal.rect.right, y: midY(principal.rect) }, { x: box.left, y: doorY }, lane),
                kind: "entry",
                state: stateOf(lit, focused),
                dashed: wireState === "through",
            });
        }
    }

    for (const group of groupMeta) {
        const portY = ports.get(group.key) ?? midY(box);
        const lane = rightLanes.get(group.key) ?? (box.right + groupsLeft) / 2;
        const groupLit = group.items.some((item) => lighting?.nodes[item.id] !== undefined);
        sockets.push({ key: `port:${group.key}`, x: round(box.right), y: round(portY), state: stateOf(groupLit, focused) });
        for (const item of group.items) {
            const how = lighting?.nodes[item.id];
            const lit = how !== undefined;
            edges.push({
                key: `reach:${item.id}`,
                d: elbow({ x: box.right, y: portY }, { x: item.rect.left, y: midY(item.rect) }, lane),
                kind: "reach",
                state: stateOf(lit, focused),
                dashed: how === "through" || how === "tie",
            });
        }
    }

    edges.sort((left, right) => ORDER[left.state] - ORDER[right.state]);
    return { edges, sockets };
};

/** Stacked narrow layout: one centered vertical trunk into the box and one out, preserving direct vs delegated line style. */
export const computeStackedWires = (layout: MapWireLayout, lighting: MapWireLighting | undefined): MapWireDrawing => {
    const { box, clusters, groups } = layout;
    const focused = lighting !== undefined;
    const axis = round((box.left + box.right) / 2);
    const edges: RoutedEdge[] = [];
    const sockets: RoutedSocket[] = [];

    const principalRects = clusters.flatMap((cluster) => cluster.principals);
    if (principalRects.length > 0) {
        const inBottom = Math.max(...principalRects.map((entry) => entry.rect.bottom));
        const litPrincipals = principalRects.filter((entry) => lighting?.principals.includes(entry.id) === true);
        const inLit = litPrincipals.length > 0;
        const inDashed = inLit && litPrincipals.every((entry) => lighting?.wires[`p:${entry.id}`] === "through");
        const state = stateOf(inLit, focused);
        edges.push({ key: "trunk:in", d: `M${axis} ${round(inBottom)} V${round(box.top)}`, kind: "entry", state, dashed: inDashed });
        sockets.push({ key: "door:stacked", x: axis, y: round(box.top), state });
    }

    const groupRects = groups.filter((group) => group.items.length > 0);
    if (groupRects.length > 0) {
        const outTop = Math.min(...groupRects.map((group) => group.rect.top));
        const litItems = groupRects.flatMap((group) => group.items).map((item) => lighting?.nodes[item.id]).filter((how) => how !== undefined);
        const outLit = litItems.length > 0;
        const outDashed = outLit && litItems.every((how) => how === "through" || how === "tie");
        const state = stateOf(outLit, focused);
        edges.push({ key: "trunk:out", d: `M${axis} ${round(box.bottom)} V${round(outTop)}`, kind: "reach", state, dashed: outDashed });
        sockets.push({ key: "port:stacked", x: axis, y: round(box.bottom), state });
    }

    return { edges, sockets };
};
