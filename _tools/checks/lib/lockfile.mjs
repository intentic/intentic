// Reads pnpm-lock.yaml and the catalogs with a line scanner, not a YAML parser, since these checks run before `pnpm
// install`. Indentation (2/4/6/8) is the grammar; each level's anchor keeps them mutually exclusive, and a shape the
// scanner stops recognizing appears as an empty region, reported as drift.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./repo.mjs";

export const unquote = (value) =>
    /^'.*'$/s.test(value) ? value.slice(1, -1).replaceAll("''", "'") : /^".*"$/s.test(value) ? value.slice(1, -1) : value;

const LEVELS = [
    { depth: 2, of: "importer" },
    { depth: 4, of: "block" },
    { depth: 6, of: "entry" },
];
const SPECIFIER = /^ {8}specifier:[ \t]*(.*?)[ \t]*$/;
// The line below `specifier:`: what it resolved to, the reachability walk's starting point.
const VERSION = /^ {8}version:[ \t]*(.*?)[ \t]*$/;

// Lines of one column-0 region, from its key to the next column-0 line, blanks included.
const region = (lines, name) => {
    const found = [];
    let inside = false;
    for (const line of lines) {
        if (/^\S/.test(line)) {
            inside = line.startsWith(`${name}:`);
            continue;
        }
        if (inside) {
            found.push(line);
        }
    }
    return found;
};

// Reads `importers:` as importer -> block -> { name: specifier }, plus every `version:` an importer resolved.
const readImporters = (lines) => {
    const recorded = new Map();
    const installed = [];
    let currentImporter, section, entry;
    for (const line of region(lines, "importers")) {
        const level = LEVELS.find(({ depth }) => new RegExp(String.raw`^ {${depth}}\S`).test(line));
        const key = level && new RegExp(String.raw`^ {${level.depth}}(\S.*?):[ \t]*$`).exec(line);
        if (key) {
            const name = unquote(key[1]);
            if (level.of === "importer") {
                currentImporter = name;
                recorded.set(currentImporter, new Map());
            } else if (level.of === "block") {
                section = name;
                // `?.`: a level without its parent means the shape moved; the empty result is reported as drift, not a
                // crash.
                recorded.get(currentImporter)?.set(section, new Map());
            } else {
                entry = name;
            }
            continue;
        }
        const specifier = SPECIFIER.exec(line);
        if (specifier) {
            recorded.get(currentImporter)?.get(section)?.set(entry, unquote(specifier[1]));
        }
        const version = VERSION.exec(line);
        if (version) {
            installed.push([entry, unquote(version[1])]);
        }
    }
    return { recorded, installed };
};

// Reads `catalogs:` as catalog name -> { dependency: specifier }: the same catalogs `--frozen-lockfile` compares
// against pnpm-workspace.yaml. One level deeper than the manifest; the specifier is the comparable half.
const readCatalogued = (lines) => {
    const catalogued = new Map();
    let recordedCatalog, cataloguedEntry;
    for (const line of region(lines, "catalogs")) {
        const named = /^ {2}(\S.*?):[ \t]*$/.exec(line);
        if (named) {
            recordedCatalog = unquote(named[1]);
            catalogued.set(recordedCatalog, new Map());
            continue;
        }
        const dependency = /^ {4}(\S.*?):[ \t]*$/.exec(line);
        if (dependency) {
            cataloguedEntry = unquote(dependency[1]);
            continue;
        }
        const pinned = /^ {6}specifier:[ \t]*(.*?)[ \t]*$/.exec(line);
        if (pinned) {
            catalogued.get(recordedCatalog)?.set(cataloguedEntry, unquote(pinned[1]));
        }
    }
    return catalogued;
};

export const idOf = (name, value) =>
    value.startsWith("link:") ? undefined : value.startsWith("file:") || /^\d/.test(value) ? `${name}@${value}` : value;

