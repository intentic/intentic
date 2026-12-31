import { keyText, lineAt, type ParsedSnapshot, parseSnapshot, shortValue, type SnapNode } from "./snapshot-tree.js";

// What a browser_snapshot answer holds, cut in the router from the YAML the backend printed: the whole tree, only what
// can be acted on, only what matches a text, and a cap. A plain snapshot of https://en.wikipedia.org/wiki/Computer was
// 539-633 KB, 7.5-9k lines and 3.6-4.4k refs inline (2026-11-30), so a plain call past FULL_BUDGET answers with the
// interactive form and says how to read the rest. Reference design: agent-browser's `snapshot -i` (refs/agent-browser,
// cli/src/native/snapshot.rs compact_tree and its INTERACTIVE_ROLES).

// What a model can act on by ref. `option` is one only with a ref: a native <select>'s options carry none and are read
// through their combobox.
const INTERACTIVE = new Set([
    "button",
    "link",
    "textbox",
    "searchbox",
    "checkbox",
    "radio",
    "combobox",
    "listbox",
    "option",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "slider",
    "spinbutton",
    "switch",
    "tab",
    "treeitem",
]);

// Containers kept, named or not, when something inside them is kept: what tells two same-named controls apart.
const CONTEXT = new Set(["dialog", "alertdialog", "form", "iframe", "navigation", "banner", "main", "contentinfo", "complementary", "search", "menu", "menubar", "tablist"]);
// Kept only when they carry a name: unnamed, they are layout.
const NAMED_CONTEXT = new Set(["region", "group", "radiogroup", "table", "grid", "row", "article", "toolbar", "tabpanel", "tree"]);

// A native select prints every option up to OPTIONS_WHOLE of them; a longer one its first OPTIONS_SHOWN and the selected
// ones, the rest counted (a country list is 250 lines otherwise).
const OPTIONS_WHOLE = 12;
const OPTIONS_SHOWN = 5;

export type SnapshotMode = "full" | "interactive";

const isInteractive = (node: SnapNode): boolean =>
    node.kind === "element" && node.ref !== undefined && (INTERACTIVE.has(node.role) || (node.pointer && !CONTEXT.has(node.role)));

const isContext = (node: SnapNode): boolean =>
    node.kind === "element" && (CONTEXT.has(node.role) || (NAMED_CONTEXT.has(node.role) && node.name !== undefined && node.name !== ""));

const isHeading = (node: SnapNode): boolean => node.kind === "element" && node.role === "heading";

// Which nodes the interactive form keeps: what can be acted on, headings, and the containers holding either.
const interactiveKeep = (snapshot: ParsedSnapshot): Uint8Array => {
    const nodes = snapshot.nodes;
    const count = nodes.length;
    const keep = new Uint8Array(count);
    const holds = new Uint8Array(count);
    for (let at = 0; at < count; at += 1) {
        const node = nodes[at];
        if (node !== undefined && (isInteractive(node) || isHeading(node))) {
            keep[at] = 1;
        }
    }
    // Children come after their parent, so one pass from the end carries a kept descendant up to every ancestor.
    for (let at = count - 1; at >= 0; at -= 1) {
        const node = nodes[at];
        if (node === undefined) {
            continue;
        }
        if (holds[at] === 1 && isContext(node)) {
            keep[at] = 1;
        }
        if (node.parent !== undefined && (keep[at] === 1 || holds[at] === 1)) {
            holds[node.parent] = 1;
        }
    }
    return keep;
};

// The first image name or text inside an unnamed control, which is how a person would tell it from its neighbours.
const innerHint = (snapshot: ParsedSnapshot, node: SnapNode): string | undefined => {
    for (let at = node.index + 1; at < snapshot.nodes.length; at++) {
        const inner = snapshot.nodes[at];
        if (inner === undefined || inner.depth <= node.depth) {
            return undefined;
        }
        if (inner.kind === "element" && inner.name !== undefined && inner.name !== "") {
            return `${inner.role} ${JSON.stringify(shortValue(inner.name, 60))}`;
        }
        if (inner.kind === "text" && inner.value !== undefined && inner.value !== "") {
            return JSON.stringify(shortValue(inner.value, 60));
        }
    }
    return undefined;
};

