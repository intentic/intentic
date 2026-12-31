import { interactiveLines } from "./snapshot-views.js";
import { keyText, lineAt, type ParsedSnapshot, shortValue, type SnapNode } from "./snapshot-tree.js";

// What an action did to the page, said in its answer: the snapshot the backend took after it compared, ref by ref, with
// the one the router last saw of the same tab. Upstream writes the whole tree to a file and answers with only a link, so
// seeing whether a click opened a dialog cost a second read of the whole page (2026-11-30). Refs name one element for
// the life of its document and a new document's carry a new prefix (snapshot-tree.ts), so a ref in both snapshots is the
// same element and no shared ref at all means a new page.

export interface PageState {
    readonly url: string;
    readonly title: string;
    readonly snapshot: ParsedSnapshot;
}

export interface ChangeFacts {
    // The tab's snapshot from before the action, if the router saw one.
    readonly before: PageState | undefined;
    readonly after: PageState;
    // Said first: a tab the action opened, or closed.
    readonly tabNote: string | undefined;
    // Where the whole snapshot from after the action is, for the reader who needs more than the summary.
    readonly fullFile: string | undefined;
}

// How much of each part is printed: the summary is meant to be read every action, the file holds the rest.
const APPEARED_CAP = 1_500;
const OUTLINE_CAP = 2_500;
const CHANGED_SHOWN = 12;
const GONE_SHOWN = 8;
const RERENDERED_SHOWN = 4;

// Focus moves on nearly every action; said once as where it went, not as a change to two elements.
const FOCUS = "active";
const QUIET = new Set([FOCUS]);

const nodeAt = (snapshot: ParsedSnapshot, index: number | undefined): SnapNode | undefined => (index === undefined ? undefined : snapshot.nodes[index]);

// The nearest ancestor carrying a ref: what a ref'd node hangs from, for telling a new subtree's root from its insides.
const refParent = (snapshot: ParsedSnapshot, node: SnapNode): SnapNode | undefined => {
    let at = nodeAt(snapshot, node.parent);
    while (at !== undefined && at.ref === undefined) {
        at = nodeAt(snapshot, at.parent);
    }
    return at;
};

// What a ref'd element shows of itself: its key less focus and its value, and its bare strings, properties and ref-less
// leaves (a native select's options), which belong to no element of their own.
const ownText = (snapshot: ParsedSnapshot, node: SnapNode): string[] => {
    const out = [`${keyText(node, { drop: QUIET })}${node.value === undefined ? "" : `: ${node.value}`}`];
    for (const childIndex of node.children) {
        const child = snapshot.nodes[childIndex];
        if (child !== undefined && child.ref === undefined && child.children.length === 0) {
            out.push(child.raw);
        }
    }
    return out;
};

const sameQuietAttrs = (left: readonly string[], right: readonly string[]): boolean => {
    let i = 0;
    let j = 0;
    for (;;) {
        while (i < left.length && left[i] === FOCUS) {
            i += 1;
        }
        while (j < right.length && right[j] === FOCUS) {
            j += 1;
        }
        if (i === left.length || j === right.length) {
            return i === left.length && j === right.length;
        }
        if (left[i] !== right[j]) {
            return false;
        }
        i += 1;
        j += 1;
    }
};

// Equivalent to comparing ownText(before, old) and ownText(after, node) without allocating strings or arrays on the
// common unchanged path.
const sameOwnNode = (before: ParsedSnapshot, old: SnapNode, after: ParsedSnapshot, node: SnapNode): boolean => {
    if (
        old.raw !== node.raw &&
        (old.role !== node.role || old.name !== node.name || old.value !== node.value || !sameQuietAttrs(old.attrs, node.attrs))
    ) {
        return false;
    }
    if (old.children.length === 0 && node.children.length === 0) {
        return true;
    }
    let i = 0;
    let j = 0;
    const oldChildren = old.children;
    const newChildren = node.children;
    for (;;) {
        let oldLeaf: SnapNode | undefined;
        while (i < oldChildren.length) {
            const childIndex = oldChildren[i];
            i += 1;
            const candidate = childIndex === undefined ? undefined : before.nodes[childIndex];
            if (candidate !== undefined && candidate.ref === undefined && candidate.children.length === 0) {
                oldLeaf = candidate;
                break;
            }
        }
        let newLeaf: SnapNode | undefined;
        while (j < newChildren.length) {
            const childIndex = newChildren[j];
            j += 1;
            const candidate = childIndex === undefined ? undefined : after.nodes[childIndex];
            if (candidate !== undefined && candidate.ref === undefined && candidate.children.length === 0) {
                newLeaf = candidate;
                break;
            }
        }
        if (oldLeaf === undefined || newLeaf === undefined) {
            return oldLeaf === undefined && newLeaf === undefined;
        }
        if (oldLeaf.raw !== newLeaf.raw) {
            return false;
        }
    }
};

