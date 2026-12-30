import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { sleep } from "@intentic/base/async";
import { errnoCode, exitCodeOf, undefinedIfMissing } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import { type GitRunner, idleGit } from "@intentic/base/git";
import type { Logger } from "pino";
import { commonDirOf, gitDirOf } from "../../../store/git/git-dir.js";
import { readPressure } from "../../../system/resources/cgroup.js";
import type { PerfTracker } from "../../../system/resources/perf.js";
import { readHistorySpace, reserveCheckoutSpace } from "../../../system/resources/storage/checkout-admission.js";
import { checkoutCost } from "../../../system/resources/storage/checkout-cost.js";
import { CheckoutSpaceRefused, type HistorySpace } from "../../../system/resources/storage/checkout-space.js";
import { pressureLevel } from "../../../system/resources/storage/disk-pressure.js";
import { removeQuietly } from "../build-outputs/build-outputs.js";
import { resetTo, writeAlone } from "./shared-checkout.js";

/* A REPOSITORY'S FILES WRITTEN BEFORE A CONVERSATION WAITS FOR THEM (2026-12-30). Writing its checkouts was 63% of what a
   new conversation waited before its turn ran: 3.0 s in the middle of 56 of them, 14.9 s at the ninetieth percentile. So
   once one started in a repository, a spare of that repository is written behind everybody's back, and the next one is
   handed its files by a rename; git then writes only what main gained since.

   A SPARE IS FILES AND THE INDEX THAT DESCRIBES THEM, NOT A CHECKOUT. Git knows nothing of it, no record, branch or HEAD,
   so nothing that lists a repository's worktrees or the conversations' folders meets one, and none is made or removed under
   the repository's lock. The conversation's checkout is recorded as it is without a spare, unfinished until its files are
   there (shared-checkout.ts placeWorktree). The spare's index goes into it first, then its files, and the `reset --hard`
   that writes them into an empty checkout runs over them instead. It compares every file with the index by size, times and
   inode, writes each that is not as it was written or not as the commit has it, and removes those the commit has not. So
   which commit, or even which repository, a spare was made from decides how much there is to write and nothing else, and a
   start cut off halfway is finished by that same command (workspace/layout/unfinished-checkout.ts).

   What it cannot see is asked before anything moves (`doubtOf`): a file the index does not name, and rules for how a file
   is written (attributes, line endings, filters) that changed since. On any doubt the files are written as before.

   A SPARE IS ITS PROCESS'S OWN. The next daemon removes what the last one left instead of judging it, since files written
   just before a machine went down may be names without contents, and has only the folders to say which repositories kept
   one. One is made at a time, at the lowest priority, never while a checkout is written or the machine or the disk is
   short, and a short disk gets it back before anything else there (bootstrap/boot-chores.ts). */

// Below cache/, which the host's backups leave out.
export const sparesRoot = (historyRoot: string): string => join(historyRoot, "cache", "spare-checkouts");

// What this file names a spare; nothing else in its folder is ever removed.
const SPARE = /^[0-9a-f]{8}$/u;

// How long after a start the next spare is made: past the rest of that start, and of those a fan-out makes beside it. Over
// the 1,051 starts of the week before this, one spare standing again 15 s after each would have served 93%, two 98%.
const REFILL_AFTER_MS = 10_000;
// Past the boot's own work.
const BOOT_AFTER_MS = 30_000;
// The share of the last ten seconds in which something here waited for a processor, for memory or for the disk, from which
// on a spare waits too. Under 15% in 95 of 100 minutes on the sandbox that was measured.
const BUSY_PERCENT = 20;
const BUSY_RETRY_MS = 30_000;
// A repository no conversation starts in for this long keeps none.
const UNUSED_MS = 24 * 60 * 60 * 1000;
// A repository written faster than this is not worth holding twice: asking about a spare takes half as long.
const WORTH_MS = 100;
// The most of the free space one repository's may take.
const SHARE_OF_FREE = 0.05;

export interface SpareCheckouts {
    /**
     * Fills the checkout just recorded at `target`, still empty, with the files of `head` out of the repository's spare, and
     * answers whether it did. Where it did not, the checkout is as empty as it was. Asks for the next spare either way.
     */
    readonly fill: (repo: string, target: string, head: string) => Promise<boolean>;
    /** Once, at boot, and nothing is kept before it: removes what an earlier process left, and makes a spare again of each repository it had one of. */
    readonly start: () => Promise<void>;
    /** Removes every spare; answers how many there were. */
    readonly giveBack: () => Promise<number>;
    /** What the spares take on the disk: room the starts they are for need not find again. */
    readonly bytes: () => number;
}

