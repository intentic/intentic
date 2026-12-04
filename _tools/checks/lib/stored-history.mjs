/* STORED HISTORIES, read off the source, and what changed in them since a release.

   A stored document's `history` (defineDocument in the sandbox's store/evolution/documents.ts) is the conversions that
   bring every earlier shape of its file to today's. A release that shipped one wrote files that only its conversions, in
   its order, bring forward, so a shipped conversion is never edited, reordered or removed: a new one is appended.

   Read without a parser, as every check is: each `history: [ … ]` literal in a module that calls `defineDocument(`,
   keyed by the top-level declaration it sits in (the document's export name, or the factory that builds it), split into
   its top-level entries. An entry is its text with comments and blanks dropped, plus, for a name standing alone as an
   entry or an argument (`modelLadder`, `at("retention", restorePointsKept)`), that name's own top-level definition in
   the module or the one module that exports it, so an edit to a conversion kept beside the document shows too. A name
   whose definition is an array literal (`...SETTINGS_HISTORY`) is a history of its own, judged the same way, so
   appending to it is not an edit of the documents that spread it. Not seen: a change deeper than one name (a helper the
   conversion calls), which the shape checks' type-level replay is for. */
import { allowedAt } from "./allow.mjs";
import { closeOf, codeOf } from "./code-mask.mjs";

const CHECK = "stored-history";

// A top-level declaration: at column 0, so anything indented is inside one.
const DECLARATION = /^(?:export\s+)?(?:const|let|(?:async\s+)?function\*?)\s+([A-Za-z_$][\w$]*)/gm;
// A `history:` property whose value is an array literal, matched in masked code (comments and string insides blanked).
const HISTORY = /(?<![\w$.])history\s*:\s*\[/g;
const IDENTIFIER = /(?<![\w$])[A-Za-z_$][\w$]*/g;
const NOT_NAMES = new Set(["undefined", "null", "true", "false", "this", "void", "typeof", "as", "satisfies", "new", "await"]);
const IMPORT = /\bimport\s+(type\s+)?\{([^}]*)\}\s*from\b/g;

const lineAt = (text, offset) => {
    let line = 1;
    for (let at = text.indexOf("\n"); at !== -1 && at < offset; at = text.indexOf("\n", at + 1)) {
        line += 1;
    }
    return line;
};

// Where the comment opening at `at` ends, or -1 when none opens there.
const commentEnd = (text, at) => {
    if (text[at] !== "/" || (text[at + 1] !== "/" && text[at + 1] !== "*")) {
        return -1;
    }
    const [closer, skip] = text[at + 1] === "/" ? ["\n", 0] : ["*/", 2];
    const end = text.indexOf(closer, at + 2);
    return end === -1 ? text.length : end + skip;
};

// Where the string opening at `at` ends, past its closing quote.
const stringEnd = (text, at) => {
    let end = at + 1;
    while (end < text.length && text[end] !== text[at]) {
        end += text[end] === "\\" ? 2 : 1;
    }
    return end + 1;
};

const QUOTES = new Set([`"`, "'", "`"]);

/** `text` with its comments and every blank outside a string dropped, and a trailing comma before a closer: two spellings
 * of one entry that differ only by formatting or a comment read the same. */
export const stripped = (text) => {
    let out = "";
    let at = 0;
    while (at < text.length) {
        const comment = commentEnd(text, at);
        if (comment !== -1) {
            at = comment;
        } else if (QUOTES.has(text[at])) {
            const end = stringEnd(text, at);
            out += text.slice(at, end);
            at = end;
        } else {
            out += /\s/u.test(text[at]) ? "" : text[at];
            at += 1;
        }
    }
    return out.replace(/,([)\]}])/g, "$1");
};

// The end of a declaration's value: its `;` at bracket depth 0, else where the next top-level declaration starts.
const valueEnd = (code, from, limit) => {
    let depth = 0;
    for (let at = from; at < limit; at++) {
        const char = code[at];
        if (char === "(" || char === "[" || char === "{") {
            depth += 1;
        } else if (char === ")" || char === "]" || char === "}") {
            depth -= 1;
        } else if (char === ";" && depth === 0) {
            return at;
        }
    }
    return limit;
};

// The `=` that starts a const's value, past any type annotation (whose arrows are `=>`).
const assignment = (code, from, limit) => {
    for (let at = from; at < limit; at++) {
        if (code[at] === "=" && code[at + 1] !== ">" && code[at + 1] !== "=" && !"=!<>".includes(code[at - 1])) {
            return at;
        }
    }
    return -1;
};

// Where the next top-level statement after `from` starts: a line opening at column 0 with anything but a closer. A
// function declaration has no `;` of its own, so without this its value would run on into a type or an interface after it.
const nextStatement = (code, from) => {
    const next = /\n(?=[^\s)\]}])/g;
    next.lastIndex = from;
    const found = next.exec(code);
    return found === null ? code.length : found.index + 1;
};

