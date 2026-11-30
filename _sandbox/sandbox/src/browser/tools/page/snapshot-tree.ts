// The aria snapshot @playwright/mcp 0.0.83 prints (playwright-core 1.64 renderAriaSnapshotAsYaml, `mode: "ai"`), read
// back into lines the router can filter, compare and print again (snapshot-shape.ts, snapshot-changes.ts). One line is
// one node: `- role "name" [attr] [ref=e12] [cursor=pointer]` with `:` before its children or `: text` for a single text
// child, `- text: …` for a bare string, and `- /url: …` or `- /placeholder: …` for a property of the element above. A
// key holding `: ` is single-quoted whole, a value that needs it double-quoted with JSON-like escapes. Refs are stable
// for an element while its document lives, and a new document's carry a new `fN` prefix, so a ref names one element.

export interface SnapNode {
    readonly index: number;
    readonly depth: number;
    // An element line, a bare string (`text`), or a property of the element above (`url`, `placeholder`).
    readonly kind: "element" | "text" | "prop";
    // The element's role, "text", or the property's name.
    readonly role: string;
    readonly name: string | undefined;
    // State in brackets, less ref, cursor and box: `checked`, `level=2`, `expanded`, `active`, `disabled`…
    readonly attrs: readonly string[];
    readonly ref: string | undefined;
    readonly pointer: boolean;
    // The text after `: `, unescaped; undefined for a line with children or none.
    readonly value: string | undefined;
    // The line as printed, less its indentation and `- `.
    readonly raw: string;
    readonly parent: number | undefined;
    readonly children: number[];
}

export interface ParsedSnapshot {
    // Lines above the tree (the page's WebMCP tool list), kept as printed.
    readonly preamble: string;
    readonly nodes: readonly SnapNode[];
    readonly byRef: ReadonlyMap<string, SnapNode>;
}

const LINE = /^( *)- (.*)$/u;
const JSON_STRING = /^"(?:[^"\\]|\\.)*"/u;
const BRACKET = /\[([^\]]*)\]/gu;

interface QuotedKey {
    readonly key: string;
    readonly rest: string;
}

interface LineParts {
    readonly key: string;
    readonly value: string | undefined;
}

interface ParsedName {
    readonly name: string | undefined;
    readonly after: string;
}

// A single-quoted key and what follows its closing quote.
const quotedKey = (content: string): QuotedKey => {
    let at = 1;
    while (at < content.length) {
        if (content[at] === "'" && content[at + 1] === "'") {
            at += 2;
            continue;
        }
        if (content[at] === "'") {
            break;
        }
        at += 1;
    }
    return { key: content.slice(1, at).replaceAll("''", "'"), rest: content.slice(at + 1) };
};

// The key, and the value after `: ` (undefined for none or for a line opening children).
const splitLine = (content: string): LineParts => {
    if (content.startsWith("'")) {
        const { key, rest } = quotedKey(content);
        return { key, value: rest.startsWith(": ") ? rest.slice(2) : undefined };
    }
    // An unquoted key holds no `: ` (yamlStringNeedsQuotes would have quoted it), so the first one ends it.
    const colon = content.indexOf(": ");
    if (colon !== -1) {
        return { key: content.slice(0, colon), value: content.slice(colon + 2) };
    }
    return { key: content.endsWith(":") ? content.slice(0, -1) : content, value: undefined };
};

const ESCAPES = new Map([
    ["n", "\n"],
    ["r", "\r"],
    ["t", "\t"],
    ["b", "\b"],
    ["f", "\f"],
    ['"', '"'],
    ["\\", "\\"],
]);

/** A printed value as the text it stands for: a double-quoted one unescaped, anything else as it is. */
const unescapeValue = (printed: string): string => {
    if (printed.length < 2 || !printed.startsWith('"') || !printed.endsWith('"')) {
        return printed;
    }
    return printed.slice(1, -1).replace(/\\(x[0-9a-fA-F]{2}|.)/gu, (_all, code: string) =>
        code.startsWith("x") && code.length === 3 ? String.fromCharCode(Number.parseInt(code.slice(1), 16)) : (ESCAPES.get(code) ?? code),
    );
};

