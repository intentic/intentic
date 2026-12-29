#!/usr/bin/env node
// ASKING THE CHECKS WHAT THEY SAID BEFORE. A run that holds an actor to its OWN findings (verify-turn, against the commit
// the change is built on) needs two things: a check's verdicts as data rather than output, and a throwaway worktree at
// that earlier commit to run them in again. This is that pair.
// turn-findings.mjs reads the two answers against each other; nothing here interprets them.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    closeSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    openSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { constants as osConstants, homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { CHECKS } from "../../checks/manifest.mjs";
import { git } from "../lib/git.mjs";
import { blindAtBase, findingCounts, problemLines } from "./turn-findings.mjs";

// Checks as verdicts, not output: `--json` lets two runs be compared, `--tidy=warn` keeps a tidy rule from ever holding
// the run itself — which of its findings refuses is the caller's question, asked after the comparison. Each checkout is
// measured by its own runner (`${at}/_tools/checks/run.mjs`), since a check finds the repository by walking up from
// itself; this also means a change to a whole-tree check is compared against the check as it was, so what it tightened is
// its own to answer for. `undefined` when the runner couldn't run or answer in JSON; the caller treats that as "cannot say".
// `env` is the checks' environment, for a caller that points their git at an index of its own (verify-turn.mjs).
// `base` has the rules over one file say what the tree added to that commit (`added` on their verdicts), and `paths`
// asks them about those files alone (run.mjs `--base`, `--paths`). `until` (epoch ms) is when the answer is needed: what
// has not finished then comes back unmeasured (`--within`), and a runner from before that option is stopped a moment later.
const STOP_GRACE_MS = 5_000;
const verdictArgs = (only, { base, paths, until } = {}) => {
    const withinMs = until === undefined ? undefined : Math.max(0, until - Date.now());
    const within = withinMs === undefined ? undefined : String(Math.floor(withinMs / 1000));
    const asked = Object.entries({ "--only": only?.join(","), "--base": base, "--paths": paths?.join(","), "--within": within }).flatMap(([flag, value]) =>
        value === undefined ? [] : [flag, value],
    );
    return { withinMs, asked };
};

export const checkVerdicts = (at, only, { env = process.env, base, paths, until } = {}) => {
    const runner = join(at, "_tools/checks/run.mjs");
    if (!existsSync(runner)) {
        return undefined;
    }
    const { withinMs, asked } = verdictArgs(only, { base, paths, until });
    const result = spawnSync(process.execPath, [runner, "--tidy=warn", "--json", ...asked], {
        cwd: at,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        env,
        ...(withinMs === undefined ? {} : { timeout: withinMs + STOP_GRACE_MS }),
    });
    try {
        return JSON.parse(result.stdout);
    } catch {
        return undefined;
    }
};

// Async sibling of checkVerdicts so verify-turn can run per-file rules (editLane) alongside whole-tree checks
// (checkPool) concurrently instead of paying their latencies back to back.
export const checkVerdictsAsync = (at, only, { env = process.env, base, paths, until } = {}) =>
    new Promise((resolve) => {
        const runner = join(at, "_tools/checks/run.mjs");
        if (!existsSync(runner)) {
            resolve(undefined);
            return;
        }
        const { withinMs, asked } = verdictArgs(only, { base, paths, until });
        const child = spawn(process.execPath, [runner, "--tidy=warn", "--json", ...asked], {
            cwd: at,
            stdio: ["ignore", "pipe", "pipe"],
            env,
        });
        let stdout = "";
        child.stdout.on("data", (chunk) => {
            stdout += String(chunk);
        });
        const timer =
            withinMs === undefined
                ? undefined
                : setTimeout(() => {
                      child.kill("SIGKILL");
                  }, withinMs + STOP_GRACE_MS);
        const done = () => {
            clearTimeout(timer);
            try {
                resolve(JSON.parse(stdout));
            } catch {
                resolve(undefined);
            }
        };
        child.on("error", () => {
            clearTimeout(timer);
            resolve(undefined);
        });
        child.on("close", done);
    });