export interface SpareCheckoutsDeps {
    readonly historyRoot: string;
    readonly mainDir: (repo: string) => string;
    // The commit a new conversation would start from now; undefined for a repository with none.
    readonly head: (repo: string) => Promise<string | undefined>;
    // Whether the files of any checkout are being written.
    readonly writing: () => boolean;
    // What a start's own commands run through, which a conversation waits for.
    readonly git: GitRunner;
    readonly logger: Pick<Logger, "debug" | "info" | "warn">;
    readonly perf: Pick<PerfTracker, "track">;
    readonly space?: (() => Promise<HistorySpace>) | undefined;
    // Swapped in tests.
    readonly busy?: (() => Promise<boolean>) | undefined;
    readonly waits?: Partial<typeof WAITS> | undefined;
}

const WAITS = { refillMs: REFILL_AFTER_MS, bootMs: BOOT_AFTER_MS, busyMs: BUSY_RETRY_MS, unusedMs: UNUSED_MS, worthMs: WORTH_MS };

interface Spare {
    readonly dir: string;
    readonly bytes: number;
    // What decided how its files were written (writingRules).
    readonly rules: string;
    readonly expiry: NodeJS.Timeout;
}

const filesOf = (spare: string): string => join(spare, "files");
const indexOf = (spare: string): string => join(spare, "index");

const machineBusy = async (): Promise<boolean> => {
    const { cpu, memory, io } = await readPressure();
    return [cpu, memory, io].some((kind) => (kind?.some ?? 0) >= BUSY_PERCENT);
};

// Git over a spare's files and index, with the repository's objects and settings. HEAD and every ref are the main
// checkout's own there, so nothing that moves one is ever run through it. The index is one file whatever the settings say:
// half of a split one would stay behind in the main checkout's git dir.
const gitOver = async (main: string, spare: string, git: GitRunner): Promise<GitRunner> => {
    const gitDir = await gitDirOf(main);
    if (gitDir === undefined) {
        throw new Error(`${main} has no git dir`);
    }
    const files = filesOf(spare);
    const over = { GIT_DIR: gitDir, GIT_WORK_TREE: files, GIT_INDEX_FILE: indexOf(spare) };
    return (dir, args, env) => (dir === files ? git(dir, ["-c", "core.splitIndex=false", ...args], { ...over, ...env }) : git(dir, args, env));
};

const WRITING_SETTINGS = String.raw`^(core\.(autocrlf|eol|symlinks|attributesfile|checkroundtripencoding|precomposeunicode|protecthfs|protectntfs)|filter\.)`;

// What decides, beside the commit itself, how git writes a file: the settings, and the attributes kept outside the tree.
const writingRules = async (main: string, git: GitRunner): Promise<string> => {
    const ask = async (args: readonly string[]): Promise<string> => {
        try {
            return (await git(main, args)).stdout;
        } catch (error) {
            // Its word for none set.
            if (exitCodeOf(error) === 1) {
                return "";
            }
            throw error;
        }
    };
    const gitDir = await gitDirOf(main);
    const [settings, everybodys] = await Promise.all([ask(["config", "--get-regexp", WRITING_SETTINGS]), ask(["var", "GIT_ATTR_GLOBAL"])]);
    const files = [...(gitDir === undefined ? [] : [join(await commonDirOf(gitDir), "info", "attributes")]), ...everybodys.split("\n").filter(Boolean)];
    return JSON.stringify([settings, ...(await Promise.all(files.map((file) => readFile(file, "utf8").catch(undefinedIfMissing))))]);
};

// Why `reset --hard` to `head` would not make of the spare exactly what it makes of an empty folder; undefined when it would.
const doubtOf = async (spare: Spare, main: string, head: string, git: GitRunner): Promise<string | undefined> => {
    const files = filesOf(spare.dir);
    const over = await gitOver(main, spare.dir, git);
    const [strange, attributes, rules] = await Promise.all([
        over(files, ["ls-files", "-z", "--others", "--directory"]),
        over(files, ["diff-index", "-z", "--cached", "--name-only", head, ":(glob)**/.gitattributes"]),
        writingRules(main, git),
    ]);
    if (strange.stdout !== "" || (await pathExists(join(files, ".git")))) {
        return "it holds a file git did not write";
    }
    return attributes.stdout !== "" || rules !== spare.rules ? "how its files are written has changed since" : undefined;
};