// An element's content, for recognising one re-rendered under a new ref.
const contentKey = (snapshot: ParsedSnapshot, node: SnapNode): string | undefined =>
    node.name === undefined && node.value === undefined ? undefined : ownText(snapshot, node).join("\n").replace(/ \[ref=[^\]]+\]/u, "");

interface RefDiff {
    readonly appeared: SnapNode[];
    readonly gone: SnapNode[];
    readonly changed: { readonly before: SnapNode; readonly after: SnapNode }[];
    readonly rerendered: { readonly before: SnapNode; readonly after: SnapNode }[];
    readonly shared: number;
    // Shared refs naming an element of another role: a browser that started again numbers its refs from e1 again.
    readonly strangers: number;
}

// A gone element and a new one with the same content are one element its page rendered again: paired, so neither is
// reported as a change, and the stale ref is named.
const pairRerendered = (before: ParsedSnapshot, after: ParsedSnapshot, gone: SnapNode[], appeared: SnapNode[]): RefDiff["rerendered"] => {
    const waiting = new Map<string, { readonly nodes: SnapNode[]; head: number }>();
    for (const node of appeared) {
        const key = contentKey(after, node);
        if (key !== undefined) {
            let bucket = waiting.get(key);
            if (bucket === undefined) {
                bucket = { nodes: [], head: 0 };
                waiting.set(key, bucket);
            }
            bucket.nodes.push(node);
        }
    }
    const pairs: RefDiff["rerendered"] = [];
    for (const node of gone) {
        const key = contentKey(before, node);
        const bucket = key === undefined ? undefined : waiting.get(key);
        const match = bucket !== undefined && bucket.head < bucket.nodes.length ? bucket.nodes[bucket.head++] : undefined;
        if (match !== undefined) {
            pairs.push({ before: node, after: match });
        }
    }
    return pairs;
};

const diffRefs = (before: ParsedSnapshot, after: ParsedSnapshot): RefDiff => {
    const changed: RefDiff["changed"] = [];
    const appeared: SnapNode[] = [];
    let shared = 0;
    let strangers = 0;
    for (const [ref, node] of after.byRef) {
        const old = before.byRef.get(ref);
        if (old !== undefined) {
            shared += 1;
            strangers += old.role === node.role ? 0 : 1;
            if (!sameOwnNode(before, old, after, node)) {
                changed.push({ before: old, after: node });
            }
        } else {
            appeared.push(node);
        }
    }
    const gone: SnapNode[] = [];
    for (const [ref, node] of before.byRef) {
        if (!after.byRef.has(ref)) {
            gone.push(node);
        }
    }
    if (gone.length === 0 || appeared.length === 0) {
        return { appeared, gone, changed, rerendered: [], shared, strangers };
    }
    const rerendered = pairRerendered(before, after, gone, appeared);
    if (rerendered.length === 0) {
        return { appeared, gone, changed, rerendered, shared, strangers };
    }
    const paired = new Set<SnapNode>();
    for (const pair of rerendered) {
        paired.add(pair.before);
        paired.add(pair.after);
    }
    return { appeared: appeared.filter((node) => !paired.has(node)), gone: gone.filter((node) => !paired.has(node)), changed, rerendered, shared, strangers };
};

// Nodes whose ref'd parent is not itself in the set: the roots of what appeared or went.
const rootsOf = (snapshot: ParsedSnapshot, nodes: readonly SnapNode[]): SnapNode[] => {
    const inSet = new Set(nodes);
    return nodes.filter((node) => {
        const parent = refParent(snapshot, node);
        return parent === undefined || !inSet.has(parent);
    });
};