const parseName = (rest: string): ParsedName => {
    const quoted = JSON_STRING.exec(rest);
    if (quoted === null) {
        return { name: undefined, after: rest };
    }
    try {
        return { name: String(JSON.parse(quoted[0])), after: rest.slice(quoted[0].length) };
    } catch {
        // allow(silent-catch): a name Playwright printed is JSON; one that is not is kept as printed, quotes and all.
        return { name: quoted[0], after: rest.slice(quoted[0].length) };
    }
};

interface KeyParts {
    readonly role: string;
    readonly name: string | undefined;
    readonly attrs: string[];
    readonly ref: string | undefined;
    readonly pointer: boolean;
}

const parseKey = (key: string): KeyParts => {
    const role = /^\S*/u.exec(key)?.[0] ?? "";
    const { name, after } = parseName(key.slice(role.length).trimStart());
    const attrs: string[] = [];
    let ref: string | undefined;
    let pointer = false;
    for (const [, attr = ""] of after.matchAll(BRACKET)) {
        if (attr.startsWith("ref=")) {
            ref = attr.slice(4);
        } else if (attr === "cursor=pointer") {
            pointer = true;
        } else if (!attr.startsWith("box=")) {
            attrs.push(attr);
        }
    }
    return { role, name, attrs, ref, pointer };
};

const kindOf = (role: string): SnapNode["kind"] => (role === "text" ? "text" : role.startsWith("/") ? "prop" : "element");

/** A snapshot's YAML read into its nodes, each with its parent and children; lines that are not tree lines are skipped. */
export const parseSnapshot = (yaml: string): ParsedSnapshot => {
    const split = yaml.indexOf("\n\n");
    // The WebMCP tool list rides above the tree, a blank line between (renderWebMCPToolsYaml).
    const preamble = split !== -1 && !yaml.startsWith("- ") ? yaml.slice(0, split) : "";
    const body = preamble === "" ? yaml : yaml.slice(split + 2);
    const nodes: SnapNode[] = [];
    const byRef = new Map<string, SnapNode>();
    // The open ancestors, outermost first.
    const open: SnapNode[] = [];
    for (const line of body.split("\n")) {
        const match = LINE.exec(line);
        if (match === null) {
            continue;
        }
        const depth = (match[1] ?? "").length / 2;
        const raw = match[2] ?? "";
        const { key, value } = splitLine(raw);
        const parts = parseKey(key);
        while ((open.at(-1)?.depth ?? -1) >= depth) {
            open.pop();
        }
        const parent = open.at(-1);
        const kind = kindOf(parts.role);
        const node: SnapNode = {
            index: nodes.length,
            depth,
            kind,
            role: kind === "prop" ? parts.role.slice(1) : parts.role,
            name: parts.name,
            attrs: parts.attrs,
            ref: parts.ref,
            pointer: parts.pointer,
            value: value === undefined ? undefined : unescapeValue(value),
            raw,
            parent: parent?.index,
            children: [],
        };
        parent?.children.push(node.index);
        nodes.push(node);
        open.push(node);
        if (node.ref !== undefined) {
            byRef.set(node.ref, node);
        }
    }
    return { preamble, nodes, byRef };
};

/** The node's own line printed again: role, name, state and ref, without its value; `pointer` keeps `[cursor=pointer]`. */
export const keyText = (node: SnapNode, options: { readonly pointer?: boolean; readonly drop?: ReadonlySet<string> } = {}): string => {
    const name = node.name === undefined ? "" : ` ${JSON.stringify(node.name)}`;
    const attrs = node.attrs.filter((attr) => options.drop?.has(attr) !== true).map((attr) => ` [${attr}]`);
    const ref = node.ref === undefined ? "" : ` [ref=${node.ref}]`;
    return `${node.role}${name}${attrs.join("")}${ref}${options.pointer === true && node.pointer ? " [cursor=pointer]" : ""}`;
};

/** A value as a line prints it, cut at `max` characters. */
export const shortValue = (value: string, max = 120): string => {
    const flat = value.replaceAll("\n", " ");
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** One line at `depth`: `raw` as printed, or a key and an optional value. */
export const lineAt = (depth: number, text: string): string => `${"  ".repeat(depth)}- ${text}`;

/** The node and its ancestors, outermost first. */
export const ancestry = (snapshot: ParsedSnapshot, node: SnapNode): SnapNode[] => {
    const chain: SnapNode[] = [];
    for (let at: SnapNode | undefined = node; at !== undefined; at = at.parent === undefined ? undefined : snapshot.nodes[at.parent]) {
        chain.unshift(at);
    }
    return chain;
};