// Every `node_modules` a checkout holds, repo-relative. A pnpm workspace puts one at the root and one in each member,
// and a check resolves its parser from the package that declares the dependency, so the member's own has to be there
// too or the resolution lands nowhere. Depth-bounded like the workspace walk (lib/workspace-graph.mjs): a member sits
// at most this deep, and below one lies a build output nobody here reads.
const MEMBER_DEPTH = 4;
const installedModules = (at) => {
    const found = [];
    const walk = (rel, depth) => {
        let entries;
        try {
            entries = readdirSync(join(at, rel), { withFileTypes: true });
        } catch {
            return; // a directory this process may not read is not one worth failing over
        }
        for (const entry of entries) {
            const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
            // A symlink counts here and nowhere else: an install is sometimes parked outside the checkout and linked in,
            // and node resolves through the chain either way. Descending through one would be a different matter, since
            // a link back up the tree is a walk that never ends.
            if (entry.name === "node_modules") {
                if (entry.isDirectory() || entry.isSymbolicLink()) {
                    found.push(child);
                }
            } else if (entry.isDirectory() && !entry.name.startsWith(".") && depth < MEMBER_DEPTH) {
                walk(child, depth + 1);
            }
        }
    };
    walk("", 0);
    return found;
};

// Lend installed node_modules per package (pnpm does not hoist) so snapshot checks load the same parsers and measure comparable coverage.
// Link rather than install; lockfile changes still use current parser dependencies, while the lockfile check judges versions separately.
// Return links for removal before snapshot cleanup, keeping recursive deletion away from live dependency directories.
const lendModules = (from, to) => {
    const links = [];
    for (const rel of installedModules(from)) {
        const at = join(to, rel);
        // A package that exists only in the working tree has no counterpart in the snapshot, and nothing there asks for
        // its modules.
        if (!existsSync(dirname(at)) || existsSync(at)) {
            continue;
        }
        try {
            symlinkSync(join(from, rel), at, "junction"); // the one directory link Windows allows unprivileged; the type is ignored elsewhere
            links.push(at);
        } catch {
            return { links, lent: false };
        }
    }
    return { links, lent: links.includes(join(to, "node_modules")) };
};

// LENDS THE SNAPSHOT THE CHECKOUT'S NEIGHBOURS, for the same reason: a check that reads past the repository (extension-kit
// reads the workspace's `../extensions`, standalone repositories beside this one) found nothing
// beside a snapshot under the temp dir, so every finding there read as the change's own. Those neighbours are no part
// of the diff under test, so both runs read the same ones. Linked beside the snapshot, never into it; returned so they
// are taken back before the directory holding them is removed.
const lendNeighbours = (root, snapshot) => {
    const links = [];
    const beside = dirname(root);
    let entries;
    try {
        entries = readdirSync(beside);
    } catch {
        return links; // a parent this process may not list has nothing it can lend
    }
    for (const name of entries) {
        const at = join(dirname(snapshot), name);
        if (name === basename(root) || existsSync(at)) {
            continue;
        }
        try {
            symlinkSync(join(beside, name), at, "junction");
            links.push(at);
        } catch {
            // a neighbour that cannot be linked is read as absent, as it was before any were lent
        }
    }
    return links;
};

const SNAPSHOT_PREFIX = "verify-snapshot-";
// Longer than any run is allowed to take, so a worktree this old belongs to a run that is gone.
const STALE_AFTER_MS = 30 * 60 * 1000;

/**
 * Takes back the snapshots a run that was killed left behind: worktrees registered in this repository whose throwaway
 * directory (`verify-snapshot-*` under the temp dir) is older than `maxAgeMs`. A run that is killed (a turn's check
 * that ran out of time, a CI job cancelled) never reaches its `finally`; the next run to take a snapshot clears what it
 * left, in every conversation's checkout, since they share one repository. Returns how many it removed.
 */
export const sweepSnapshots = (root, now = Date.now(), maxAgeMs = STALE_AFTER_MS) => {
    const listed = git(root, "worktree", "list", "--porcelain") ?? "";
    let removed = 0;
    for (const line of listed.split("\n")) {
        const path = line.startsWith("worktree ") ? line.slice("worktree ".length) : undefined;
        const parent = path === undefined ? undefined : dirname(path);
        if (path === undefined || parent === undefined || basename(path) !== "before" || !basename(parent).startsWith(SNAPSHOT_PREFIX)) {
            continue;
        }
        let age;
        try {
            age = now - statSync(parent).mtimeMs;
        } catch {
            // a directory already gone is taken back by the prune below
            age = Infinity;
        }
        if (age > maxAgeMs) {
            git(root, "worktree", "remove", "--force", "--force", path);
            rmSync(parent, { recursive: true, force: true });
            removed += 1;
        }
    }
    if (removed > 0) {
        git(root, "worktree", "prune");
    }
    return removed;
};