const isLayout = (node: SnapNode): boolean => node.kind === "element" && node.role === "generic" && (node.name ?? "") === "" && node.value === undefined;

// One new subtree as lines, text included (a dialog's question matters as much as its buttons), unnamed wrappers left out.
const subtreeLines = (snapshot: ParsedSnapshot, root: SnapNode, depth: number): string[] => {
    const lines: string[] = [];
    const depths = new Map<number, number>([[root.index, depth]]);
    lines.push(lineAt(depth, root.raw));
    for (let at = root.index + 1; at < snapshot.nodes.length; at++) {
        const node = snapshot.nodes[at];
        if (node === undefined || node.depth <= root.depth) {
            break;
        }
        const parentDepth = depths.get(node.parent ?? -1) ?? depth;
        const skipped = isLayout(node);
        depths.set(node.index, skipped ? parentDepth : parentDepth + 1);
        if (!skipped) {
            lines.push(lineAt(parentDepth + 1, node.raw));
        }
    }
    return lines;
};

// Lines under `cap` characters, and a count of what did not fit.
const within = (lines: readonly string[], cap: number): string[] => {
    const kept: string[] = [];
    let size = 0;
    for (const line of lines) {
        if (size + line.length + 1 > cap) {
            return [...kept, lineAt(1, `… ${lines.length - kept.length} more lines`)];
        }
        kept.push(line);
        size += line.length + 1;
    }
    return kept;
};

const counted = (shown: readonly string[], total: number): string[] => (total > shown.length ? [...shown, lineAt(1, `… and ${total - shown.length} more`)] : [...shown]);

const SELECTED = / \[selected\]/u;

const quoted = (text: string | undefined): string => JSON.stringify(shortValue(text ?? "", 80));

// What changed on one element, in its own terms: its name, its value, a state it gained or lost, and the bare strings or
// ref-less leaves under it (a native select's selected option).
const describeChange = (before: ParsedSnapshot, after: ParsedSnapshot, pair: RefDiff["changed"][number]): string => {
    const { before: was, after: now } = pair;
    const parts = [
        ...(was.name === now.name ? [] : [`name ${quoted(was.name)} → ${quoted(now.name)}`]),
        ...(was.value === now.value ? [] : [`${quoted(was.value)} → ${quoted(now.value)}`]),
        ...now.attrs.filter((attr) => !QUIET.has(attr) && !was.attrs.includes(attr)).map((attr) => `now [${attr}]`),
        ...was.attrs.filter((attr) => !QUIET.has(attr) && !now.attrs.includes(attr)).map((attr) => `no longer [${attr}]`),
    ];
    // A select's options differ only in which is selected: said as the choice, not as two lists of options.
    const wasLeaves = ownText(before, was).slice(1).map((line) => line.replace(SELECTED, ""));
    const nowLeaves = ownText(after, now).slice(1).map((line) => line.replace(SELECTED, ""));
    const wasLeafSet = new Set(wasLeaves);
    const nowLeafSet = new Set(nowLeaves);
    const gained = nowLeaves.filter((line) => !wasLeafSet.has(line)).map((line) => shortValue(line, 80));
    const lost = wasLeaves.filter((line) => !nowLeafSet.has(line)).map((line) => shortValue(line, 80));
    if (gained.length > 0 || lost.length > 0) {
        parts.push(`${gained.length === 0 ? "" : `now ${gained.join(", ")}`}${gained.length > 0 && lost.length > 0 ? " " : ""}${lost.length === 0 ? "" : `(was ${lost.join(", ")})`}`);
    }
    const chosen = (snapshot: ParsedSnapshot, node: SnapNode): string =>
        node.children
            .map((child) => snapshot.nodes[child])
            .filter((child) => child?.role === "option" && child.attrs.includes("selected"))
            .map((child) => quoted(child?.name))
            .join(", ");
    const beforeChosen = chosen(before, was);
    const afterChosen = chosen(after, now);
    if (beforeChosen !== afterChosen) {
        parts.push(`selected ${afterChosen || "nothing"} (was ${beforeChosen || "nothing"})`);
    }
    return lineAt(1, `${keyText(now, { drop: QUIET })}: ${parts.join("; ")}`);
};

