// The English message catalogs, and which one answers a `t()` from where it is written.
import { dirname } from "node:path";
import { perTree } from "./tree.mjs";

// A message catalog's JSON, or the one-line finding that names why `path` cannot be read as one.
const CONFLICT_MARKER = /^(?:<{7}|={7}|>{7})(?: |$)/m;

export const parseCatalog = (path, text) => {
    const marker = CONFLICT_MARKER.exec(text);
    if (marker !== null) {
        return { problem: `${path} has unresolved merge-conflict markers (line ${text.slice(0, marker.index).split("\n").length})` };
    }
    try {
        return { tree: JSON.parse(text) };
    } catch (error) {
        return { problem: `${path} is not valid JSON: ${error.message}` };
    }
};

// Where a catalog mounts in the one message tree, which decides the keys its messages answer to. The editor's own
// catalog is at the root; everything else is namespaced away from it, so two packages cannot claim one key.
// An extension's `t` is bound to its own slice (`extensionT`), so its call sites name keys RELATIVE to that mount —
// which is why the table maps a directory to a prefix for resolution rather than to the mount itself.
const CATALOGS = [
    { dir: "_editor/ui/src/i18n/locales", prefix: "ui.", owns: ["_editor/ui/src/", "_editor/web/src/", "_editor/desktop-app/src/", "_editor/share-viewer/src/"] },
    // `local/` too: the sandbox face's bootstrap (local/sandbox.ts) draws the app's words before the editor runs.
    { dir: "_editor/desktop-app/src/i18n/locales", prefix: "desktop.", owns: ["_editor/desktop-app/src/", "_editor/desktop-app/local/"] },
    { dir: "_editor/share-viewer/src/i18n/locales", prefix: "viewer.", owns: ["_editor/share-viewer/src/"] },
    { dir: "_editor/web/src/app/i18n/locales", prefix: "", owns: ["_editor/web/src/"] },
    // What Intentic OS says where there is no app. No `t()` reads it: i18n-keys.mjs knows how its programs ask.
    { dir: "_hosts/os/locales", prefix: "os.", owns: [] },
];

const EXTENSION_CATALOG = /^_extensions\/[^/]+\/src\/locales\/en\.json$/;
const EXTENSIONS = "_extensions/";

/** Whether `path` is one of the catalogs, or a place whose `t()` calls one answers. */
export const isCatalog = (path) => EXTENSION_CATALOG.test(path) || CATALOGS.some(({ dir }) => path === `${dir}/en.json`);
export const readsCatalog = (path) => path.startsWith(EXTENSIONS) || CATALOGS.some(({ owns }) => owns.some((dir) => path.startsWith(dir)));

// A catalog's messages by their dotted key: a branch is an object, a message a string.
const leaves = (tree, prefix) =>
    Object.entries(tree).flatMap(([name, value]) => (value instanceof Object ? leaves(value, `${prefix}${name}.`) : [[`${prefix}${name}`, String(value)]]));

/**
 * Every English catalog in `tree` (tree.mjs): `path`, `prefix`, the directories whose calls it answers (`owns`),
 * `messages` (the key a call site spells to its English), the `json` it was read from, and `problem` when it cannot be
 * parsed. An extension's own catalog is reached from its own files only.
 */
export const catalogsOf = perTree((tree) => {
    const all = [
        ...CATALOGS.map((catalog) => ({ ...catalog, path: `${catalog.dir}/en.json` })),
        ...tree
            .paths()
            .filter((path) => EXTENSION_CATALOG.test(path))
            .map((path) => ({ dir: dirname(path), prefix: "", owns: [`${path.split("/").slice(0, 2).join("/")}/`], path })),
    ];
    tree.load(all.map(({ path }) => path));
    return all.map(({ path, prefix, owns }) => {
        const text = tree.read(path);
        if (text === undefined) {
            throw new Error(`no message catalog at ${path}`);
        }
        const { tree: json = {}, problem } = parseCatalog(path, text);
        return { path, prefix, owns, json, problem, messages: new Map(leaves(json, prefix)) };
    });
});

/** The catalogs a call in the file at `path` may name a message of. */
export const reachableFrom = (tree, path) => catalogsOf(tree).filter(({ owns }) => owns.some((dir) => path.startsWith(dir)));