// The snapshots this process holds right now, each by the function that takes it back. A termination signal ends the
// process through `exit`, whose handler takes back whatever its `finally` did not get to.
const held = new Set();
let guarding = false;
const guardSnapshots = () => {
    if (guarding) {
        return;
    }
    guarding = true;
    process.on("exit", () => {
        // Each release deletes its own entry, which a Set's walk takes in its stride: the next one is still visited.
        for (const release of held) {
            release();
        }
    });
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
        process.once(signal, () => process.exit(128 + osConstants.signals[signal]));
    }
};

/* BASE CHECKOUTS ARE KEPT AND MOVED, NOT MADE AND THROWN AWAY (2026-11-24). Every turn that ended with a check failing
   (one main already fails counts) checked the whole base commit out under the temp dir and deleted it again, and the
   reach typecheck could take a second: 14,107 files and 202 MB for this repository, about 237 MB written per run as
   measured on rog, and as much again trimmed when it went, for a base that is main's tip and moves a few files at a
   time. So each repository keeps POOL_SLOTS checkouts under poolRoot(), one per run at once, each held by a lock file
   while a run uses it; a run moves its slot to its base with a forced detached checkout, which writes only the files
   that differ, and `clean -ffdx` takes away whatever the last run's checks left. The neighbours and node_modules lent to
   it are taken back as before. With every slot held, or a slot git cannot move or make, the run takes a throwaway
   snapshot the old way. */
// In this user's own cache, not the shared temp dir: a pool another account made first at its fixed name there would
// hand a run a checkout of that account's choosing, and the checks run its code (CodeQL js/insecure-temporary-file,
// 2026-11-25). The throwaway snapshots stay in the temp dir: mkdtemp names them past guessing.
const poolRoot = () => join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "intentic-verify");
const POOL_PREFIX = "verify-base-";
const POOL_SLOTS = 3;
const LOCK_SUFFIX = ".lock";

/** Where `root`'s repository keeps its base checkouts: one folder per repository, named by its git common dir, which every
 *  conversation's checkout of it shares. `undefined` when git cannot name that dir. */
export const snapshotPoolOf = (root) => {
    const common = git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")?.trim();
    // A common dir that is not there has nothing to keep checkouts for.
    if (common === undefined || common === "" || !existsSync(common)) {
        return undefined;
    }
    return join(poolRoot(), `${POOL_PREFIX}${createHash("sha256").update(realpathSync(common)).digest("hex").slice(0, 12)}`);
};

// A free slot's lock, made exclusively so two runs never share a checkout; `undefined` when every slot is held. A lock
// older than STALE_AFTER_MS belongs to a run killed outright (SIGKILL, which no exit handler sees) and is taken over.
const claimSlot = (pool, now = Date.now()) => {
    try {
        mkdirSync(pool, { recursive: true });
    } catch {
        // a cache dir that takes no folder means no pool; the throwaway snapshot is tried next and fails visibly
        return undefined;
    }
    for (let slot = 0; slot < POOL_SLOTS; slot += 1) {
        const lock = join(pool, `slot-${slot}${LOCK_SUFFIX}`);
        for (const retry of [false, true]) {
            try {
                closeSync(openSync(lock, "wx"));
                return lock;
            } catch (error) {
                if (error?.code !== "EEXIST" || retry || !isStale(lock, now)) {
                    break;
                }
                rmSync(lock, { force: true });
            }
        }
    }
    return undefined;
};

// A lock gone since it was found held is free to take.
const isStale = (lock, now) => {
    const stats = statSync(lock, { throwIfNoEntry: false });
    return stats === undefined || now - stats.mtimeMs > STALE_AFTER_MS;
};

// The slot's checkout moved to `rev` and put back to exactly what git holds there: forced, so a file the last run's
// checks changed is restored, and cleaned of every untracked and ignored file they left. Only the files that differ
// between the two commits are written. False when there is no checkout there or git could not move it.
const moveCheckout = (snapshot, rev) =>
    existsSync(join(snapshot, ".git")) &&
    git(snapshot, "checkout", "--detach", "--force", "-q", rev) !== undefined &&
    git(snapshot, "clean", "-ffdxq") !== undefined;