const urlOf = (snapshot: ParsedSnapshot, node: SnapNode): string | undefined => {
    for (const childIndex of node.children) {
        const child = snapshot.nodes[childIndex];
        if (child?.kind === "prop" && child.role === "url") {
            return child.value;
        }
    }
    return undefined;
};

// A control's line in the interactive form: its key without the pointer noise, its value, and what tells it apart when
// it has no name: its inner text or image, and a link's address. A named link's address is left out: on Wikipedia's
// "Computer" article the addresses of links whose name repeats elsewhere were 742 of 2,797 lines.
const controlLines = (snapshot: ParsedSnapshot, node: SnapNode, depth: number): string[] => {
    const value = node.value === undefined ? "" : `: ${JSON.stringify(shortValue(node.value))}`;
    const unnamed = (node.name === undefined || node.name === "") && node.value === undefined;
    const hint = unnamed ? innerHint(snapshot, node) : undefined;
    const lines = [lineAt(depth, `${keyText(node, { pointer: !INTERACTIVE.has(node.role) })}${value}${hint === undefined ? "" : ` # ${hint}`}`)];
    const url = node.role === "link" && unnamed ? urlOf(snapshot, node) : undefined;
    if (url !== undefined) {
        lines.push(lineAt(depth + 1, `/url: ${shortValue(url, 100)}`));
    }
    return lines;
};

// A native select's options: the first few and the selected ones by name, the rest counted.
const optionLines = (snapshot: ParsedSnapshot, node: SnapNode, depth: number): string[] => {
    const options: SnapNode[] = [];
    for (const childIndex of node.children) {
        const child = snapshot.nodes[childIndex];
        if (child?.role === "option" && child.ref === undefined) {
            options.push(child);
        }
    }
    const shown = options.length <= OPTIONS_WHOLE ? options : options.filter((option, index) => index < OPTIONS_SHOWN || option.attrs.includes("selected"));
    const lines = shown.map((option) => lineAt(depth + 1, keyText(option)));
    if (options.length > shown.length) {
        lines.push(lineAt(depth + 1, `# ${options.length - shown.length} more options: browser_snapshot target "${node.ref ?? ""}" lists them`));
    }
    return lines;
};

/** The interactive form: controls with their refs, names and values, flattened under headings and the containers that hold them. */
export const interactiveLines = (snapshot: ParsedSnapshot, only?: (node: SnapNode) => boolean): string[] => {
    const keep = interactiveKeep(snapshot);
    // The depth a kept node's own kept descendants print at.
    const inner = new Int32Array(snapshot.nodes.length);
    const lines: string[] = [];
    for (const node of snapshot.nodes) {
        const depth = node.parent === undefined ? 0 : (inner[node.parent] ?? 0);
        const kept = keep[node.index] === 1 && (only === undefined || only(node));
        inner[node.index] = kept ? depth + 1 : depth;
        if (!kept) {
            continue;
        }
        if (isInteractive(node)) {
            lines.push(...controlLines(snapshot, node, depth));
            if (node.role === "combobox" || node.role === "listbox") {
                lines.push(...optionLines(snapshot, node, depth));
            }
        } else {
            lines.push(lineAt(depth, keyText(node) + (isHeading(node) && node.value !== undefined ? `: ${shortValue(node.value)}` : "")));
        }
    }
    return lines;
};

// ---- query ---------------------------------------------------------------------------------------------------------

/** Lower-cased alternatives of a query: `sign in|log in` is either. */
const needlesOf = (query: string): string[] =>
    query
        .toLowerCase()
        .split("|")
        .map((part) => part.trim())
        .filter((part) => part !== "");

const matcherOf = (snapshot: ParsedSnapshot, query: string): ((node: SnapNode) => boolean) => {
    const needles = needlesOf(query);
    if (needles.length === 0) {
        return () => false;
    }
    return (node: SnapNode): boolean => {
        const url = node.kind === "element" ? (urlOf(snapshot, node) ?? "") : "";
        const text = `${node.role} ${node.name ?? ""} ${node.value ?? ""} ${url}`.toLowerCase();
        for (const needle of needles) {
            if (text.includes(needle)) {
                return true;
            }
        }
        return false;
    };
};

const isLayout = (node: SnapNode): boolean => node.kind === "element" && node.role === "generic" && (node.name ?? "") === "" && node.value === undefined;

// The full tree cut to matching lines and their ancestors, an unnamed generic ancestor left out.
const fullMatches = (snapshot: ParsedSnapshot, matches: (node: SnapNode) => boolean): string[] => {
    const count = snapshot.nodes.length;
    const matched = new Uint8Array(count);
    const shown = new Uint8Array(count);
    for (const node of snapshot.nodes) {
        if (!matches(node)) {
            continue;
        }
        matched[node.index] = 1;
        for (let at: number | undefined = node.index; at !== undefined && shown[at] === 0; at = snapshot.nodes[at]?.parent) {
            shown[at] = 1;
        }
        for (const child of node.children) {
            if (snapshot.nodes[child]?.kind === "prop") {
                shown[child] = 1;
            }
        }
    }
    const depths = new Int32Array(count);
    const lines: string[] = [];
    for (const node of snapshot.nodes) {
        const depth = node.parent === undefined ? 0 : (depths[node.parent] ?? 0);
        const skipped = shown[node.index] === 0 || (isLayout(node) && matched[node.index] === 0);
        depths[node.index] = skipped ? depth : depth + 1;
        if (!skipped) {
            lines.push(lineAt(depth, node.raw));
        }
    }
    return lines;
};

// In the interactive form, a matching container brings everything kept inside it.
const interactiveMatches = (snapshot: ParsedSnapshot, matches: (node: SnapNode) => boolean): string[] => {
    const count = snapshot.nodes.length;
    const inMatch = new Uint8Array(count);
    const keepAncestors = new Uint8Array(count);
    for (const node of snapshot.nodes) {
        const parentIn = node.parent !== undefined && inMatch[node.parent] === 1;
        if (parentIn || matches(node)) {
            inMatch[node.index] = 1;
            for (let at: number | undefined = node.index; at !== undefined && keepAncestors[at] === 0; at = snapshot.nodes[at]?.parent) {
                keepAncestors[at] = 1;
            }
        }
    }
    return interactiveLines(snapshot, (node) => inMatch[node.index] === 1 || (keepAncestors[node.index] === 1 && isContext(node)));
};

// ---- the answer ----------------------------------------------------------------------------------------------------

/** What a call asked of its snapshot beyond what the backend takes. */
export interface SnapshotAsk {
    readonly mode: SnapshotMode | undefined;
    readonly query: string | undefined;
    readonly maxChars: number | undefined;
}

// A plain snapshot above FULL_BUDGET characters (about 8k tokens) answers with its interactive form, and anything but an
// explicit `mode: "full"` is cut at DEFAULT_CAP unless the call set its own `maxChars`. Measured through the router
// 2026-11-30, a plain call's answer before → after: Wikipedia "Computer" 539,310 → 30,605 (its interactive form alone is
// 81,058, so it is cut), github.com/microsoft/playwright 52,659 → 12,446, Hacker News 44,533 → 8,148, a registration
// form of 42 text fields, 12 selects and 36 checkboxes 69,464 → 9,161. Anything under 30,000 comes back whole.
export const FULL_BUDGET = 30_000;
const DEFAULT_CAP = 30_000;

export interface SnapshotView {
    readonly yaml: string;
    // Said above the YAML: why it is not the whole tree, and how to read more.
    readonly note: string | undefined;
}

interface Capped {
    readonly text: string;
    readonly cut: string | undefined;
}

const NARROW = "Narrow it with `query` (text to find, `a|b` for either), `target` (a ref: that element's subtree) or `depth`";

// The YAML cut at a line boundary under `cap`, with how much was left out.
const capped = (lines: readonly string[], cap: number): Capped => {
    let wholeLength = Math.max(0, lines.length - 1);
    let prefixEnd = -1;
    for (let index = 0; index < lines.length; index += 1) {
        wholeLength += lines[index]?.length ?? 0;
        if (prefixEnd === -1 && wholeLength > cap) {
            prefixEnd = index;
        }
    }
    if (wholeLength <= cap) {
        return { text: lines.join("\n"), cut: undefined };
    }
    const prefix = lines.slice(0, prefixEnd + 1).join("\n");
    const end = prefix.lastIndexOf("\n", cap);
    const text = prefix.slice(0, end === -1 ? cap : end);
    let shown = 1;
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) {
        shown += 1;
    }
    return { text, cut: `Cut at ${text.length} of ${wholeLength} characters (${shown} of ${lines.length} lines).` };
};

const linesFor = (yaml: string, snapshot: ParsedSnapshot, mode: SnapshotMode, matches: ((node: SnapNode) => boolean) | undefined): string[] => {
    if (matches !== undefined) {
        return mode === "full" ? fullMatches(snapshot, matches) : interactiveMatches(snapshot, matches);
    }
    return mode === "full" ? yaml.split("\n") : interactiveLines(snapshot);
};

interface NoteFacts {
    readonly auto: boolean;
    readonly mode: SnapshotMode;
    readonly size: number;
    readonly unmatched: string | undefined;
    readonly cut: string | undefined;
    readonly fullFile: string | undefined;
}

const noteOf = ({ auto, mode, size, unmatched, cut, fullFile }: NoteFacts): string | undefined => {
    const notes = [
        auto ? `The full snapshot is ${size} characters, so this is its interactive form: controls with their refs, under headings and containers.` : undefined,
        unmatched === undefined ? undefined : `Nothing in the snapshot matches ${JSON.stringify(unmatched)}.`,
        cut,
    ].filter((note) => note !== undefined);
    if (notes.length === 0) {
        return undefined;
    }
    const narrow = `${NARROW}${mode === "full" ? ', or `mode: "interactive"` for only what can be acted on' : ""}; \`mode: "full"\` returns everything.`;
    return [...notes, narrow, ...(fullFile === undefined ? [] : [`The whole snapshot is in ${fullFile}.`])].join(" ");
};

/** Appends where the whole snapshot was saved to a view note already built without a file path. */
export const withSnapshotFile = (note: string, fullFile: string): string => `${note} The whole snapshot is in ${fullFile}.`;

/**
 * The YAML a browser_snapshot answers with, as asked. `fullFile` is where the whole snapshot was saved, said in the note
 * whenever less than the whole tree comes back. `parsed`, when already built, avoids parsing the YAML again.
 */
export const snapshotView = (yaml: string, ask: SnapshotAsk, fullFile?: string, parsed?: ParsedSnapshot): SnapshotView => {
    const plain = ask.mode === undefined && ask.query === undefined && ask.maxChars === undefined;
    const auto = plain && yaml.length > FULL_BUDGET;
    const mode = ask.mode ?? (auto ? "interactive" : "full");
    if (mode === "full" && ask.query === undefined && ask.maxChars === undefined) {
        return { yaml, note: undefined };
    }
    const snapshot = parsed ?? parseSnapshot(yaml);
    const matches = ask.query === undefined ? undefined : matcherOf(snapshot, ask.query);
    const lines = linesFor(yaml, snapshot, mode, matches);
    const preamble = snapshot.preamble === "" || mode === "full" ? [] : [snapshot.preamble, ""];
    // Only an explicit `mode: "full"` with no query asks for everything, however much that is.
    const everything = ask.mode === "full" && ask.query === undefined;
    const { text, cut } = capped([...preamble, ...lines], ask.maxChars ?? (everything ? Number.POSITIVE_INFINITY : DEFAULT_CAP));
    const unmatched = matches !== undefined && lines.length === 0 ? ask.query : undefined;
    return { yaml: text, note: noteOf({ auto, mode, size: yaml.length, unmatched, cut, fullFile }) };
};
