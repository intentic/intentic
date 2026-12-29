// What a machine can decide about a change, written into the tree so no model has to type it. By hand they run in any
// checkout of this repository:
//
//   node _tools/scripts/verify/fixers.mjs --worktree <dir> --paths a,b,c     (or --paths-file <file>, or --since <rev>)
//
// `--only format` runs what ci.yml's `autofix` job runs on main after a push, and commits as `style: apply formatters
// (CI)`: rustfmt on the crates the change touched, oxlint's own `--fix` on the lintable files it changed, the one derived
// writer that needs nothing but node (the translations), and the baselines of the whole-tree checks the
// change can move, lowered to what the tree holds (`tightenBaselines`). Only there: a baseline lowered in a conversation's
// own checkout would carry every other land's shrinkage as its diff.
//
// `--only derived` runs just the DERIVED writers. That is all the sandbox runs after a land, in the background and
// never as part of the land itself (the sandbox's conversations/land/rederive.ts): a land is a git operation, and the
// derived files it leaves out are written again from what landed. rustfmt and the baselines take the whole tree tens of
// seconds, so they stay commands a person or CI runs. The sandbox runs them in two halves:
// `--only derived:tracked`, the writers of files git tracks, under the repo lock, since a commit of the landed work has
// to carry what they write; then `--only derived:untracked`, the writers of what git ignores (the dist), with the lock
// already released, so a person's Commit never waits on a build it does not carry. Writers with disjoint
// declared outputs run together. State shapes waits for daemon indexes. Writers measured against every dirty path run alone.
//
// Every fixer is scoped to the change and idempotent: a second run writes nothing. It prints one JSON line on stdout,
// `{"ran":[…],"wrote":[…]}`, the fixers that ran and the repo-relative paths whose content moved, and exits 0; a bad
// argument exits 2. It touches nothing outside the tree it is pointed at.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { CHECKS } from "../../checks/manifest.mjs";
import { LINTABLE, oxlintIn } from "../../oxlint/added.mjs";
import { changedSince, git } from "../lib/git.mjs";

// Directories a crate walk never enters: build output and dependency trees hold no crate of this repository's.
const CRATE_SKIP = new Set(["node_modules", "target", "dist", "generated", ".cache", ".turbo", "out-tsc", ".git"]);
// A crate sits at most this deep below the root.
const CRATE_DEPTH = 4;

// Every directory holding a Cargo.toml, repo-relative.
export const crates = (root, dir = root, depth = 0) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (CRATE_SKIP.has(entry.name) || (entry.isDirectory() && entry.name.startsWith("."))) {
            return [];
        }
        if (entry.isDirectory()) {
            return depth < CRATE_DEPTH ? crates(root, join(dir, entry.name), depth + 1) : [];
        }
        return entry.name === "Cargo.toml" ? [relative(root, dir)] : [];
    });

// The crates holding any of `changed`; every crate when the change set is unknown.
export const touchedCrates = (root, changed) =>
    crates(root).filter((crate) => changed === undefined || changed.some((path) => path === crate || path.startsWith(`${crate}/`)));

// Whether cargo's formatter can run here at all.
export const rustfmtAvailable = (root) => spawnSync("cargo", ["fmt", "--version"], { cwd: root, encoding: "utf8" }).status === 0;

// Formats `list` in place; answers the crates whose files it changed.
const formatCrates = (root, list) =>
    list.filter((crate) => {
        const before = git(root, "status", "--porcelain", "--", crate);
        spawnSync("cargo", ["fmt", "--manifest-path", join(crate, "Cargo.toml"), "--all"], { cwd: root, stdio: "ignore" });
        return git(root, "status", "--porcelain", "--", crate) !== before;
    });

const BASELINES = "_tools/checks/baselines";
const baselinesIn = (root) => {
    const dir = join(root, BASELINES);
    return new Map((existsSync(dir) ? readdirSync(dir) : []).map((name) => [name, readFileSync(join(dir, name), "utf8")]));
};

/** The whole-tree checks that keep a baseline a change to `changed` can move (their `reads` in the manifest). */
export const ratchetsFor = (changed) => CHECKS.filter((check) => check.ratchet === true && changed.some((path) => check.reads === undefined || check.reads.test(path)));

// Lowers the baseline of each of those checks to what the tree holds (`--tighten`, lib/ratchet.mjs), side by side, since
// each writes its own files. A check that could not measure lowers nothing. Answers the baselines that moved.
const tightenBaselines = async (root, changed) => {
    const before = baselinesIn(root);
    await Promise.all(ratchetsFor(changed).map((check) => ended(process.execPath, [join(root, "_tools/checks", check.file), "--tighten"], root)));
    const after = baselinesIn(root);
    return [...before].filter(([name, text]) => after.get(name) !== text).map(([name]) => `${name} (baseline lowered)`);
};

