import { lstat, mkdir, open, readdir, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { GitRunner } from "@intentic/base/git";
import { pathExists } from "@intentic/base/fs";
import type { Logger } from "pino";
import { gitDirOf, repositoryOf } from "../../../store/git/git-dir.js";
import { undefinedIfMissing } from "@intentic/base/errors";
import { MIRRORED_DIRS } from "@intentic/constants/mirror-roots";
import { isUnfinished } from "../../../workspace/layout/unfinished-checkout.js";
import { cacheTagged } from "../build-outputs/build-outputs.js";

/* WHAT A CHECKOUT HOLDS THAT ITS BRANCH NEVER WILL (2026-11-24). Retiring a checkout commits what `git status` shows and
 * then runs `git worktree remove --force`, which deletes every git-ignored file with it: an `.env.local` an agent wrote,
 * a dev database, a local config. Those exist nowhere else. So before the removal, the ignored files are listed, the
 * ones a fresh checkout regenerates (dependency and build output, caches, by name or by the CACHEDIR.TAG the tool that
 * made a folder put in it) and the ones identical to the main checkout's copy (a `.worktreeinclude` copy left unchanged,
 * worktree-include.ts) are passed over, and what is left is moved into the history volume's trash, where the Storage card
 * lists it and the trash sweep clears it once it has sat its while (system/resources/storage/trash-sweep.ts). The scan is
 * bounded by time and by entries: what it had no time to judge is set aside whole rather than lost, and the manifest
 * beside it says the scan was cut short.
 * So is what that commit left out though no rule ignores it (2026-12-29): the scratch no capture stages (an `.env`, a
 * `.bak`, a new hidden folder, a file over 50 MB; git/changes/scratch.ts) and a clone the agent made in the checkout, which
 * is moved whole, its `.git` with it, when it holds changes or commits nobody else has. Until then a retire deleted both.
 * The idea is Orca's (src/main/git/worktrees/removal/worktree-at-risk-local-files.ts); Orca warns and asks, while a
 * retire here runs unattended, so nothing asks and the files are kept instead. */

// Dependency, build and cache output a fresh checkout regenerates, plus whatever the turn's isolation mirrors in from
// the main tree (isolation.ts MIRRORED_DIRS): those are links or overlay mount points, never the conversation's own.
export const REGENERABLE_DIRS: ReadonlySet<string> = new Set([
    ...MIRRORED_DIRS,
    "bower_components",
    ".pnpm-store",
    ".yarn",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".angular",
    ".expo",
    ".output",
    ".vite",
    ".turbo",
    ".parcel-cache",
    ".cache",
    "target",
    ".gradle",
    ".dart_tool",
    "Pods",
    "vendor",
    "_build",
    ".terraform",
    "DerivedData",
    ".build",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".tox",
    "coverage",
    ".nyc_output",
]);

const DISPOSABLE_FILES: ReadonlySet<string> = new Set([".DS_Store", "Thumbs.db", "desktop.ini", ".eslintcache"]);
const DISPOSABLE_SUFFIXES = [".pyc", ".pyo", ".tsbuildinfo", ".log"];

const disposable = (name: string): boolean => DISPOSABLE_FILES.has(name) || DISPOSABLE_SUFFIXES.some((suffix) => name.endsWith(suffix));

export interface ScanLimits {
    // Wall-clock budget for the whole scan; what is not judged by then is kept whole.
    readonly deadlineMs: number;
    // Directory entries walked and files compared.
    readonly maxEntries: number;
    // Bytes read for comparisons; a file past `maxFileBytes` is kept without being read.
    readonly maxCompareBytes: number;
    readonly maxFileBytes: number;
}

export const DEFAULT_SCAN_LIMITS: ScanLimits = { deadlineMs: 8_000, maxEntries: 5_000, maxCompareBytes: 64 * 1024 * 1024, maxFileBytes: 8 * 1024 * 1024 };

export interface LocalFilesScan {
    // Checkout-relative paths to keep; a directory (ending in `/`) is kept whole because the scan ran out before judging it.
    readonly atRisk: readonly string[];
    // False when a limit cut the scan short, so some entries were kept whole without being judged.
    readonly complete: boolean;
    // Which ones, of `atRisk`.
    readonly unjudged: readonly string[];
}

interface Budget {
    entries: number;
    bytes: number;
    readonly until: number;
    readonly limits: ScanLimits;
    readonly now: () => number;
}

const spent = (budget: Budget): boolean => budget.entries >= budget.limits.maxEntries || budget.now() >= budget.until;

// Whether the main checkout holds the same bytes at the same path. Anything unreadable, larger than the budget allows or
// of another kind reads as different: the file is kept.
const sameAsMain = async (file: string, mainFile: string, size: number, budget: Budget): Promise<boolean> => {
    const theirs = await lstat(mainFile).catch(undefinedIfMissing);
    if (theirs?.isFile() !== true || theirs.size !== size) {
        return false;
    }
    if (size > budget.limits.maxFileBytes || budget.bytes + size * 2 > budget.limits.maxCompareBytes) {
        return false;
    }
    budget.bytes += size * 2;
    const [mine, main] = await Promise.all([readWhole(file), readWhole(mainFile)]);
    return mine !== undefined && main !== undefined && mine.equals(main);
};

const readWhole = async (path: string): Promise<Buffer | undefined> => {
    // a file that cannot be opened reads as different from main's, so it is kept, never lost.
    const handle = await open(path, "r").catch(() => undefined);
    if (handle === undefined) {
        return undefined;
    }
    try {
        return await handle.readFile();
    } finally {
        await handle.close();
    }
};

// Whether another repository found in the checkout is one the conversation is composed of: it stands where the main tree
// holds that same repository, and its own retire answers for it.
const isComposed = async (path: string, mainPath: string): Promise<boolean> => {
    const repository = await repositoryOf(path);
    return repository !== undefined && repository === (await repositoryOf(mainPath));
};

// Whether a clone holds work that goes with it: a commit no remote-tracking branch has (its tags aside, since they came
// from the remote as often as not), or a change it never committed. One git cannot read is taken to. The two flags are
// asked for by name: a clone set to leave untracked files or a submodule's edits out of its status (status.showUntrackedFiles,
// submodule.<name>.ignore) said it held nothing, and was deleted with them (2026-12-30).
export const holdsOwnWork = async (clone: string, git: GitRunner): Promise<boolean> => {
    try {
        const unpushed = await git(clone, ["rev-list", "-n", "1", "--exclude=refs/tags/*", "--all", "--not", "--remotes"]);
        return unpushed.stdout !== "" || (await git(clone, ["--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=normal", "--ignore-submodules=none"])).stdout !== "";
    } catch {
        // kept whole rather than lost, as an unreadable file is.
        return true;
    }
};

// One entry of the checkout, judged: the files under it to keep, or the entry whole when the budget ran out mid-way.
const judge = async (worktree: string, main: string, rel: string, git: GitRunner, budget: Budget, kept: string[]): Promise<"judged" | "cut"> => {
    if (spent(budget)) {
        return "cut";
    }
    budget.entries += 1;
    const path = join(worktree, rel);
    const info = await lstat(path).catch(undefinedIfMissing);
    // A link holds no data of its own (a mirror link into the main tree is the usual one), and a socket or fifo none at all.
    if (info === undefined || info.isSymbolicLink()) {
        return "judged";
    }
    if (info.isFile()) {
        if (!disposable(basename(rel)) && !(await sameAsMain(path, join(main, rel), info.size, budget))) {
            kept.push(rel);
        }
        return "judged";
    }
    if (!info.isDirectory()) {
        return "judged";
    }
    const names = (await readdir(path).catch(undefinedIfMissing)) ?? [];
    if (names.includes(".git")) {
        if (!(await isComposed(path, join(main, rel))) && (await holdsOwnWork(path, git))) {
            kept.push(`${rel}/`);
        }
        return "judged";
    }
    // Output under a name no table knows, by its own tool's word. This repository's own `.blood` and `.image-out` were 24
    // of the 29 GB in the trash, kept two weeks each, on the day the disk filled (2026-12-24).
    if (await cacheTagged(path)) {
        return "judged";
    }
    const below: string[] = [];
    for (const name of names.toSorted()) {
        if (REGENERABLE_DIRS.has(name)) {
            continue;
        }
        if ((await judge(worktree, main, join(rel, name), git, budget, below)) === "cut") {
            return "cut";
        }
    }
    kept.push(...below);
    return "judged";
};

// Whether a folder above `entry` is listed itself: git names an ignored folder and also the folder around it where nothing
// else is in there, and what is under both is judged, and moved, once.
const underAnother = (entry: string, listed: ReadonlySet<string>): boolean => {
    for (let above = dirname(entry); above !== "."; above = dirname(above)) {
        if (listed.has(above)) {
            return true;
        }
    }
    return false;
};

// What git tracks nowhere in the checkout: the ignored entries, and the untracked ones the capture left there. `--directory`
// reports a wholly untracked directory once, so a dependency tree is never listed file by file. A checkout a restart cut
// off may have no index yet, and then every file of its branch reads as untracked: only its ignored ones are asked for.
const untrackedEntries = async (worktree: string, git: GitRunner): Promise<ReadonlySet<string>> => {
    const others = ["ls-files", "-z", "--others", "--exclude-standard", "--directory"];
    const listings = [[...others, "--ignored"], ...((await isUnfinished(worktree)) ? [] : [[...others, "--no-empty-directory"]])];
    const listed = await Promise.all(listings.map((args) => git(worktree, args)));
    return new Set(
        listed
            .flatMap(({ stdout }) => stdout.split("\0"))
            .filter((entry) => entry !== "")
            .map((entry) => entry.replace(/\/$/u, "")),
    );
};

/** The checkout's untracked files that would be lost with it: neither regenerable nor identical to the main checkout's. */
export const scanAtRiskLocalFiles = async (
    worktree: string,
    main: string,
    git: GitRunner,
    limits: ScanLimits = DEFAULT_SCAN_LIMITS,
    now: () => number = Date.now,
): Promise<LocalFilesScan> => {
    const listed = await untrackedEntries(worktree, git);
    const entries = [...listed]
        .filter((entry) => !entry.split("/").some((segment) => REGENERABLE_DIRS.has(segment)) && !underAnother(entry, listed))
        .toSorted();
    const budget: Budget = { entries: 0, bytes: 0, until: now() + limits.deadlineMs, limits, now };
    const atRisk: string[] = [];
    const unjudged: string[] = [];
    let complete = true;
    for (const entry of entries) {
        const kept: string[] = [];
        if ((await judge(worktree, main, entry, git, budget, kept)) === "cut") {
            complete = false;
            // Not judged in time: kept whole. A file is cheap to keep; a directory goes as one rename.
            const info = await lstat(join(worktree, entry)).catch(undefinedIfMissing);
            if (info !== undefined && !info.isSymbolicLink() && !(await isComposed(join(worktree, entry), join(main, entry)))) {
                const whole = info.isDirectory() ? `${entry}/` : entry;
                unjudged.push(whole);
                atRisk.push(whole);
            }
            continue;
        }
        atRisk.push(...kept);
    }
    return { atRisk, complete, unjudged };
};

// What the trash entry says about itself, beside the files: where they came from, and whether the scan finished.
export const KEPT_MANIFEST = "kept-local-files.json";

/** Moves each at-risk path from the checkout into `dest`, keeping its checkout-relative place. Throws if one cannot move. */
const setAsideLocalFiles = async (
    worktree: string,
    scan: LocalFilesScan,
    dest: string,
    about: { readonly conversation: string; readonly repo: string; readonly at: number },
): Promise<void> => {
    await mkdir(dest, { recursive: true });
    for (const entry of scan.atRisk) {
        const rel = entry.replace(/\/$/u, "");
        const target = join(dest, "files", rel);
        await mkdir(dirname(target), { recursive: true });
        // The worktree and the trash both sit on the history volume, so this is a rename, never a copy.
        await rename(join(worktree, rel), target);
    }
    await writeFile(
        join(dest, KEPT_MANIFEST),
        `${JSON.stringify({ ...about, complete: scan.complete, paths: scan.atRisk }, null, 2)}\n`,
    );
};

// How many paths the log names; the manifest beside the files names them all.
const LOGGED_PATHS = 20;

export interface KeptPlace {
    readonly worktree: string;
    readonly main: string;
    readonly historyRoot: string;
    readonly id: string;
    readonly repo: string;
    readonly logger: Pick<Logger, "warn">;
}

/** Sets aside what only this checkout holds before it is removed (worktrees.ts releaseOne); throws if a move fails. */
export const keepLocalFiles = async (place: KeptPlace, git: GitRunner, limits?: ScanLimits): Promise<string | undefined> => {
    const { worktree, main, historyRoot, id, repo, logger } = place;
    // Never created or already retired, or its repository is gone (no git command can list anything): nothing to scan.
    if (!(await pathExists(join(worktree, ".git"))) || (await gitDirOf(worktree)) === undefined) {
        return undefined;
    }
    const scan = await scanAtRiskLocalFiles(worktree, main, git, limits);
    if (scan.atRisk.length === 0) {
        return undefined;
    }
    const at = Date.now();
    // Named like the trash's other checkout entries (`<repo>-<id>-…-<ms>`), the stamp last so the sweep reads its age.
    const dest = join(historyRoot, "trash", `${encodeURIComponent(repo)}-${id}-local-files-${at}`);
    await setAsideLocalFiles(worktree, scan, dest, { conversation: id, repo, at });
    logger.warn(
        { id, repo, kept: scan.atRisk.length, paths: scan.atRisk.slice(0, LOGGED_PATHS), complete: scan.complete, unjudged: scan.unjudged.slice(0, LOGGED_PATHS), dest },
        "agents: untracked files only this checkout held were moved to the trash before it was removed; what the scan had no time to judge went whole",
    );
    return dest;
};