const focusOf = (snapshot: ParsedSnapshot): SnapNode | undefined => {
    for (const node of snapshot.byRef.values()) {
        if (node.attrs.includes(FOCUS)) {
            return node;
        }
    }
    return undefined;
};

const headerLines = (facts: ChangeFacts): string[] => {
    const { before, after } = facts;
    return [
        ...(before !== undefined && before.url !== after.url ? [`- URL: ${before.url} → ${after.url}`] : []),
        ...(before !== undefined && before.title !== after.title ? [`- Title: ${JSON.stringify(before.title)} → ${JSON.stringify(after.title)}`] : []),
    ];
};

// A page the router has no earlier snapshot of the same document for: what is on it, by its interactive form.
const newPageLines = (facts: ChangeFacts): string[] => {
    const { after, before } = facts;
    const outline = interactiveLines(after.snapshot).map((line) => `  ${line}`);
    const shown = within(outline, OUTLINE_CAP);
    return [
        `- New page: ${JSON.stringify(after.title)} at ${after.url}${before === undefined || before.url === after.url ? "" : ` (was ${before.url})`}`,
        outline.length === 0 ? "- Nothing on it can be acted on." : `- What can be acted on${shown.length < outline.length ? " (the start; browser_snapshot with `query` finds the rest)" : ""}:`,
        ...shown,
    ];
};

const diffLines = (facts: ChangeFacts & { readonly before: PageState }, diff: RefDiff): string[] => {
    const { before, after } = facts;
    const appearedRoots = rootsOf(after.snapshot, diff.appeared);
    const goneRoots = rootsOf(before.snapshot, diff.gone);
    const focus = focusOf(after.snapshot);
    // Focus that moved into what appeared is already shown there, `[active]` on its line.
    const focusMoved = focus !== undefined && focus.ref !== focusOf(before.snapshot)?.ref && !diff.appeared.includes(focus);
    const lines = [
        ...(appearedRoots.length === 0 ? [] : ["- Appeared:", ...within(appearedRoots.flatMap((root) => subtreeLines(after.snapshot, root, 1)), APPEARED_CAP)]),
        ...(diff.changed.length === 0 ? [] : ["- Changed:", ...counted(diff.changed.slice(0, CHANGED_SHOWN).map((pair) => describeChange(before.snapshot, after.snapshot, pair)), diff.changed.length)]),
        ...(goneRoots.length === 0 ? [] : ["- Gone:", ...counted(goneRoots.slice(0, GONE_SHOWN).map((root) => lineAt(1, keyText(root, { drop: QUIET }))), goneRoots.length)]),
    ];
    if (diff.rerendered.length > 0) {
        const examples = diff.rerendered.slice(0, RERENDERED_SHOWN).map((pair) => `${keyText(pair.after, { drop: QUIET }).replace(/ \[ref=[^\]]+\]/u, "")} ${pair.before.ref ?? ""}→${pair.after.ref ?? ""}`);
        lines.push(`- Re-rendered with new refs, content unchanged (${diff.rerendered.length}): ${examples.join(", ")}${diff.rerendered.length > examples.length ? ", …" : ""}. Use the new refs.`);
    }
    if (focusMoved) {
        lines.push(`- Focus: ${keyText(focus, { drop: QUIET })}`);
    }
    return lines;
};

/** The body of an action's Changes section: what appeared, went or changed, by ref, or that nothing did. */
export const changeLines = (facts: ChangeFacts): string[] => {
    const tab = facts.tabNote === undefined ? [] : [`- ${facts.tabNote}`];
    const full = facts.fullFile === undefined ? [] : [`Full snapshot: ${facts.fullFile}`];
    const { before } = facts;
    const diff = before === undefined ? undefined : diffRefs(before.snapshot, facts.after.snapshot);
    const unrelated = diff !== undefined && ((diff.shared === 0 && facts.after.snapshot.byRef.size > 0) || diff.strangers * 2 > diff.shared);
    if (before === undefined || diff === undefined || unrelated) {
        return [...tab, ...newPageLines(facts), ...full];
    }
    const lines = [...tab, ...headerLines(facts), ...diffLines({ ...facts, before }, diff)];
    return lines.length === 0 ? ["Nothing on the page changed: same address, same title, the same elements in the same state."] : [...lines, ...full];
};