// Reads `snapshots:` as package id -> [package id], from each entry's `dependencies:`/`optionalDependencies:` edges
// (including pnpm's alias form). `link:` targets are dropped; `file:` ones are kept, via idOf.
const readSnapshots = (lines) => {
    const edges = new Map();
    let snapshot, group;
    for (const line of region(lines, "snapshots")) {
        if (!line.trim()) {
            continue;
        }
        // 2 spaces is a package id, 4 a dependency group, 6 an edge: one region down from the same grammar.
        const id = /^ {2}(\S.*?):(?: \{\})?[ \t]*$/.exec(line);
        if (id) {
            snapshot = unquote(id[1]);
            edges.set(snapshot, []);
            continue;
        }
        if (/^ {4}\S/.test(line)) {
            group = line.trim().replace(/:$/, "");
            continue;
        }
        const edge = group === "dependencies" || group === "optionalDependencies" ? /^ {6}(\S.*?):[ \t]*(.*?)[ \t]*$/.exec(line) : null;
        const to = edge && idOf(unquote(edge[1]), unquote(edge[2]));
        if (to) {
            edges.get(snapshot)?.push(to);
        }
    }
    return edges;
};

// What `readLockfile` returns:
// recorded importer -> block -> { name: specifier }
// installed [name, version] pairs, the reachability roots
// catalogued catalog name -> { dependency: specifier }
// edges package id -> [package id]
export const readLockfile = () => {
    const lines = readFileSync(join(root, "pnpm-lock.yaml"), "utf8").split("\n");
    return { ...readImporters(lines), catalogued: readCatalogued(lines), edges: readSnapshots(lines) };
};

// Reads `packageManagerDependencies:` as package -> version: which pnpm the lockfile pins. A separate pass, since pnpm
// 12 writes this pin in a `---`-separated document ahead of the real lockfile that `readImporters` would otherwise
// overwrite.
export const readPackageManagerPin = () => {
    const pinned = new Map();
    let inside = false;
    let entry;
    for (const line of readFileSync(join(root, "pnpm-lock.yaml"), "utf8").split("\n")) {
        if (/^ {0,4}\S/.test(line)) {
            inside = /^ {4}packageManagerDependencies:[ \t]*$/.test(line);
            continue;
        }
        const named = /^ {6}(\S.*?):[ \t]*$/.exec(line);
        if (inside && named) {
            entry = unquote(named[1]);
            continue;
        }
        const version = /^ {8}version:[ \t]*(.*?)[ \t]*$/.exec(line);
        if (inside && version && entry !== undefined) {
            pinned.set(entry, unquote(version[1]));
        }
    }
    return pinned;
};

// The name of the `packageManagerDependencies:` entry a line opens, if it opens one.
const pinEntry = (line) => {
    const named = /^ {6}(\S.*?):[ \t]*$/.exec(line);
    return named === null ? undefined : unquote(named[1]);
};

// Splits a document's lines into those kept and the `packageManagerDependencies:` entries `drop` names, as
// `name@version`, taking each dropped entry's own lines out.
const takePins = (lines, drop) => {
    const kept = [];
    const dropped = [];
    let inside = false;
    let entry;
    for (const line of lines) {
        if (/^ {0,4}\S/.test(line)) {
            inside = /^ {4}packageManagerDependencies:[ \t]*$/.test(line);
        }
        entry = inside ? (pinEntry(line) ?? entry) : undefined;
        if (entry === undefined || !drop.has(entry) || !/^ {6}/.test(line)) {
            kept.push(line);
            continue;
        }
        const version = /^ {8}version:[ \t]*(.*?)[ \t]*$/.exec(line);
        if (version !== null) {
            dropped.push(`${entry}@${unquote(version[1])}`);
        }
    }
    return { kept, dropped };
};