// Everything out of a checkout that a spare was moved into, so it is as empty as it was recorded.
const emptied = async (target: string, index: string): Promise<void> => {
    for (const name of await readdir(target)) {
        if (name !== ".git") {
            await rm(join(target, name), { recursive: true, force: true });
        }
    }
    await rm(index, { force: true });
};

export const createSpareCheckouts = (deps: SpareCheckoutsDeps): SpareCheckouts => {
    const { historyRoot, mainDir, git, logger, perf } = deps;
    const root = sparesRoot(historyRoot);
    const readSpace = deps.space ?? (() => readHistorySpace(historyRoot));
    const busy = deps.busy ?? machineBusy;
    const waits = { ...WAITS, ...deps.waits };
    const ready = new Map<string, Spare>();
    // Repositories to make a spare of, and those that keep none: not worth one, or with their git dir on another volume, where
    // nothing can be moved to.
    const due = new Set<string>();
    const unfit = new Set<string>();
    // Spares that would not go: a git that outlived its killed daemon writes on for a moment.
    const lingering = new Set<string>();
    let started = false;
    let working = false;
    let timer: NodeJS.Timeout | undefined;

    const folderOf = (repo: string): string => join(root, encodeURIComponent(repo));

    // A repository's folder says to the next daemon that it kept a spare; one with something in it stays.
    const forget = async (repo: string): Promise<void> => {
        await rmdir(folderOf(repo)).catch(() => undefined);
    };

    const discard = async (dir: string): Promise<void> => {
        // No spare has one: this is somebody's checkout, however it got here.
        if (await pathExists(join(filesOf(dir), ".git"))) {
            logger.warn({ dir }, "spares: a repository of its own stands where a spare checkout was, left in place");
            return;
        }
        try {
            await removeQuietly(dir);
            lingering.delete(dir);
        } catch (error) {
            lingering.add(dir);
            logger.warn({ err: error, dir }, "spares: could not remove a spare checkout, tried again before the next is made");
        }
    };

    // The repository's spare, from now on nobody else's to take or to remove.
    const claim = (repo: string): Spare | undefined => {
        const spare = ready.get(repo);
        clearTimeout(spare?.expiry);
        ready.delete(repo);
        return spare;
    };

    // By the rules a checkout is let onto the disk by, and only while nothing is being removed from it for want of room.
    const roomFor = async (bytes: number): Promise<boolean> => {
        const space = await readSpace();
        if (pressureLevel(space) !== "ok" || bytes > space.freeBytes * SHARE_OF_FREE) {
            return false;
        }
        try {
            // Not promised to it: a start that comes meanwhile goes first.
            (await reserveCheckoutSpace(historyRoot, bytes, { read: async () => space }))();
            return true;
        } catch (error) {
            if (error instanceof CheckoutSpaceRefused) {
                return false;
            }
            throw error;
        }
    };

    const expire = async (repo: string): Promise<void> => {
        const spare = claim(repo);
        if (spare !== undefined) {
            await discard(spare.dir);
            await forget(repo);
        }
    };

    // Writes the spare into `dir`; undefined for one not to be kept.
    const write = async (repo: string, commit: string, bytes: number, dir: string): Promise<Spare | undefined> => {
        const main = mainDir(repo);
        const files = filesOf(dir);
        await mkdir(files, { recursive: true });
        const rules = await writingRules(main, idleGit);
        const over = await gitOver(main, dir, idleGit);
        const from = performance.now();
        await perf.track("git.checkout.spare", { repo }, () => writeAlone(main, files, commit, over));
        if (performance.now() - from < waits.worthMs) {
            unfit.add(repo);
            return undefined;
        }
        // Git reads again every file written in the second its index was. From the next one on this settles them as they are,
        // which the start that takes them, and its first status, would otherwise do.
        await sleep(1_010 - (Date.now() % 1_000));
        await over(files, ["update-index", "-q", "--refresh"]);
        if (pressureLevel(await readSpace()) !== "ok") {
            return undefined;
        }
        const expiry = setTimeout(() => void expire(repo), waits.unusedMs);
        expiry.unref();
        return { dir, bytes, rules, expiry };
    };

    const make = async (repo: string): Promise<void> => {
        const commit = await deps.head(repo);
        const bytes = commit === undefined ? undefined : await checkoutCost(mainDir(repo), commit, idleGit);
        if (commit === undefined || bytes === undefined || !(await roomFor(bytes))) {
            return;
        }
        const dir = join(folderOf(repo), randomBytes(4).toString("hex"));
        let spare: Spare | undefined;
        try {
            spare = await write(repo, commit, bytes, dir);
        } finally {
            await (spare === undefined ? discard(dir) : undefined);
        }
        if (spare !== undefined) {
            ready.set(repo, spare);
            logger.debug({ repo, bytes }, "spares: a spare checkout is ready");
        }
    };

    // Each repository that is due, one after another.
    const work = async (): Promise<void> => {
        timer = undefined;
        working = true;
        let next = waits.refillMs;
        for (const dir of lingering) {
            await discard(dir);
        }
        const batch = [...due];
        for (const repo of batch) {
            if (deps.writing() || (await busy())) {
                next = waits.busyMs;
                break;
            }
            due.delete(repo);
            await (ready.has(repo) ? undefined : make(repo).catch((error: Error) => logger.warn({ err: error, repo }, "spares: could not make a spare checkout")));
            await (ready.has(repo) ? undefined : forget(repo));
        }
        working = false;
        arm(next);
    };

    const arm = (ms: number): void => {
        if (started && !working && timer === undefined && due.size > 0) {
            timer = setTimeout(() => void work(), ms);
            timer.unref();
        }
    };

    const want = (repo: string, ms: number): void => {
        if (!unfit.has(repo)) {
            due.add(repo);
            arm(ms);
        }
    };

    // `target` filled from the spare, its index before any file: cut off anywhere, what is missing reads as not yet written.
    const take = async (repo: string, spare: Spare, target: string, head: string): Promise<boolean> => {
        const admin = await gitDirOf(target);
        const doubt =
            admin === undefined || (await pathExists(join(admin, "index")))
                ? "what it would fill is not a checkout just recorded"
                : await doubtOf(spare, mainDir(repo), head, git).catch((error: Error) => `it could not be asked about: ${String(error)}`);
        if (admin === undefined || doubt !== undefined) {
            logger.info({ repo, doubt }, "spares: a spare checkout was not used");
            return false;
        }
        try {
            await rename(indexOf(spare.dir), join(admin, "index"));
            for (const name of await readdir(filesOf(spare.dir))) {
                await rename(join(filesOf(spare.dir), name), join(target, name));
            }
            await resetTo(target, head, git);
            return true;
        } catch (error) {
            logger.warn({ err: error, repo }, "spares: a spare checkout could not be used");
            if (errnoCode(error) === "EXDEV") {
                unfit.add(repo);
            }
            // One that cannot be emptied again is no place to write the files either: the start fails, as on any other.
            await emptied(target, join(admin, "index"));
            return false;
        }
    };

    return {
        fill: async (repo, target, head) => {
            const spare = claim(repo);
            try {
                return spare !== undefined && (await perf.track("git.checkout.spare.take", { repo }, () => take(repo, spare, target, head)));
            } finally {
                want(repo, waits.refillMs);
                void (spare === undefined ? undefined : discard(spare.dir));
            }
        },
        start: async () => {
            for (const entry of (await readdir(root, { withFileTypes: true }).catch(undefinedIfMissing)) ?? []) {
                if (!entry.isDirectory()) {
                    continue;
                }
                for (const left of await readdir(join(root, entry.name), { withFileTypes: true })) {
                    await (left.isDirectory() && SPARE.test(left.name) ? discard(join(root, entry.name, left.name)) : undefined);
                }
                want(decodeURIComponent(entry.name), waits.bootMs);
            }
            started = true;
            arm(waits.bootMs);
        },
        giveBack: async () => {
            const held = [...ready.keys()].map(claim).filter((spare) => spare !== undefined);
            await Promise.all(held.map(({ dir }) => discard(dir)));
            return held.length;
        },
        bytes: () => [...ready.values()].reduce((total, { bytes }) => total + bytes, 0),
    };
};