// Each derived file's writer: the changed paths that call for it, and the command that writes it, run from `cwd`. What
// `writes` names is `merge=derived` in .gitattributes, so no land carries it and a rebase keeps the side it lands on;
// after a land the sandbox runs these (and only these) in the tree it wrote into instead. The translations are the exception: what a
// machine may decide about a hand-written catalog (dropping what English no longer has), merged like the rest of the file. A dependency names an earlier writer whose output this writer reads.
// `fresh`, where a writer has one, exits 0 when running it would write nothing, and spares the run.
//
// From source, never from a build: `bun` with the `@intentic/src` condition reads every workspace package's own src/,
// so a writer answers for the tree as it stands in any checkout with an install. The lock and the shapes used to read
// whatever dist an earlier build had left: in a worktree there was none, and the shapes freeze crashed on a dist that
// lacked a module new in the contract, so the stored shapes fell behind main's schemas unseen.
const CONTRACT_SOURCES = "_shared/sandbox-contract/src/";
const DAEMON_SOURCES = "_sandbox/sandbox/src/";
// A test is no source of anything derived: a land that moved only tests writes nothing again.
const TEST_FILE = /\.(?:test|testing)\.[mc]?tsx?$/u;
const under = (...prefixes) => (_root, path) => !TEST_FILE.test(path) && prefixes.some((prefix) => path.startsWith(prefix));
const FROM_SOURCE = ["bun", "--conditions=@intentic/src"];
const EXT_SHIMS = ["vue.js", "extension-api.js", "extension-manifest.js", "extension-ui.js", "vue-query.js"];
export const DERIVED = [
    {
        id: "contract lock",
        wants: under(
            CONTRACT_SOURCES,
            "_shared/extension-manifest/src/",
            "_shared/sandbox-contract/scripts/write-lock.mjs",
            "_tools/scripts/verify/fixers.mjs",
        ),
        cwd: "_shared/sandbox-contract",
        argv: [...FROM_SOURCE, "scripts/write-lock.mjs"],
        writes: ["_shared/sandbox-contract/contract.lock.json"],
    },
    {
        id: "daemon indexes",
        wants: under(DAEMON_SOURCES),
        cwd: "_sandbox/sandbox",
        argv: [process.execPath, "scripts/write-indexes.mjs"],
        writes: [
            "_sandbox/sandbox/src/bootstrap/state-registry.ts",
            "_sandbox/sandbox/src/app-raw-routes.ts",
            "_sandbox/sandbox/src/bootstrap/slices/slice-registry.ts",
            "_sandbox/sandbox/src/store/evolution/history-documents.generated.ts",
        ],
    },
    {
        id: "state shapes",
        after: "daemon indexes",
        wants: under(DAEMON_SOURCES, CONTRACT_SOURCES),
        cwd: "_sandbox/sandbox",
        argv: [...FROM_SOURCE, "src/store/shapes/write-state-shapes.ts", "--freeze"],
        // Most daemon lands touch no module a stored shape is made of; this exits 0 for one of those, in a tenth of the time.
        fresh: [process.execPath, "scripts/state-freeze-fresh.mjs"],
        // The shapes and, beside them, the defaults each document's keys read as (store/shapes/default-releases.ts).
        writes: ["_sandbox/sandbox/src/store/generated/state-shapes.json", "_sandbox/sandbox/src/store/generated/state-defaults.json"],
    },
    // The import map's shims re-export what the host hands an extension bundle, read off the kit's names.mjs and the
    // API's and manifest's own exports. Written by hand until 2026-10-20, and the kit gained `Await`, `Section`,
    // `SectionHeader`, `RowNote` and `InlineRename` without them: every bundle importing one would have failed to link.
    // vue's and vue-query's exports come from npm, so a new version of either calls for it too. So does a shim a change wrote
    // itself, since the land leaves it out: on 2026-12-29 vue-query gained an export, and its shim never reached main.
    {
        id: "extension shims",
        wants: under(
            "_shared/extension-ui/names.mjs",
            "_shared/extension-api/src/",
            "_shared/extension-manifest/src/",
            "_editor/web/scripts/generate-ext-shims.mjs",
            "_editor/web/public/ext-shims/",
            "pnpm-lock.yaml",
            "pnpm-workspace.yaml",
        ),
        cwd: "_editor/web",
        argv: [...FROM_SOURCE, "scripts/generate-ext-shims.mjs"],
        writes: EXT_SHIMS.map((file) => `_editor/web/public/ext-shims/${file}`),
    },
    // Main's dist, which every worktree overlays, rebuilt where a landed source left it stale. Until 2026-10-27 nothing
    // after a land did, and half a week's conversations found it stale and rebuilt their own (dist-rebuild.mjs says how
    // many). Writes nothing git tracks (`tracked: false`), so it never shows among what a land's fixers wrote, and the
    // sandbox runs it after the repo lock is released: a rebuild of a shared package takes tens of seconds, and every
    // Stage and Commit pressed after a land used to queue behind it.
    {
        id: "dist",
        tracked: false,
        wants: (_root, path) => /^_[\w-]+\/[\w-]+\/(?:src\/.+|[^/]+\.(?:json|mjs|mts))$/u.test(path) && !/\.test\.[mc]?ts$/u.test(path),
        cwd: ".",
        argv: [process.execPath, "_tools/scripts/build/dist-rebuild.mjs"],
        writes: [],
    },
    // A translation keeps only what English still says: a key `en.json` dropped leaves every other language's copy too.
    {
        id: "translations",
        wants: (_root, path) => /\/locales\/[\w-]+\.json$/.test(path),
        cwd: ".",
        argv: [process.execPath, "_tools/checks/i18n-catalogs.mjs", "--fix"],
        writes: [],
    },
];

