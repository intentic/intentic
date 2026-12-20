// What a machine can decide about a change, written into the tree so no model has to type it. By hand they run in any
// checkout of this repository:
//
//   node _tools/scripts/verify/fixers.mjs --worktree <dir> --paths a,b,c     (or --paths-file <file>, or --since <rev>)
//
// `--only format` runs the formatters alone: rustfmt on the crates the change touched, oxlint's own `--fix` on the
// lintable files it changed, and the two derived writers that need nothing but node (the layer tables, the translations).
// That is what ci.yml's `autofix` job runs on main after a push, and commits as `style: apply formatters (CI)`.
//
// `--only derived` runs just the DERIVED writers. That is all the sandbox runs after a land, in the background and
// never as part of the land itself (the sandbox's conversations/land/rederive.ts): a land is a git operation, and the
// derived files it leaves out are written again from what landed. rustfmt and the ratchet's `--tighten` take the whole
// tree tens of seconds, so they stay commands a person or CI runs. The sandbox runs them in two halves:
// `--only derived:tracked`, the writers of files git tracks, under the repo lock, since a commit of the landed work has
// to carry what they write; then `--only derived:untracked`, the writers of what git ignores (the dist), with the lock
// already released, so a person's Stage or Commit never waits on a build it does not carry. Writers with disjoint
// declared outputs run together. State shapes waits for daemon indexes. Writers measured against every dirty path run alone.
//
// Every fixer is scoped to the change and idempotent: a second run writes nothing. It prints one JSON line on stdout,
// `{"ran":[…],"wrote":[…]}`, the fixers that ran and the repo-relative paths whose content moved, and exits 0; a bad
// argument exits 2. It touches nothing outside the tree it is pointed at.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { CHECKS } from "../../checks/manifest.mjs";
import { LINTABLE, oxlintIn } from "../../oxlint/added.mjs";
import { changedSince, git } from "../lib/git.mjs";
import { touchesTables } from "../tools/layer-tables.mjs";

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
export const formatCrates = (root, list) =>
    list.filter((crate) => {
        const before = git(root, "status", "--porcelain", "--", crate);
        spawnSync("cargo", ["fmt", "--manifest-path", join(crate, "Cargo.toml"), "--all"], { cwd: root, stdio: "ignore" });
        return git(root, "status", "--porcelain", "--", crate) !== before;
    });

const BASELINES = "_tools/checks/baselines";

// Lowers each ratcheted check's baseline where `changed` beat it (`--tighten`, lib/ratchet.mjs), so the lower count is
// written for the change that earned it and no other run moves it. Answers the ids whose baseline moved, and nothing
// when the change set is unknown: an unscoped tighten would credit this change with every other change's shrinkage.
export const tightenBaselines = (root, changed) => {
    if (changed === undefined || changed.length === 0) {
        return [];
    }
    // By content rather than `git status`: a baseline already modified in the tree reads the same there after it moves.
    const snapshot = () => {
        const dir = join(root, BASELINES);
        return existsSync(dir) ? readdirSync(dir).map((name) => `${name}\n${readFileSync(join(dir, name), "utf8")}`).join("\n") : "";
    };
    return CHECKS.filter((check) => check.ratchet === true)
        .filter((check) => {
            const before = snapshot();
            spawnSync(process.execPath, [join(root, "_tools/checks", check.file), "--tighten", changed.join(",")], { cwd: root, stdio: "ignore" });
            return snapshot() !== before;
        })
        .map((check) => `${check.id} (baseline lowered)`);
};