// One module read once: its masked code, its top-level declarations and the names it imports.
const moduleOf = (path, text) => {
    const code = codeOf(text);
    const starts = [...code.matchAll(DECLARATION)].map((match) => ({
        name: match[1],
        start: match.index,
        isFunction: !/^(?:export\s+)?(?:const|let)\b/.test(match[0]),
    }));
    const declarations = starts.map(({ name, start, isFunction }, index) => {
        const following = starts[index + 1]?.start ?? code.length;
        const limit = isFunction ? Math.min(following, nextStatement(code, start)) : following;
        const equals = isFunction ? -1 : assignment(code, start, limit);
        const valueStart = equals === -1 ? start : equals + 1 + (/^\s*/.exec(code.slice(equals + 1))?.[0].length ?? 0);
        return { name, start, valueStart, end: valueEnd(code, valueStart, limit), exported: text.startsWith("export", start) };
    });
    const imports = new Map();
    for (const [, typeOnly, names] of code.matchAll(IMPORT)) {
        for (const spec of names.split(",")) {
            const parts = spec.trim().split(/\s+as\s+/);
            const imported = parts[0].replace(/^type\s+/, "");
            if (typeOnly === undefined && !parts[0].startsWith("type ") && imported !== "") {
                imports.set(parts[1] ?? imported, imported);
            }
        }
    }
    return { path, text, code, lines: text.split("\n"), declarations, byName: new Map(declarations.map((entry) => [entry.name, entry])), imports };
};

// The entries of the array literal opening at `open`, each `{ start, end, line }` in the module's text.
const entriesOf = (module, open) => {
    const { code, text } = module;
    const close = closeOf(code, open);
    const end = close === -1 ? code.length : close;
    const found = [];
    let depth = 0;
    let from = open + 1;
    const push = (to) => {
        const lead = /^\s*/.exec(code.slice(from, to))[0].length;
        if (code.slice(from, to).trim() !== "") {
            found.push({ start: from + lead, end: to, line: lineAt(text, from + lead) });
        }
    };
    for (let at = open + 1; at < end; at++) {
        const char = code[at];
        if (char === "(" || char === "[" || char === "{") {
            depth += 1;
        } else if (char === ")" || char === "]" || char === "}") {
            depth -= 1;
        } else if (char === "," && depth === 0) {
            push(at);
            from = at + 1;
        }
    }
    push(end);
    return found;
};

// The names in an entry that stand alone, as the entry itself (spread or not) or as a whole argument or element.
const standingNames = (code) => {
    const names = [];
    for (const match of code.matchAll(IDENTIFIER)) {
        const name = match[0];
        if (NOT_NAMES.has(name)) {
            continue;
        }
        let before = match.index - 1;
        while (before >= 0 && /\s/u.test(code[before])) {
            before -= 1;
        }
        if (code.slice(before - 2, before + 1) === "...") {
            before -= 3;
            while (before >= 0 && /\s/u.test(code[before])) {
                before -= 1;
            }
        }
        let after = match.index + name.length;
        while (after < code.length && /\s/u.test(code[after])) {
            after += 1;
        }
        if ((before < 0 || "([,".includes(code[before])) && (after >= code.length || ")],".includes(code[after]))) {
            names.push(name);
        }
    }
    return names;
};

// Every exported top-level declaration among `modules`, by name, with the module that holds it.
const exportsOf = (modules) => {
    const exported = new Map();
    for (const module of modules) {
        for (const declaration of module.declarations.filter(({ exported: isExported }) => isExported)) {
            exported.set(declaration.name, [...(exported.get(declaration.name) ?? []), { module, declaration }]);
        }
    }
    return exported;
};

// Reads entries across one revision's modules: `read(module, open)` the array opening at `open`, queueing on `lists` each
// named list an entry spreads, and adding to `unresolved` each imported name no module given defines.
const entryReader = (modules) => {
    const exported = exportsOf(modules);
    const lists = [];
    const unresolved = new Set();
    // A name an entry stands on, as its definition: the module's own, else the one module exporting what it imports.
    const resolve = (module, name) => {
        const own = module.byName.get(name);
        const imported = module.imports.get(name);
        if (own !== undefined || imported === undefined) {
            return own === undefined ? undefined : { module, declaration: own };
        }
        const exporters = exported.get(imported) ?? [];
        if (exporters.length === 0) {
            unresolved.add(imported);
        }
        return exporters.length === 1 ? exporters[0] : undefined;
    };
    // What a standing name adds to its entry: its definition's value (not its `export` or type annotation) and where it
    // is, or nothing for a document or a list (queued, a history of its own).
    const definitionOf = (module, name) => {
        const found = resolve(module, name);
        const value = found === undefined ? "" : found.module.code.slice(found.declaration.valueStart, found.declaration.end);
        if (found === undefined || value.startsWith("defineDocument")) {
            return undefined;
        }
        if (value.startsWith("[")) {
            lists.push({ key: found.declaration.name, ...found });
            return undefined;
        }
        const { module: home, declaration } = found;
        return {
            identity: `${name}=${stripped(home.text.slice(declaration.valueStart, declaration.end).replace(/^export\s+/u, ""))}`,
            site: { path: home.path, line: lineAt(home.text, declaration.start) },
        };
    };
    const read = (module, open) =>
        entriesOf(module, open).map(({ start, end, line }) => {
            const source = module.text.slice(start, end);
            const definitions = standingNames(module.code.slice(start, end))
                .map((name) => definitionOf(module, name))
                .filter((definition) => definition !== undefined);
            return {
                identity: [stripped(source), ...definitions.map((definition) => definition.identity)].join("\n"),
                line,
                sites: [{ path: module.path, line }, ...definitions.map((definition) => definition.site)],
                excerpt: source.replace(/\s+/gu, " ").trim().slice(0, 72),
            };
        });
    return { read, lists, unresolved };
};