// The writers whose output git tracks, and those (the dist) whose output it ignores: after a land only the first run
// under the repo lock (`--only derived:tracked`), and the second once it is released (`--only derived:untracked`).
const TRACKED_DERIVED = new Set(DERIVED.filter((writer) => writer.tracked !== false).map((writer) => writer.id));
const UNTRACKED_DERIVED = new Set(DERIVED.filter((writer) => writer.tracked === false).map((writer) => writer.id));

// Every path git reports dirty, untracked files included, a rename by its new name. `-z`, so a path git would quote reads
// as itself.
const dirtyPaths = (root) => {
    const fields = (git(root, "status", "--porcelain", "-z", "--untracked-files=all") ?? "").split("\0");
    const paths = [];
    for (let at = 0; at < fields.length; at += 1) {
        const field = fields[at] ?? "";
        if (field.length > 3) {
            paths.push(field.slice(3));
            // A rename or a copy names its source in the field after it.
            at += /[RC]/u.test(field.slice(0, 2)) ? 1 : 0;
        }
    }
    return paths;
};

// Each path's content hash, or why it has none (`EISDIR` for a nested repository, `ENOENT` for a file not there). Read
// here rather than by a `git hash-object`: these are only ever compared with each other.
const contentOf = (root, path) => {
    try {
        return createHash("sha1").update(readFileSync(join(root, path))).digest("hex");
    } catch (error) {
        // a path that cannot be read is one the tree does not hold, which is what it records
        return error?.code ?? "unreadable";
    }
};
const contentsOf = (root, paths) => new Map(paths.map((path) => [path, contentOf(root, path)]));

// Each dirty path's content (or its absence), so a fixer's write shows even on a file the change had already modified.
const dirtyContents = (root) => contentsOf(root, dirtyPaths(root));

// What `writers` could move, as it stands: the files they declare, or every dirty path once one of them writes inside
// hand-written files (the translations), which declares none.
const contentsFor = (root, writers) =>
    writers.some((writer) => writer.writes.length === 0) ? dirtyContents(root) : contentsOf(root, writers.flatMap((writer) => writer.writes));

// The same for one writer, or for a formatter (no writer), as text to compare.
const snapshot = (root, writer = undefined) => JSON.stringify([...(writer === undefined ? dirtyContents(root) : contentsFor(root, [writer]))]);

// A command run to its end, however it ends: its exit code, or whatever kept it from having one.
const ended = (command, args, cwd) =>
    new Promise((done) => {
        const child = spawn(command, args, { cwd, stdio: "ignore" });
        child.once("error", done);
        child.once("close", done);
    });

// A failed writer leaves its files for CI to check. Count any file it did move, as with a successful exit.
const runWriter = async (root, writer) => {
    const cwd = join(root, writer.cwd);
    if (writer.fresh !== undefined && (await ended(writer.fresh[0], writer.fresh.slice(1), cwd)) === 0) {
        return false;
    }
    const before = writer.tracked === false ? undefined : snapshot(root, writer);
    await ended(writer.argv[0], writer.argv.slice(1), cwd);
    return before !== undefined && before !== snapshot(root, writer);
};

// The writers `changed` calls for, of those `ids` names (every one without it), in DERIVED's order.
const writersFor = (root, changed, ids = undefined) =>
    DERIVED.filter((writer) => (ids?.has(writer.id) ?? true) && changed.some((path) => writer.wants(root, path)) && existsSync(join(root, writer.cwd)));

