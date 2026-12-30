// Loaded into knip's process ahead of it (dead-code.mjs, `node --import`), so its cache can serve every checkout
// (knip-cache.mjs). knip holds an entry of any of its caches against `fs.statSync`'s mtime and size: here that mtime is a
// number for the content (content-stamps.mjs), for whatever lies in the tree outside node_modules. What knip parses again
// each run beside that cache is kept too (`publishedAt`, below), and a tree with a lent install is read alone (`lender`).
import { hash } from "node:crypto";
import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { basename, dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { contentStamps } from "./content-stamps.mjs";

// Files parsed again before a run writes the per-file cache back: that write is 90 MB and 0.9 s, and each file fewer than
// a millisecond to the runs that parse it meanwhile.
const WORTH_WRITING = 200;
// The cache of what plugins read in config files (`plugins-<workspace>--<version>`), beside the per-file one (`root--…`).
const PLUGINS = `plugins-`;
// A config written in code answers for what it imports too, which its own text does not show changing.
const CODE = /\.[cm]?[jt]s$/u;
const LOADS_MORE = /["'`](?:\.{1,2}\/|@intentic\/)/u;

const [, knip, ...args] = process.argv;
const cacheAt = args[args.indexOf(`--cache-location`) + 1];
const stamps = contentStamps(process.cwd());

const { statSync, writeFileSync } = fs;
fs.statSync = (path, options) => {
    const stats = statSync(path, options);
    if (typeof path !== `string` || stats === undefined || !stamps.covers(path)) {
        return stats;
    }
    const stamp = stats.isDirectory() ? stamps.directory(path) : stats.isFile() ? stamps.file(path) : undefined;
    if (stamp !== undefined) {
        stats.mtimeMs = stamp;
        stats.mtime = new Date(stamp);
    }
    return stats;
};

// Whole or not at all, as another checkout's run may be reading it.
fs.writeFileSync = (path, data, options) => {
    if (typeof path !== `string` || !path.startsWith(cacheAt + sep)) {
        writeFileSync(path, data, options);
        return;
    }
    const draft = `${path}.${process.pid}.tmp`;
    writeFileSync(draft, data, options);
    fs.renameSync(draft, path);
};

const there = new Map();
const exists = (path) => {
    if (!there.has(path)) {
        there.set(path, fs.existsSync(path));
    }
    return there.get(path);
};

// Whether an entry's imports lead into the tree that lent this one its install: set where they are led home (below), as one
// written while they were not still does.
let astray = () => false;

// Whether a file's imports still lead where its entry says. A module moved, or a package taken out, since then leaves the
// entry of an importer whose text is the same pointing at nothing; an import that led nowhere may lead somewhere now.
const importsHold = ({ internal, external, programFiles, entryFiles, unresolved }) =>
    unresolved.size === 0 &&
    [...internal.keys(), ...programFiles, ...entryFiles].every(exists) &&
    [...external].every(({ filePath }) => filePath === undefined || exists(filePath));

const dist = join(dirname(knip), `../dist`);
const inKnip = (path) => import(pathToFileURL(join(dist, path)).href);
const { FileEntryCache } = await inKnip(`util/file-entry-cache.js`);
const { getFileDescriptor, reconcile } = FileEntryCache.prototype;
const isPlugins = (cache) => basename(cache.filePath).startsWith(PLUGINS);
const read = new WeakMap();

FileEntryCache.prototype.getFileDescriptor = function (path) {
    const seen = this.normalizedEntries.size;
    const descriptor = getFileDescriptor.call(this, path);
    // The same descriptor as an earlier ask's, judged then.
    if (this.normalizedEntries.size === seen) {
        return descriptor;
    }
    const { data } = descriptor.meta;
    const strays = data !== undefined && !isPlugins(this) && astray(data.imports);
    const moved =
        data !== undefined && (isPlugins(this) ? CODE.test(path) && LOADS_MORE.test(fs.readFileSync(path, `utf8`)) : !importsHold(data.imports));
    if (strays || moved) {
        descriptor.changed = true;
        descriptor.meta.data = undefined;
    }
    // Not one whose imports do not hold: an import that leads nowhere would have it counted every run.
    if (strays || (data === undefined && descriptor.changed)) {
        read.set(this, (read.get(this) ?? 0) + 1);
    }
    return descriptor;
};

// knip drops every entry once a file is added or gone (6.59), as an import may lead elsewhere then. importsHold asks that of
// each entry, so the others stay, whichever checkout wrote them.
FileEntryCache.prototype.setPaths = () => {};

FileEntryCache.prototype.reconcile = function () {
    const count = read.get(this) ?? 0;
    if (count >= WORTH_WRITING || (count > 0 && (isPlugins(this) || !exists(this.filePath)))) {
        reconcile.call(this);
    }
};

/* TWO SHORTCUTS REST ON ONE KNIP MODULE EACH, AS IT WAS READ (knip 6.59, 2026-12-30). A hook cannot tell that knip moved
   from under it: a method knip no longer calls says nothing, and what throws while a published type is parsed knip skips
   without a word. So a shortcut is taken over that very text only. Over another, or none to read, knip runs as it does
   without it, slower, and one line on stderr says so; the check itself is never lost to a knip upgrade. Neither shortcut
   needs the other, so each is judged alone. knip-cache.test.mjs fails while one is off: read the module and its shortcut
   again, then put the new hash here. */
const shortcut = async (path, as, take) => {
    try {
        const now = hash(`sha1`, fs.readFileSync(join(dist, path)));
        if (now !== as) {
            throw new Error(`its sha1 is ${now}, and ${as} is the one read`);
        }
        await take();
    } catch (error) {
        console.error(`knip-preload: the shortcut over knip's ${path} is off, so this scan is slower: ${error.message.replaceAll(/\s+/gu, ` `)}`);
    }
};

/* A LENT INSTALL LEADS BACK TO THE TREE THAT BORROWED IT (2026-12-30). A base snapshot's node_modules are links into the
   checkout that asked (check-snapshot.mjs lendModules), so a workspace package named in a config file led knip into that
   checkout's source, and on through 5,900 of its files, parsed anew every run as files of no workspace: 1.5 s of a base's
   3.8 s scan. What only the asker's text names counted as used at the base besides. A path the resolver finds in the
   lender's tree is therefore the same path in this one, as with an install of its own; what is installed stays the
   lender's. */
const root = process.cwd();
const modules = join(root, `node_modules`);
const lender = fs.existsSync(modules) ? dirname(fs.realpathSync(modules)) : root;
if (lender !== root) {
    await shortcut(`util/resolve.js`, `ed51984045df1df10fb8a2abc16522a3a28036ef`, () => {
        const { ResolverFactory } = createRequire(fs.realpathSync(join(dist, `util/resolve.js`)))(`oxc-resolver`);
        const lent = (path) => path?.startsWith(lender + sep) && !path.startsWith(root + sep) && !path.includes(`${sep}node_modules${sep}`);
        const home = (path) => (lent(path) ? root + path.slice(lender.length) : path);
        for (const ask of [`sync`, `resolveFileSync`]) {
            const resolve = ResolverFactory.prototype[ask];
            ResolverFactory.prototype[ask] = function (from, specifier) {
                const found = resolve.call(this, from, specifier);
                return { ...found, path: home(found.path), packageJsonPath: home(found.packageJsonPath) };
            };
        }
        astray = ({ internal, programFiles, entryFiles }) => [...internal.keys(), ...programFiles, ...entryFiles].some(lent);
    });
}

/* THE TYPES A PACKAGE PUBLISHES ARE READ ONCE (2026-12-30). For what they import, knip parses each published package's built
   declarations every run and keeps nothing: 1,176 files, 0.45 s and 235 MB of a turn's 2.9 s scan. It asks its own parser
   with a resolver that never resolves, so the answer is the path's and the text's alone, and is kept by both. The one
   module that asks is handed this function in place of knip's; what it reads of the answer is what is kept. */
let parsed;
let kept = {};
const asked = {};
let added = false;
const publishedImports = (path, text, ...rest) => {
    const key = hash(`sha1`, `${path}\0${text}`);
    if (kept[key] === undefined) {
        const { programFiles, unresolved } = parsed(path, text, ...rest).imports;
        kept[key] = {
            programFiles: [...programFiles],
            unresolved: [...unresolved].map(({ specifier, pos, line, col }) => ({ specifier, pos, line, col })),
        };
        added = true;
    }
    asked[key] = kept[key];
    return { imports: asked[key] };
};
export { publishedImports as _getImportsAndExports };

await shortcut(`typescript/get-published-type-dependencies.js`, `1b5dee00459619d4260586327829c928b17e317f`, async () => {
    const { version } = await inKnip(`version.js`);
    ({ _getImportsAndExports: parsed } = await inKnip(`typescript/get-imports-and-exports.js`));
    const publishedAt = join(cacheAt, `published-${version}.json`);
    try {
        kept = JSON.parse(fs.readFileSync(publishedAt, `utf8`));
    } catch {
        // nothing kept yet, or a file that is not an answer: each is parsed, as knip does
    }
    registerHooks({
        resolve: (specifier, context, next) =>
            specifier === `./get-imports-and-exports.js` && context.parentURL?.endsWith(`/typescript/get-published-type-dependencies.js`)
                ? { url: import.meta.url, format: `module`, shortCircuit: true }
                : next(specifier, context),
    });
    process.on(`exit`, () => {
        if (!added) {
            return;
        }
        try {
            fs.writeFileSync(publishedAt, JSON.stringify(asked));
        } catch {
            // an answer that cannot be kept is parsed again next time
        }
    });
});
