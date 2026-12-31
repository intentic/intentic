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
    if (printed.length < 2 || printed.charCodeAt(0) !== 34 || printed.charCodeAt(printed.length - 1) !== 34) {
        return printed;
    }
    const inner = printed.slice(1, -1);
    if (inner.indexOf("\\") === -1) {
        return inner;
    }
    return inner.replace(/\\(x[0-9a-fA-F]{2}|.)/gu, (_all, code: string) =>
        code.startsWith("x") && code.length === 3 ? String.fromCharCode(Number.parseInt(code.slice(1), 16)) : (ESCAPES.get(code) ?? code),
    );
};

const parseName = (rest: string): ParsedName => {
    if (rest.length === 0 || rest.charCodeAt(0) !== 34) {
        return { name: undefined, after: rest };
    }
    let hasEscapeOrControl = false;
    let end = -1;
    for (let at = 1; at < rest.length; at += 1) {
        const code = rest.charCodeAt(at);
        if (code === 92) {
            hasEscapeOrControl = true;
            at += 1;
            continue;
        }
        if (code === 34) {
            end = at;
            break;
        }
        if (code < 32) {
            hasEscapeOrControl = true;
        }
    }
    if (end === -1) {
        return { name: undefined, after: rest };
    }
    const after = rest.slice(end + 1);
    if (!hasEscapeOrControl) {
        return { name: rest.slice(1, end), after };
    }
    const quoted = rest.slice(0, end + 1);
    try {
        return { name: String(JSON.parse(quoted)), after };
    } catch {
        // a name Playwright printed is JSON; one that is not is kept as printed, quotes and all.
        return { name: quoted, after };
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
    let roleEnd = 0;
    while (roleEnd < key.length) {
        const code = key.charCodeAt(roleEnd);
        if (code === 32 || code === 9 || code === 13 || code === 10) {
            break;
        }
        roleEnd += 1;
    }
    const role = key.slice(0, roleEnd);
    let restStart = roleEnd;
    while (restStart < key.length && key.charCodeAt(restStart) === 32) {
        restStart += 1;
    }
    const { name, after } = restStart < key.length ? parseName(key.slice(restStart)) : { name: undefined, after: "" };
    const attrs: string[] = [];
    let ref: string | undefined;
    let pointer = false;
    let open = after.indexOf("[");
    while (open !== -1) {
        const close = after.indexOf("]", open + 1);
        if (close === -1) {
            break;
        }
        const attr = after.slice(open + 1, close);
        if (attr.startsWith("ref=")) {
            ref = attr.slice(4);
        } else if (attr === "cursor=pointer") {
            pointer = true;
        } else if (!attr.startsWith("box=")) {
            attrs.push(attr);
        }
        open = after.indexOf("[", close + 1);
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
    let lineStart = 0;
    const bodyLength = body.length;
    while (lineStart <= bodyLength) {
        const nextNl = body.indexOf("\n", lineStart);
        const lineEnd = nextNl === -1 ? bodyLength : nextNl;
        let spaces = lineStart;
        while (spaces < lineEnd && body.charCodeAt(spaces) === 32) {
            spaces += 1;
        }
        if (spaces + 1 < lineEnd && body.charCodeAt(spaces) === 45 && body.charCodeAt(spaces + 1) === 32) {
            const depth = (spaces - lineStart) / 2;
            const raw = body.slice(spaces + 2, lineEnd);
            const { key, value } = splitLine(raw);
            const parts = parseKey(key);
            while (open.length > 0 && (open.at(-1)?.depth ?? -1) >= depth) {
                open.pop();
            }
            const parent = open.length > 0 ? open.at(-1) : undefined;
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
        if (nextNl === -1) {
            break;
        }
        lineStart = nextNl + 1;
    }
    return { preamble, nodes, byRef };
};

/** The node's own line printed again: role, name, state and ref, without its value; `pointer` keeps `[cursor=pointer]`. */
export const keyText = (node: SnapNode, options: { readonly pointer?: boolean; readonly drop?: ReadonlySet<string> } = {}): string => {
    const name = node.name === undefined ? "" : ` ${JSON.stringify(node.name)}`;
    let attrs = "";
    for (const attr of node.attrs) {
        if (options.drop?.has(attr) !== true) {
            attrs += ` [${attr}]`;
        }
    }
    const ref = node.ref === undefined ? "" : ` [ref=${node.ref}]`;
    return `${node.role}${name}${attrs}${ref}${options.pointer === true && node.pointer ? " [cursor=pointer]" : ""}`;
};

/** A value as a line prints it, cut at `max` characters. */
export const shortValue = (value: string, max = 120): string => {
    const flat = value.indexOf("\n") === -1 ? value : value.replaceAll("\n", " ");
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** One line at `depth`: `raw` as printed, or a key and an optional value. */
export const lineAt = (depth: number, text: string): string => `${"  ".repeat(depth)}- ${text}`;