// Each declared writer observes only its own outputs and can overlap other declared writers once its input is ready.
// The others take a whole-tree snapshot or build the dist from generated source. Give each the tree to itself.
export const writeDerived = async (root, changed, ids = undefined) => {
    const jobs = new Map();
    for (const writer of writersFor(root, changed, ids)) {
        if (writer.writes.length === 0) {
            await Promise.all(jobs.values());
            jobs.set(writer.id, await runWriter(root, writer));
        } else {
            jobs.set(writer.id, Promise.resolve(jobs.get(writer.after)).then(() => runWriter(root, writer)));
        }
    }
    const moved = await Promise.all(jobs.values());
    return [...jobs.keys()].filter((_id, index) => moved[index]);
};

// The derived writer `--only format` runs: a checkout-only node script, which a job with an install but no bun can run.
const FORMAT_DERIVED = new Set(["translations"]);

// oxlint's own fixes (the safe ones `--fix` applies, under the root config `pnpm lint` reads) on the lintable files of
// `changed` that still exist; answers whether it moved one. False where the tree has no oxlint installed.
const lintFix = (root, changed) => {
    const files = changed.filter((path) => LINTABLE.has(extname(path)) && existsSync(join(root, path)));
    const bin = oxlintIn(root);
    if (files.length === 0 || bin === undefined) {
        return false;
    }
    const before = snapshot(root);
    spawnSync(bin, ["--fix", ...files], { cwd: root, stdio: "ignore" });
    return snapshot(root) !== before;
};

// What `--only` takes.
const ONLY = ["derived", "derived:tracked", "derived:untracked", "format"];

/**
 * Every machine fixer scoped to `changed` (repo-relative paths), in `root`: rustfmt on the crates it touched and every
 * derived file whose sources it reached (DERIVED); with `only` "derived", just the last, and with "derived:tracked" or
 * "derived:untracked" just that half of it; with "format", what CI runs on main (rustfmt, oxlint --fix, FORMAT_DERIVED,
 * tightenBaselines). Answers which ran and which paths they wrote.
 */
export const fixChange = async (root, changed, only = undefined) => {
    // Nothing git tracks can move, so there is nothing to look at before or after.
    if (only === "derived:untracked") {
        await writeDerived(root, changed, UNTRACKED_DERIVED);
        return { ran: [], wrote: [] };
    }
    // What runs after a land looks only at what its writers declare, and at nothing where the change calls for none: the
    // whole tree's `git status` and a hash of every dirty file, twice, was most of what those lands held the lock for.
    const ids = only === "derived:tracked" ? TRACKED_DERIVED : undefined;
    const wanted = only === "derived:tracked" || only === "derived" ? writersFor(root, changed, ids) : undefined;
    if (wanted?.length === 0) {
        return { ran: [], wrote: [] };
    }
    const look = () => (wanted === undefined ? dirtyContents(root) : contentsFor(root, wanted));
    const before = look();
    const ran = [];
    if ((only === "format" || only === undefined) && rustfmtAvailable(root) && formatCrates(root, touchedCrates(root, changed)).length > 0) {
        ran.push("rustfmt");
    }
    if (only === "format") {
        if (lintFix(root, changed)) {
            ran.push("oxlint --fix");
        }
        // After the rest: a fix may be what shrank an entry.
        ran.push(...await writeDerived(root, changed, FORMAT_DERIVED), ...await tightenBaselines(root, changed));
    } else {
        ran.push(...await writeDerived(root, changed, ids));
    }
    const after = look();
    const wrote = [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path)).toSorted();
    return { ran, wrote };
};

const argument = (args, name) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    const args = process.argv.slice(2);
    const worktree = argument(args, "--worktree");
    const listed = argument(args, "--paths");
    const listFile = argument(args, "--paths-file");
    const since = argument(args, "--since");
    const only = argument(args, "--only");
    if (worktree === undefined || [listed, listFile, since].filter((given) => given !== undefined).length !== 1) {
        process.stderr.write("fixers: --worktree <dir> and exactly one of --paths a,b / --paths-file <file> / --since <rev>\n");
        process.exit(2);
    }
    if (only !== undefined && !ONLY.includes(only)) {
        process.stderr.write(`fixers: --only takes ${ONLY.map((value) => `"${value}"`).join(", ")}, not ${only}\n`);
        process.exit(2);
    }
    const root = resolve(worktree);
    if (!existsSync(join(root, "_tools/checks/manifest.mjs"))) {
        process.stderr.write(`fixers: ${root} is not a checkout of this repository\n`);
        process.exit(2);
    }
    const changed =
        since !== undefined
            ? changedSince(root, since)
            : (listFile === undefined ? listed : readFileSync(listFile, "utf8")).split(/[,\n]/).map((path) => path.trim()).filter(Boolean);
    if (changed === undefined) {
        process.stderr.write(`fixers: git could not list what changed since ${since}\n`);
        process.exit(2);
    }
    process.stdout.write(`${JSON.stringify(await fixChange(root, changed, only))}\n`);
}