// The slot's checkout made anew. Whatever stood there goes first, its registration too, even when its folder is gone
// (a container made again can empty the cache but not the repository's list): git would otherwise add a second entry
// for the same path beside the stale one. Forced twice for one a killed `worktree add` left locked "initializing".
const makeCheckout = (root, snapshot, rev) => {
    git(root, "worktree", "remove", "--force", "--force", snapshot);
    rmSync(snapshot, { recursive: true, force: true });
    return git(root, "worktree", "add", "--detach", snapshot, rev) !== undefined;
};

// A pooled checkout of `rev`, its path, with `holding` told at once how to give the slot back; `undefined` when no
// slot is free or neither moving nor making its checkout worked, the slot given back already. Not on Windows: a run
// killed outright leaves its node_modules lent as junctions in the slot, and whether `git clean` deletes a junction or
// walks into the checkout it points at is Git for Windows' to decide; there every run takes a throwaway snapshot.
const pooledSnapshot = (root, rev, holding) => {
    if (process.platform === "win32") {
        return undefined;
    }
    const pool = snapshotPoolOf(root);
    const lock = pool === undefined ? undefined : claimSlot(pool);
    if (lock === undefined) {
        return undefined;
    }
    const giveBack = () => rmSync(lock, { force: true });
    holding(giveBack);
    const snapshot = join(lock.slice(0, -LOCK_SUFFIX.length), "before");
    if (moveCheckout(snapshot, rev) || makeCheckout(root, snapshot, rev)) {
        return snapshot;
    }
    giveBack();
    holding(() => undefined);
    return undefined;
};

// A checkout of `rev` made for this run alone and removed with it, as every run took before the pool.
const throwawaySnapshot = (root, rev, holding) => {
    const parent = mkdtempSync(join(tmpdir(), SNAPSHOT_PREFIX));
    const snapshot = join(parent, "before");
    holding(() => {
        // Forced twice: a `worktree add` killed between its checkout and its last step leaves the worktree locked
        // ("initializing"), which one --force refuses to remove and `worktree prune` never takes back.
        git(root, "worktree", "remove", "--force", "--force", snapshot);
        rmSync(parent, { recursive: true, force: true });
    });
    return git(root, "worktree", "add", "--detach", snapshot, rev) === undefined ? undefined : snapshot;
};

/**
 * `use(snapshot, lent)` run in a worktree of `rev` (not a stash, which would mutate the tree the caller is standing in) —
 * `--detach`, since nothing here needs a branch — with this checkout's node_modules lent to it, `lent` saying whether
 * they were. The worktree is one of the repository's kept base checkouts, moved to `rev`, or a throwaway one when none is
 * free. `undefined` when the snapshot couldn't be taken. What the run borrowed is given back however it ends: after
 * `use`, on a termination signal, or, for a throwaway worktree of a process killed outright, by the next run's sweep.
 */
export const withSnapshot = (root, rev, use) => {
    // Named here, in the caller's checkout: inside a kept checkout `HEAD` (and `HEAD~3`) is that checkout's own.
    const commit = git(root, "rev-parse", "-q", "--verify", `${rev}^{commit}`)?.trim();
    if (commit === undefined || commit === "") {
        return undefined; // a rev this checkout does not have: there is no "before" to look at
    }
    sweepSnapshots(root);
    guardSnapshots();
    let borrowed = { links: [], lent: false };
    let giveBack = () => undefined;
    const holding = (back) => {
        giveBack = back;
    };
    const release = () => {
        held.delete(release);
        for (const link of borrowed.links) {
            rmSync(link, { force: true }); // unlinks the link itself: node's rm reads it with lstat and never walks through one
        }
        giveBack();
    };
    held.add(release);
    try {
        const snapshot = pooledSnapshot(root, commit, holding) ?? throwawaySnapshot(root, commit, holding);
        if (snapshot === undefined) {
            return undefined;
        }
        borrowed = lendModules(root, snapshot);
        borrowed.links.push(...lendNeighbours(root, snapshot));
        return use(snapshot, borrowed.lent);
    } finally {
        release();
    }
};

/* ONE RUN ASKS A COMMIT A CHECK (2026-12-29). Agents end their turns on the same main commit within seconds of each other,
   and each run that found no kept answer asked the base itself: the same knip over the same tree, 45 s and 1.5 GB of
   memory apiece, side by side. So a run holds the check's lock at that commit while it asks, and one that finds it held
   waits for the answer the holder keeps (keptReports). The lock is the kernel's, on a descriptor this process holds open,
   so it ends with the process however that ends and nobody waits on the dead, a run in another pid namespace included.
   Where there is no `flock`, or nowhere to keep an answer, each run asks for itself as before. */