// The documents a module defines, and its `history:` literals keyed by the top-level declaration each sits in.
const documentHistories = (module, read, { histories, declared, counts }) => {
    for (const declaration of module.declarations) {
        if (module.code.startsWith("defineDocument(", declaration.valueStart)) {
            declared.add(declaration.name);
        }
    }
    for (const match of module.code.matchAll(HISTORY)) {
        const owner = module.declarations.findLast(({ start }) => start <= match.index);
        if (owner !== undefined) {
            const count = (counts.get(owner.name) ?? 0) + 1;
            counts.set(owner.name, count);
            const open = match.index + match[0].length - 1;
            histories.set(count === 1 ? owner.name : `${owner.name}#${count}`, {
                path: module.path,
                line: lineAt(module.text, match.index),
                entries: read(module, open),
            });
        }
    }
};

/**
 * Every history `files` (path → text, one revision) holds, as key → `{ path, line, entries }`, each entry
 * `{ identity, line, sites, excerpt }` (`sites`: where it and each definition it stands on are); `declared` the documents defined; `unresolved` the imported names an entry stands on
 * whose defining module is not among `files`, for the caller to load and ask again.
 */
export const historiesOf = (files) => {
    const modules = [...files].map(([path, text]) => moduleOf(path, text));
    const { read, lists, unresolved } = entryReader(modules);
    const found = { histories: new Map(), declared: new Set(), counts: new Map() };
    for (const module of modules.filter(({ text }) => text.includes("defineDocument("))) {
        documentHistories(module, read, found);
    }
    // A spread or named list is read once, wherever it is reached from, and may reach another.
    for (let next = lists.shift(); next !== undefined; next = lists.shift()) {
        if (!found.histories.has(next.key)) {
            const { module, declaration } = next;
            found.histories.set(next.key, {
                path: module.path,
                line: lineAt(module.text, declaration.start),
                entries: read(module, declaration.valueStart),
            });
        }
    }
    return { histories: found.histories, declared: found.declared, unresolved };
};

/**
 * What `head` changed of the histories `base` shipped: for each history both hold, the first entry `base` has that is
 * not the same entry at the same place in `head` and that no allow excuses, as `{ key, path, line, index, excerpt, gone }`.
 * A history whose document is gone from `head` is retired with it and owes nothing; one whose document is still defined
 * but whose history is gone lost every entry. `headLines(path)` reads a head module's lines for `allow(stored-history)`:
 * on or above the entry or a definition it stands on, which excuses that entry alone, or on or above the `history:`
 * line, which excuses the whole history.
 */
export const shippedChanges = (base, head, headLines = () => []) => {
    const changes = [];
    for (const [key, shipped] of base.histories) {
        const now = head.histories.get(key);
        if (now === undefined) {
            const owner = key.split("#")[0];
            if (head.declared.has(owner) && shipped.entries.length > 0) {
                changes.push({
                    key,
                    path: shipped.path,
                    line: shipped.line,
                    index: 0,
                    excerpt: shipped.entries[0].excerpt,
                    gone: true,
                    unplaced: true,
                });
            }
            continue;
        }
        // An excused entry excuses itself alone: the first difference no allow covers is the finding.
        const excused = (at) =>
            [{ path: now.path, line: now.line }, ...(now.entries[at]?.sites ?? [])].some((site) => allowedAt(headLines(site.path), site.line, CHECK));
        const index = shipped.entries.findIndex((entry, at) => now.entries[at]?.identity !== entry.identity && !excused(at));
        if (index === -1) {
            continue;
        }
        const moved = now.entries[index];
        changes.push({ key, path: now.path, line: moved?.line ?? now.line, index, excerpt: shipped.entries[index].excerpt, gone: moved === undefined });
    }
    return changes.toSorted((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
};