// Each derived file's writer: the changed paths that call for it, and the command that writes it, run from `cwd`. What
// `writes` names is `merge=derived` in .gitattributes, so no land carries it and a rebase keeps the side it lands on;
// after a land the sandbox runs these (and only these) in the tree it wrote into instead. The layer tables and the translations are the exception: a
// generated region inside a hand-written README, and what a machine may decide about a hand-written catalog (dropping
// what English no longer has), both merged like the rest of the file. A dependency names an earlier writer whose output this writer reads.
//
// From source, never from a build: `bun` with the `@intentic/src` condition reads every workspace package's own src/,
// so a writer answers for the tree as it stands in any checkout with an install. The lock and the shapes used to read
// whatever dist an earlier build had left: in a worktree there was none, and the shapes freeze crashed on a dist that
// lacked a module new in the contract, so the stored shapes fell behind main's schemas unseen.
const CONTRACT_SOURCES = "_shared/sandbox-contract/src/";
const DAEMON_SOURCES = "_sandbox/sandbox/src/";
const under = (...prefixes) => (_root, path) => prefixes.some((prefix) => path.startsWith(prefix));
const FROM_SOURCE = ["bun", "--conditions=@intentic/src"];
const EXT_SHIMS = ["vue.js", "extension-api.js", "extension-manifest.js", "extension-ui.js", "vue-query.js"];
export const DERIVED = [
    {
        id: "contract lock",
        // The SDK snapshot records some of the same wire schemas. Refresh the lock when that snapshot is corrected too.
        wants: under(
            CONTRACT_SOURCES,
            "_shared/extension-manifest/src/",
            "_shared/extension-api/src/surface.json",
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
        // The shapes and, beside them, the defaults each document's keys read as (store/shapes/default-releases.ts).
        writes: ["_sandbox/sandbox/src/store/generated/state-shapes.json", "_sandbox/sandbox/src/store/generated/state-defaults.json"],
    },
    // The import map's shims re-export what the host hands an extension bundle, read off the kit's names.mjs and the
    // API's and manifest's own exports. Written by hand until 2026-10-20, and the kit gained `Await`, `Section`,
    // `SectionHeader`, `RowNote` and `InlineRename` without them: every bundle importing one would have failed to link.
    {
        id: "extension shims",
        wants: under("_shared/extension-ui/names.mjs", "_shared/extension-api/src/", "_shared/extension-manifest/src/"),
        cwd: "_editor/web",
        argv: [...FROM_SOURCE, "scripts/generate-ext-shims.mjs"],
        writes: EXT_SHIMS.map((file) => `_editor/web/public/ext-shims/${file}`),
    },
    { id: "layer tables", wants: touchesTables, cwd: ".", argv: [process.execPath, "_tools/checks/layer-tables.mjs", "--fix"], writes: [] },
    // Main's dist, which every worktree overlays, rebuilt where a landed source left it stale. Until 2026-10-27 nothing
    // after a land did, and half a week's conversations found it stale and rebuilt their own (dist-rebuild.mjs says how
    // many). Writes nothing git tracks (`tracked: false`), so it never shows among what a land's fixers wrote, and the
    // sandbox runs it after the repo lock is released: a rebuild of a shared package takes tens of seconds, and every
    // Stage and Commit pressed after a land used to queue behind it. The same run brings pnpm's installed copies of the
    // packages to the landed source (injected-copies.mjs), so it wants whatever a copy carries that a dependent reads: any
    // file under `src/`, the manifest, and a file at a package's root (an extension's manifest, the kit's `names.mjs`).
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

// Past node's 1 MiB default, a tree with thousands of dirty paths would read as a failed hash.
const HASH_BUFFER = 64 * 1024 * 1024;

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

// Each path's content hash, `absent` for one not there and `dir` for a directory (a nested repository): one batched
// `hash-object` for the lot rather than one process per path, which this ran several times a land under the repo lock.
const contentsOf = (root, paths) => {
    const kind = (path) => {
        try {
            return statSync(join(root, path)).isDirectory() ? "dir" : "file";
        } catch {
            // allow(silent-catch): a path that cannot be read is one the tree does not hold, which is what it records
            return "absent";
        }
    };
    const kinds = new Map(paths.map((path) => [path, kind(path)]));
    const files = paths.filter((path) => kinds.get(path) === "file" && !path.includes("\n"));
    const batch = files.length === 0 ? undefined : spawnSync("git", ["hash-object", "--stdin-paths"], { cwd: root, input: files.join("\n"), encoding: "utf8", maxBuffer: HASH_BUFFER });
    const hashes = batch?.status === 0 ? batch.stdout.split("\n") : [];
    const hashed = new Map(hashes.length >= files.length ? files.map((path, index) => [path, hashes[index]]) : []);
    // A batch git refused (a file gone between the stat and the hash) is asked again a path at a time.
    return new Map(paths.map((path) => [path, kinds.get(path) === "file" ? (hashed.get(path) ?? git(root, "hash-object", path)?.trim()) : kinds.get(path)]));
};

// Each dirty path's content (or its absence), so a fixer's write shows even on a file the change had already modified.
const dirtyContents = (root) => contentsOf(root, dirtyPaths(root));

// What a writer could have moved, as it stands: the files it declares, or every dirty path for one writing inside
// hand-written files (the layer tables, the translations), which declares none, and for a formatter (no writer).
const snapshot = (root, writer = undefined) => JSON.stringify([...contentsOf(root, (writer?.writes.length ?? 0) > 0 ? writer.writes : dirtyPaths(root))]);

// A failed writer leaves its files for CI to check. Count any file it did move, as with a successful exit.
const runWriter = async (root, writer) => {
    const before = writer.tracked === false ? undefined : snapshot(root, writer);
    await new Promise((done) => {
        const child = spawn(writer.argv[0], writer.argv.slice(1), { cwd: join(root, writer.cwd), stdio: "ignore" });
        child.once("error", done);
        child.once("close", done);
    });
    return before !== undefined && before !== snapshot(root, writer);
};

// Each declared writer observes only its own outputs and can overlap other declared writers once its input is ready.
// The others take a whole-tree snapshot or build the dist from generated source. Give each the tree to itself.
export const writeDerived = async (root, changed, ids = undefined) => {
    const jobs = new Map();
    for (const writer of DERIVED) {
        if ((ids && !ids.has(writer.id)) || !changed.some((path) => writer.wants(root, path)) || !existsSync(join(root, writer.cwd))) {
            continue;
        }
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

// The derived writers `--only format` runs: checkout-only node scripts, which a job with an install but no bun can run.
const FORMAT_DERIVED = new Set(["layer tables", "translations"]);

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
 * Every machine fixer scoped to `changed` (repo-relative paths), in `root`: rustfmt on the crates it touched, the
 * ratcheted baselines it beat, and every derived file whose sources it reached (DERIVED); with `only` "derived", just
 * the last, and with "derived:tracked" or "derived:untracked" just that half of it; with "format", the formatters
 * (rustfmt, oxlint --fix, FORMAT_DERIVED). Answers which ran and which paths they wrote.
 */
export const fixChange = async (root, changed, only = undefined) => {
    // Nothing git tracks can move, so there is nothing to look at before or after.
    if (only === "derived:untracked") {
        await writeDerived(root, changed, UNTRACKED_DERIVED);
        return { ran: [], wrote: [] };
    }
    const before = dirtyContents(root);
    const ran = [];
    if (only === "format") {
        if (rustfmtAvailable(root) && formatCrates(root, touchedCrates(root, changed)).length > 0) {
            ran.push("rustfmt");
        }
        if (lintFix(root, changed)) {
            ran.push("oxlint --fix");
        }
        ran.push(...await writeDerived(root, changed, FORMAT_DERIVED));
    } else if (only === undefined) {
        if (rustfmtAvailable(root) && formatCrates(root, touchedCrates(root, changed)).length > 0) {
            ran.push("rustfmt");
        }
        ran.push(...tightenBaselines(root, changed));
    }
    if (only !== "format") {
        ran.push(...await writeDerived(root, changed, only === "derived:tracked" ? TRACKED_DERIVED : undefined));
    }
    const after = dirtyContents(root);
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