const UNLOCKED = () => undefined;
// What `flock` is told to exit with when another run holds the lock: its own 1 is also a usage error's, which a `flock`
// without these flags (busybox's) answers, and that one locks nothing.
const HELD_ELSEWHERE = 75;

// Takes the lock of asking `id` for the answers kept in `answers`, waiting at most `waitMs`: the function that gives it
// back, or undefined when another run held it throughout.
const askingLock = (answers, id, waitMs) => {
    let lock;
    try {
        mkdirSync(answers, { recursive: true });
        lock = openSync(join(answers, `${id}.lock`), "a");
    } catch {
        // a cache dir that takes no file keeps no answer either, so there is nothing to wait for
        return UNLOCKED;
    }
    const patience = waitMs > 0 ? ["--timeout", String(waitMs / 1000)] : ["--nonblock"];
    // The lock belongs to the open file, not to the `flock` that takes it, so it is this process's once that has ended.
    const { status, signal } = spawnSync("flock", ["--conflict-exit-code", String(HELD_ELSEWHERE), ...patience, "3"], { stdio: ["ignore", "ignore", "ignore", lock] });
    if (status === HELD_ELSEWHERE || signal !== null) {
        closeSync(lock);
        return undefined;
    }
    return () => closeSync(lock);
};

// What `ids` say at `rev`, from a snapshot of it, each answer kept that another run may read; undefined when the snapshot
// could not be taken.
const freshReports = (root, rev, ids, until, keep) =>
    withSnapshot(root, rev, (snapshot, lent) => {
        const verdicts = checkVerdicts(snapshot, ids, { until });
        return verdicts === undefined
            ? undefined
            : new Map(
                  verdicts.map((verdict) => {
                      // `findings` keys each line with the source it anchors to in the snapshot, read before it is removed.
                      const report = { ok: verdict.ok, lines: problemLines(verdict), findings: findingCounts(verdict, snapshot), blind: blindAtBase(verdict, lent) };
                      if (lent && verdict.late !== true && !BESIDE.has(verdict.id)) {
                          keep(verdict.id, report);
                      }
                      return [verdict.id, report];
                  }),
              );
    });

// A check the base was not asked in time: it could not say, as one stopped at its deadline could not.
const UNANSWERED = { ok: false, lines: new Map(), findings: new Map(), blind: true };

/**
 * What each of `ids` said at `rev`, keyed by check id, for turn-findings.mjs to read the live run against, from a
 * snapshot of `rev` (withSnapshot). `undefined` when the snapshot couldn't be taken, in which case the caller counts
 * every problem as its own: the safe direction to be wrong in. `until` is checkVerdicts'. A check another run is asking
 * the same commit now is waited for until then, not asked beside it (askingLock).
 */
export const reportsAt = (root, rev, asking, { until } = {}) => {
    if (asking.length === 0) {
        return undefined; // nothing askable
    }
    const ids = [...new Set(asking)]; // one named twice would wait on the lock this run already holds for it
    const keepable = ids.filter((id) => !BESIDE.has(id));
    const { answers, reports, keep } = keptReports(root, rev, keepable);
    // Asks those of `asked` nobody has kept an answer to since; false when the snapshot could not be taken.
    const ask = (asked) => {
        for (const [id, report] of keptReports(root, rev, asked.filter((each) => keepable.includes(each))).reports) {
            reports.set(id, report);
        }
        const left = asked.filter((id) => !reports.has(id));
        const fresh = left.length === 0 ? new Map() : freshReports(root, rev, left, until, keep);
        for (const [id, report] of fresh ?? []) {
            reports.set(id, report);
        }
        return fresh !== undefined;
    };
    // First what nobody else is asking, in one snapshot, then each check another run had, which has its answer by then as
    // a rule. No lock is waited for with another held, so two runs never wait on each other.
    const locks = new Map(
        ids.filter((id) => !reports.has(id)).map((id) => [id, answers === undefined || BESIDE.has(id) ? UNLOCKED : askingLock(answers, id, 0)]),
    );
    try {
        if (!ask([...locks].filter(([, release]) => release !== undefined).map(([id]) => id))) {
            return undefined;
        }
    } finally {
        for (const release of locks.values()) {
            release?.();
        }
    }
    for (const [id, taken] of locks) {
        if (taken !== undefined) {
            continue;
        }
        const waitMs = until === undefined ? STALE_AFTER_MS : until - Date.now();
        const release = waitMs > 0 ? askingLock(answers, id, waitMs) : undefined;
        if (release === undefined) {
            reports.set(id, UNANSWERED);
            continue;
        }
        try {
            if (!ask([id])) {
                return undefined;
            }
        } finally {
            release();
        }
    }
    return reports;
};