// The lines without each record `ids` names: its two-space header, the deeper lines under it, and the blank after.
const withoutRecords = (lines, ids) => {
    const out = [];
    for (let at = 0; at < lines.length; at++) {
        const header = /^ {2}(\S.*?):[ \t]*(?:\{\})?[ \t]*$/.exec(lines[at]);
        if (header === null || !ids.has(unquote(header[1]))) {
            out.push(lines[at]);
            continue;
        }
        while (/^ {3,}\S/.test(lines[at + 1] ?? "")) {
            at++;
        }
        at += lines[at + 1] === "" ? 1 : 0;
    }
    return out;
};

// The lockfile text without the package-manager pins `drop` names, a Set of package names. Only the first `---`
// document changes, the one pnpm 12 keeps the pin in: each dropped entry leaves `packageManagerDependencies:`, and its
// `packages:` and `snapshots:` records go too unless a snapshot left in the document still names it as
// `name: version`. The real lockfile after the next `---` comes back byte for byte.
export const withoutPackageManagerPins = (text, drop) => {
    const lines = text.split("\n");
    const second = lines.indexOf("---", 1);
    const { kept, dropped } = takePins(second === -1 ? lines : lines.slice(0, second), drop);
    const named = new Set(
        kept.flatMap((line) => {
            const dependency = /^ {6}(\S.*?):[ \t]+(\S.*?)[ \t]*$/.exec(line);
            return dependency === null ? [] : [`${unquote(dependency[1])}@${unquote(dependency[2])}`];
        }),
    );
    const orphaned = new Set(dropped.filter((id) => !named.has(id)));
    return [...withoutRecords(kept, orphaned), ...(second === -1 ? [] : lines.slice(second))].join("\n");
};

// The catalogs pnpm-workspace.yaml declares, catalog name -> { dependency: version }. Same scanner. `catalog:` at column 0
// is the default catalog, its versions under `entries:` beside the catalog's own settings (`mode`, `unused`), or
// directly under `catalog:` in the older flat form; `catalogs:` is a level of named ones above it, each of which may
// also hold its versions under `entries:`.
// Which block a column-0 line opens: the default catalog, the level of named ones, or neither.
const topLevelOf = (line) => (line.startsWith("catalog:") ? "default" : line.startsWith("catalogs:") ? "named" : undefined);

// Each catalog's lines, comments and blanks dropped, re-indented as if the catalog itself sat at column 0.
const catalogBlocks = (lines) => {
    const blocks = new Map();
    let top, name;
    for (const line of lines) {
        if (/^\S/.test(line)) {
            top = topLevelOf(line);
            name = top === "default" ? "default" : undefined;
            if (name !== undefined) {blocks.set(name, []);}
            continue;
        }
        if (top === undefined || /^\s*(#|$)/.test(line)) {continue;}
        // A 2-space key inside `catalogs:` names the catalog the deeper lines below belong to.
        const named = top === "named" ? /^ {2}(\S.*?):[ \t]*$/.exec(line) : null;
        if (named === null) {
            blocks.get(name)?.push(line.slice(top === "default" ? 2 : 4));
            continue;
        }
        name = unquote(named[1]);
        blocks.set(name, []);
    }
    return blocks;
};

// One catalog's versions: its `entries:` when it has them beside its settings, otherwise every key of the flat form.
const versionsOf = (lines) => {
    const nested = lines.includes("entries:");
    const entry = nested ? /^ {2}(\S.*?):[ \t]*(.+?)[ \t]*$/ : /^(\S.*?):[ \t]*(.+?)[ \t]*$/;
    const versions = new Map();
    let inEntries = !nested;
    for (const line of lines) {
        if (nested && /^\S/.test(line)) {
            inEntries = line === "entries:";
            continue;
        }
        const mapping = inEntries ? entry.exec(line) : null;
        if (mapping !== null) {versions.set(unquote(mapping[1]), unquote(mapping[2]));}
    }
    return versions;
};

export const readCatalogs = () => {
    const blocks = catalogBlocks(readFileSync(join(root, "pnpm-workspace.yaml"), "utf8").split("\n"));
    const catalogs = new Map([["default", new Map()]]);
    for (const [name, lines] of blocks) {catalogs.set(name, versionsOf(lines));}
    return catalogs;
};
