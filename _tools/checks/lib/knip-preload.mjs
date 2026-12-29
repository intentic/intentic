// Loaded into knip's process ahead of it (dead-code.mjs, `node --import`), so its cache can serve every checkout
// (knip-cache.mjs). knip holds an entry of any of its caches against `fs.statSync`'s mtime and size: here that mtime is a
// number for the content (content-stamps.mjs), for whatever lies in the tree outside node_modules.
import fs from "node:fs";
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

// Whether a file's imports still lead where its entry says. A module moved, or a package taken out, since then leaves the
// entry of an importer whose text is the same pointing at nothing; an import that led nowhere may lead somewhere now.
const importsHold = ({ internal, external, programFiles, entryFiles, unresolved }) =>
    unresolved.size === 0 &&
    [...internal.keys(), ...programFiles, ...entryFiles].every(exists) &&
    [...external].every(({ filePath }) => filePath === undefined || exists(filePath));

const { FileEntryCache } = await import(pathToFileURL(join(dirname(knip), `../dist/util/file-entry-cache.js`)).href);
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
    if (data !== undefined && (isPlugins(this) ? CODE.test(path) && LOADS_MORE.test(fs.readFileSync(path, `utf8`)) : !importsHold(data.imports))) {
        descriptor.changed = true;
        descriptor.meta.data = undefined;
    } else if (descriptor.changed) {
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
