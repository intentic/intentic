// Which elements a numbered screenshot labels (annotated-screenshot.ts), read off @playwright/mcp 0.0.83's snapshot
// taken with `boxes: true`: each line is `- role "name" [attr]… [ref=eN] [box=x,y,width,height]`, indented two spaces
// per level, the whole key single-quoted when YAML needs it (ariaSnapshotRenderer.ts createKey). A box is the element's
// getBoundingClientRect in CSS pixels of its own frame's viewport, so an element inside an iframe is placed by adding
// every enclosing iframe's origin, and kept only where those iframes show it.

export interface Box {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface SnapshotNode {
    readonly role: string;
    readonly name: string;
    readonly ref: string | undefined;
    // In the page's viewport: the snapshot's box plus the origins of the iframes around it, borders not counted.
    readonly box: Box | undefined;
    // What the iframes around it show of the page, in the page's viewport; undefined in the top frame.
    readonly clip: Box | undefined;
    readonly inFrame: boolean;
    readonly pointer: boolean;
    readonly disabled: boolean;
    // Index of the node it is nested in, undefined at the top.
    readonly parent: number | undefined;
}

export interface ScreenLabel {
    readonly number: number;
    readonly ref: string;
    readonly role: string;
    readonly name: string;
    readonly disabled: boolean;
    // The part of the element the viewport shows, and its centre, rounded to the pixel.
    readonly visible: Box;
    readonly centre: { readonly x: number; readonly y: number };
}

// Roles a person acts on. A node of any other role is labelled when the page gives it a pointer cursor and nothing
// around it is labelled already: a link's image or a clickable div, but not every span inside a button.
const INTERACTIVE = new Set([
    "button",
    "checkbox",
    "combobox",
    "link",
    "listbox",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "radio",
    "searchbox",
    "slider",
    "spinbutton",
    "switch",
    "tab",
    "textbox",
    "treeitem",
]);

const LINE = /^(?<indent> *)- (?<body>.*)$/u;
const KEY = /^(?<role>[a-z][a-z0-9-]*)(?: (?<name>"(?:[^"\\]|\\.)*"))?(?<attrs>(?: \[[^\]]*\])*)/u;
const REF = /\[ref=(?<ref>(?:f\d+)?e\d+)\]/u;
const BOX = /\[box=(?<x>-?[\d.]+),(?<y>-?[\d.]+),(?<width>[\d.]+),(?<height>[\d.]+)\]/u;

// A line's key and the text after it: a key YAML wrapped in single quotes is unwrapped ('' is one quote, the first lone
// quote ends it); the text is what follows `: `, an element's own text when it has no name (`- generic [ref=e9]: Tile`).
interface KeyAndText {
    readonly key: string;
    readonly text: string;
}

const split = (body: string): KeyAndText => {
    if (!body.startsWith("'")) {
        const key = KEY.exec(body)?.[0] ?? "";
        return { key: body, text: body.slice(key.length).replace(/^: /u, "") };
    }
    let key = "";
    for (let at = 1; at < body.length; at += 1) {
        if (body[at] === "'") {
            if (body[at + 1] !== "'") {
                return { key, text: body.slice(at + 1).replace(/^: /u, "") };
            }
            at += 1;
        }
        key += body[at] ?? "";
    }
    return { key, text: "" };
};

// A name as the renderer quoted it (JSON), or a text value as YAML may have (double quotes, JSON's escapes).
const unquote = (quoted: string | undefined): string => {
    if (quoted === undefined || !quoted.startsWith('"')) {
        return quoted ?? "";
    }
    try {
        return String(JSON.parse(quoted));
    } catch {
        // allow(silent-catch): a string the renderer escaped some other way is shown as it was printed.
        return quoted.slice(1, -1);
    }
};

const boxOf = (attrs: string): Box | undefined => {
    const found = BOX.exec(attrs)?.groups;
    return found === undefined ? undefined : { x: Number(found["x"]), y: Number(found["y"]), width: Number(found["width"]), height: Number(found["height"]) };
};

const intersect = (left: Box, right: Box): Box | undefined => {
    const x = Math.max(left.x, right.x);
    const y = Math.max(left.y, right.y);
    const width = Math.min(left.x + left.width, right.x + right.width) - x;
    const height = Math.min(left.y + left.height, right.y + right.height) - y;
    return width >= 1 && height >= 1 ? { x, y, width, height } : undefined;
};

// The part of `box` every area shows; an undefined area limits nothing.
const shownIn = (box: Box, ...areas: readonly (Box | undefined)[]): Box | undefined =>
    areas.reduce<Box | undefined>((shown, area) => (shown === undefined || area === undefined ? shown : intersect(shown, area)), box);

// One element line as printed, before it is placed: its nesting depth and the key's parts.
interface Line {
    readonly depth: number;
    readonly role: string;
    readonly name: string;
    readonly ref: string | undefined;
    readonly local: Box | undefined;
    readonly pointer: boolean;
    readonly disabled: boolean;
}

const lineOf = (text: string): Line | undefined => {
    const parts = LINE.exec(text)?.groups;
    const line = parts === undefined ? undefined : split(parts["body"] ?? "");
    const key = line === undefined ? undefined : KEY.exec(line.key)?.groups;
    if (parts === undefined || line === undefined || key === undefined) {
        return undefined;
    }
    const attrs = key["attrs"] ?? "";
    return {
        depth: (parts["indent"] ?? "").length / 2,
        role: key["role"] ?? "",
        name: unquote(key["name"]) || unquote(line.text.trim()),
        ref: REF.exec(attrs)?.groups?.["ref"],
        local: boxOf(attrs),
        pointer: attrs.includes("[cursor=pointer]"),
        disabled: attrs.includes("[disabled]"),
    };
};

// What a node hands the nodes nested in it: where their frame's viewport starts on the page, and what of it shows.
interface Scope {
    readonly depth: number;
    readonly index: number;
    readonly origin: { readonly x: number; readonly y: number };
    readonly clip: Box | undefined;
    readonly inFrame: boolean;
}

const TOP: Omit<Scope, "depth" | "index"> = { origin: { x: 0, y: 0 }, clip: undefined, inFrame: false };

// The scope inside `node`: an iframe's starts at its box and shows no more than it, any other node's is its own.
const scopeIn = (node: SnapshotNode, depth: number, index: number, around: Omit<Scope, "depth" | "index">): Scope => {
    if (node.role !== "iframe" || node.box === undefined) {
        return { ...around, depth, index };
    }
    const clip = shownIn(node.box, node.clip) ?? { ...node.box, width: 0, height: 0 };
    return { depth, index, origin: { x: node.box.x, y: node.box.y }, clip, inFrame: true };
};

/** Every element line of a `boxes: true` snapshot's YAML, in document order, placed in the page's viewport. */
export const parseSnapshot = (yaml: string): SnapshotNode[] => {
    const nodes: SnapshotNode[] = [];
    const scopes: Scope[] = [];
    for (const text of yaml.split("\n")) {
        const line = lineOf(text);
        if (line === undefined) {
            continue;
        }
        while ((scopes.at(-1)?.depth ?? -1) >= line.depth) {
            scopes.pop();
        }
        const around = scopes.at(-1) ?? TOP;
        const { depth, local, ...key } = line;
        const box = local === undefined ? undefined : { ...local, x: local.x + around.origin.x, y: local.y + around.origin.y };
        const node: SnapshotNode = { ...key, box, clip: around.clip, inFrame: around.inFrame, parent: scopes.at(-1)?.index };
        nodes.push(node);
        scopes.push(scopeIn(node, depth, nodes.length - 1, around));
    }
    return nodes;
};

const grown = (box: Box | undefined, margin: number): Box | undefined =>
    box === undefined ? undefined : { x: box.x - margin, y: box.y - margin, width: box.width + 2 * margin, height: box.height + 2 * margin };

/**
 * The nodes to number, in document order: an interactive one, or a pointer one inside nothing that already is, whose
 * box the viewport and its iframes show. `placed` holds boxes measured in the page for refs inside iframes, which win
 * over the offsets the snapshot gave; `margin` widens what counts as shown, for choosing which refs to measure.
 */
export const labelsOf = (
    nodes: readonly SnapshotNode[],
    viewport: { readonly width: number; readonly height: number },
    placed: ReadonlyMap<string, Box> = new Map(),
    margin = 0,
): ScreenLabel[] => {
    const screen = grown({ x: 0, y: 0, ...viewport }, margin);
    const covered: boolean[] = [];
    const labels: ScreenLabel[] = [];
    for (const node of nodes) {
        const inside = node.parent !== undefined && covered[node.parent] === true;
        const wanted = node.ref !== undefined && (INTERACTIVE.has(node.role) || (node.pointer && !inside));
        covered.push(wanted || inside);
        const box = node.ref === undefined ? undefined : (placed.get(node.ref) ?? node.box);
        const visible = !wanted || box === undefined ? undefined : shownIn(box, screen, grown(node.clip, margin));
        if (visible === undefined || node.ref === undefined) {
            continue;
        }
        const rounded = { x: Math.round(visible.x), y: Math.round(visible.y), width: Math.round(visible.width), height: Math.round(visible.height) };
        labels.push({
            number: labels.length + 1,
            ref: node.ref,
            role: node.role,
            name: node.name,
            disabled: node.disabled,
            visible: rounded,
            centre: { x: Math.round(visible.x + visible.width / 2), y: Math.round(visible.y + visible.height / 2) },
        });
    }
    return labels;
};

// How far outside what the offsets say is shown an element inside an iframe may lie and still be measured: an iframe's
// border and padding, which the snapshot's offsets leave out, are a few pixels.
const MEASURE_MARGIN = 24;
// Past this many, the rest keep their offset boxes: one page call measures them all, and a frame holding hundreds of
// controls is one the snapshot reads better anyway.
const MEASURE_MAX = 200;

/** The refs inside iframes that may get a label: the ones to measure in the page before labelling (annotated-screenshot.ts). */
export const refsToMeasure = (nodes: readonly SnapshotNode[], viewport: { readonly width: number; readonly height: number }): string[] => {
    const framed = new Set(nodes.flatMap((node) => (node.inFrame && node.ref !== undefined ? [node.ref] : [])));
    return labelsOf(nodes, viewport, new Map(), MEASURE_MARGIN)
        .map((label) => label.ref)
        .filter((ref) => framed.has(ref))
        .slice(0, MEASURE_MAX);
};