/**
 * Of `ids`, those `rev` will likely have to be asked about: they failed at the last commit anyone asked them of, main's own
 * standing findings as a rule, and nobody has asked them at `rev`. Read before the tree's own answer is there, so the two
 * can be asked at once (verify-turn.mjs).
 */
export const likelyAskedAt = (root, rev, ids) => {
    const { folder, reports } = keptReports(root, rev, ids);
    if (folder === undefined || !existsSync(folder)) {
        return [];
    }
    const commits = readdirSync(folder)
        .map((commit) => ({ commit, at: statSync(join(folder, commit), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
        .toSorted((a, b) => b.at - a.at);
    const failedLast = (id) => {
        for (const { commit } of commits) {
            const report = keptReport(folder, commit, id);
            if (report !== undefined) {
                return !report.ok;
            }
        }
        return false;
    };
    return ids.filter((id) => !BESIDE.has(id) && !reports.has(id) && failedLast(id));
};

/* WHAT THE CHECKS SAID AT A COMMIT, KEPT. A commit never changes and its own runner judges it, so what a check said there
 * is the same answer for every turn standing on it: each Stop of a conversation, and every conversation on the same main
 * commit, used to ask the base again (measured 2026-12-14: 31 s of a 107 s Stop, re-running the eight tidy checks main
 * itself fails). Kept per commit and check, so a turn failing other checks reuses what overlaps; kept only from a
 * snapshot that had node_modules lent and read only by a checkout that has them to lend, so a blind answer never stands
 * in for a seeing one; in the repository's pool folder, which every checkout of it shares, for REPORTS_KEPT_MS.
 *
 * Not for a check that reads beside the repository (manifest.mjs `beside`): those folders are each checkout's own, so the
 * commit does not fix its answer. extension-kit's at 94900fb84 was kept from a checkout that had already moved whatsapp
 * out of `../extensions`, and the next four conversations on that commit were each charged with its three standing
 * findings (2026-12-22, conversation tulip-9hb7). */
const REPORTS_KEPT_MS = 3 * 24 * 3_600_000;
const BESIDE = new Set(CHECKS.filter((check) => check.beside === true).map(({ id }) => id));

const keptReport = (folder, commit, id) => {
    try {
        const { ok, lines, findings, blind } = JSON.parse(readFileSync(join(folder, commit, `${id}.json`), "utf8"));
        return { ok, lines: new Map(lines), findings: new Map(findings), blind };
    } catch {
        // an answer never kept, or one that does not read, is asked of the base again
        return undefined;
    }
};

// The answers kept of `ids` at `rev`, with where they lie (`folder` for every commit's, `answers` for this one's; absent
// where none can be kept) and `keep`, which adds one.
const keptReports = (root, rev, ids) => {
    const pool = snapshotPoolOf(root);
    const commit = git(root, "rev-parse", "-q", "--verify", `${rev}^{commit}`)?.trim();
    if (pool === undefined || commit === undefined || commit === "" || !existsSync(join(root, "node_modules"))) {
        return { reports: new Map(), keep: () => undefined };
    }
    const folder = join(pool, "reports");
    const reports = new Map(ids.map((id) => [id, keptReport(folder, commit, id)]).filter(([, report]) => report !== undefined));
    const keep = (id, report) => {
        try {
            mkdirSync(join(folder, commit), { recursive: true });
            const file = join(folder, commit, `${id}.json`);
            const draft = `${file}.${process.pid}.tmp`;
            writeFileSync(draft, JSON.stringify({ ...report, lines: [...report.lines], findings: [...report.findings] }));
            renameSync(draft, file);
            forgetOldReports(folder);
        } catch {
            // an answer that cannot be kept is asked again next time, which is what happened before
        }
    };
    return { folder, answers: join(folder, commit), reports, keep };
};

// Commits whose answers nobody wrote for REPORTS_KEPT_MS: the main line has moved past them.
const forgetOldReports = (folder, now = Date.now()) => {
    for (const commit of readdirSync(folder)) {
        const path = join(folder, commit);
        if (now - statSync(path).mtimeMs > REPORTS_KEPT_MS) {
            rmSync(path, { recursive: true, force: true });
        }
    }
};
