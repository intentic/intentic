import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { packageRoot } from "@intentic/constants/node";
import { requires } from "@intentic/testing/requires";
import {
    cancellableGit,
    defaultGit,
    forkedExec,
    gitCallerWith,
    gitRunCallers,
    gitSpawnStats,
    observeGitCommands,
    politeGit,
    RUN_REPO_HOOKS,
    setRunnerEnv,
    settleIndex,
    inGitCallerPart,
    UNLABELLED_GIT_CALLER,
    withGitCaller,
    withGitCallerPart,
} from "./runner.js";

// Pins defaultGit's two additions over execFile against a real repo: a larger output buffer and a retry on index.lock
// contention.

const exec = promisify(execFile);

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const tempRepo = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-exec-"));
    tempDirs.push(dir);
    await exec("git", ["-C", dir, "init", "-q"]);
    return dir;
};

test("defaultGit reads git output past execFile's 1 MiB default instead of rejecting", async () => {
    const dir = await tempRepo();
    // 2 MiB, over execFile's default 1 MiB cap, reproduces the overflow without thousands of file writes.
    await writeFile(join(dir, "big.txt"), "x".repeat(2 * 1024 * 1024));
    await defaultGit(dir, ["add", "big.txt"]);
    const { stdout } = await defaultGit(dir, ["cat-file", "-p", ":big.txt"]);
    expect(stdout.length).toBeGreaterThan(1024 * 1024);
});

// A repository's own files name programs git runs, and this runner's git runs as the daemon over checkouts an agent
// writes: none of them runs unless a caller asks for the repository's hooks, which only a person's commit does.
test("no hook and no fsmonitor a repository names runs in this runner's git, unless the call asks for the hooks", async () => {
    const dir = await tempRepo();
    const ran = join(dir, "ran");
    await mkdir(join(dir, ".githooks"));
    await writeFile(join(dir, ".githooks", "pre-commit"), `#!/bin/sh\necho hook >> ${ran}\n`, { mode: 0o755 });
    await writeFile(join(dir, "monitor"), `#!/bin/sh\necho fsmonitor >> ${ran}\n`, { mode: 0o755 });
    await exec("git", ["-C", dir, "config", "core.hooksPath", ".githooks"]);
    await exec("git", ["-C", dir, "config", "core.fsmonitor", join(dir, "monitor")]);
    await writeFile(join(dir, "a.txt"), "a");
    const commit = ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "m"];
    await defaultGit(dir, ["add", "a.txt"]);
    await defaultGit(dir, ["status", "--porcelain"]);
    await defaultGit(dir, commit);
    expect(existsSync(ran)).toBe(false);
    await writeFile(join(dir, "a.txt"), "b");
    await defaultGit(dir, ["add", "a.txt"]);
    await defaultGit(dir, commit, RUN_REPO_HOOKS);
    expect(await readFile(ran, "utf8")).toBe("hook\n");
});

// The workspace's root repository is a sparse checkout, and there 3% of these diffs died in git itself (pathspecs.ts says
// why). Measured on this shape before the fix: 54 of 200 runs crashed, so 60 clean runs cannot pass by luck.
test("a worktree diff selecting by attribute never crashes git in a sparse checkout with nested .gitattributes", async () => {
    const dir = await tempRepo();
    await writeFile(join(dir, ".gitattributes"), "/gen.json merge=derived\n");
    await writeFile(join(dir, "gen.json"), "{}\n");
    for (let top = 0; top < 40; top += 1) {
        for (const side of ["a", "b", "c"]) {
            const deep = join(dir, `p${top}`, side, "deep", "er");
            await mkdir(deep, { recursive: true });
            for (let file = 0; file < 10; file += 1) {
                await writeFile(join(deep, `f${file}.txt`), `${top} ${file}\n`);
                await writeFile(join(dir, `p${top}`, side, `g${file}.txt`), `${file}\n`);
            }
        }
        await writeFile(join(dir, `p${top}`, ".gitattributes"), "*.txt text\n");
    }
    await exec("git", ["-C", dir, "add", "-A"]);
    await exec("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
    await exec("git", ["-C", dir, "config", "core.sparseCheckout", "true"]);
    await writeFile(join(dir, "gen.json"), `{ "written": true }\n`);
    for (let run = 0; run < 60; run += 1) {
        const { stdout } = await defaultGit(dir, ["diff", "--name-only", "--no-renames", "-z", "HEAD", "--", ":(attr:merge=derived)"]);
        expect(stdout).toBe("gen.json\0");
    }
});

test("defaultGit retries a write blocked by index.lock, and gives up on anything else", async () => {
    const dir = await tempRepo();
    await writeFile(join(dir, "a.txt"), "x\n");
    // Lock held 250ms, longer than the first two backoff steps, so the retry must succeed on a later one.
    const lock = join(dir, ".git", "index.lock");
    await writeFile(lock, "");
    setTimeout(() => void rm(lock, { force: true }), 250);

    await defaultGit(dir, ["add", "a.txt"]);
    expect((await defaultGit(dir, ["diff", "--cached", "--name-only"])).stdout.trim()).toBe("a.txt");

    await expect(defaultGit(dir, ["rev-parse", "--verify", "refs/heads/nope"])).rejects.toThrow();
});

test("cancellableGit kills the git it is running when its signal aborts, and starts none once aborted", async () => {
    const dir = await tempRepo();
    const stop = new AbortController();
    // `hash-object --stdin` waits on a stdin nobody closes: a git that only a kill ends.
    const hung = cancellableGit(stop.signal)(dir, ["hash-object", "--stdin"]);
    setTimeout(() => stop.abort(), 50);
    const from = Date.now();
    await expect(hung).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - from).toBeLessThan(5_000);
    await expect(cancellableGit(stop.signal)(dir, ["status"])).rejects.toMatchObject({ name: "AbortError" });
    // The same runner without an abort answers like defaultGit.
    expect((await cancellableGit(new AbortController().signal)(dir, ["rev-parse", "--is-inside-work-tree"])).stdout.trim()).toBe("true");
});

test("defaultGit never gives up forever: a lock that is never released still rejects", async () => {
    const dir = await tempRepo();
    await writeFile(join(dir, "a.txt"), "x\n");
    await writeFile(join(dir, ".git", "index.lock"), "");
    // Six attempts with quadratic backoff before this surfaces git's own error.
    await expect(defaultGit(dir, ["add", "a.txt"])).rejects.toThrow(/index\.lock/);
});

// What git sees of the locale, printed by a shell alias git runs with its own environment.
const LOCALE_PROBE = ["-c", 'alias.locale=!printf "%s|%s|%s" "${LC_MESSAGES-unset}" "${LC_ALL-unset}" "${LANGUAGE-unset}"', "locale"];

test("every git this runner starts reads its messages untranslated, whatever locale its caller runs in", async () => {
    const dir = await tempRepo();
    const saved = { LC_ALL: process.env["LC_ALL"], LANGUAGE: process.env["LANGUAGE"] };
    process.env["LC_ALL"] = "pl_PL.UTF-8";
    process.env["LANGUAGE"] = "pl";
    try {
        expect((await defaultGit(dir, LOCALE_PROBE)).stdout).toBe("C|unset|unset");
        expect((await politeGit(dir, LOCALE_PROBE)).stdout).toBe("C|unset|unset");
        // A caller's own env merges first and is pinned with the rest.
        expect((await defaultGit(dir, LOCALE_PROBE, { LC_ALL: "de_DE.UTF-8" })).stdout).toBe("C|unset|unset");
    } finally {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = value;
            }
        }
    }
});

test("a non-git command run through the same forker keeps its caller's locale", async () => {
    // tmux runs through forkedExec, and a server started pinned would hand LC_MESSAGES=C to every shell it opens.
    const { stdout } = await forkedExec("sh", ["-c", 'printf "%s" "${LC_MESSAGES-unset}"'], { env: { LC_MESSAGES: "pl_PL.UTF-8" } });
    expect(stdout).toBe("pl_PL.UTF-8");
});

// Only politeGit (agent-side bulk work) is queued to a ceiling; interactive git is never held back. Bounding all git
// regressed latency: the kernel schedules processes better than a promise queue can.

test("agent-side git is held to the bulk ceiling, without changing what it answers", async () => {
    const dir = await tempRepo();
    await writeFile(join(dir, "a.txt"), "x\n");
    await defaultGit(dir, ["add", "a.txt"]);
    await defaultGit(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "one"]);
    const head = (await defaultGit(dir, ["rev-parse", "HEAD"])).stdout.trim();

    const { bulkSlots } = gitSpawnStats();
    // Four times the ceiling, so the queue is deep regardless of machine size.
    const reads = Array.from({ length: bulkSlots * 4 }, async () => (await politeGit(dir, ["rev-parse", "HEAD"])).stdout.trim());

    // Read synchronously before any call resolves, so a slot's claim or wait is settled, not sampled mid-race.
    expect(gitSpawnStats()).toMatchObject({ activeBulk: bulkSlots, queuedBulk: bulkSlots * 3 });

    expect(await Promise.all(reads)).toEqual(Array.from({ length: bulkSlots * 4 }, () => head));
    expect(gitSpawnStats()).toMatchObject({ activeBulk: 0, queuedBulk: 0 });
});

test("the reads a person is waiting on are never queued, however many agents are starting", async () => {
    const dir = await tempRepo();
    await writeFile(join(dir, "a.txt"), "x\n");
    await defaultGit(dir, ["add", "a.txt"]);
    await defaultGit(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "one"]);

    // Models several agents starting turns via politeGit while the owner's Changes panel does interactive reads.
    const { bulkSlots } = gitSpawnStats();
    const stampede = Array.from({ length: bulkSlots * 8 }, () => politeGit(dir, ["rev-parse", "HEAD"]));
    // Issued after the stampede is already in flight: the worst case for the panel's reads.
    const panel = Array.from({ length: 8 }, () => defaultGit(dir, ["rev-parse", "HEAD"]));

    expect(gitSpawnStats()).toMatchObject({ activeBulk: bulkSlots, queuedBulk: bulkSlots * 8 - bulkSlots });

    await Promise.all([...stampede, ...panel]);
    expect(gitSpawnStats()).toMatchObject({ activeBulk: 0, queuedBulk: 0 });
});

// A checkout whose every entry is racily clean, the state `worktree add` leaves: its index file stamped with the second
// its files were written in, so no status can trust their stat data. Answers the checkout.
const racyCheckout = async (files: number, bytes = 64): Promise<string> => {
    const dir = await tempRepo();
    await Promise.all(
        Array.from({ length: files }, (_, index) => writeFile(join(dir, `f${String(index)}.txt`), `${String(index)}`.padEnd(bytes, "x"))),
    );
    await defaultGit(dir, ["add", "-A"]);
    await defaultGit(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "files"]);
    const index = join(dir, ".git", "index");
    const { mtime } = await stat(join(dir, "f0.txt"));
    await utimes(index, mtime, mtime);
    return dir;
};

// Entries git must re-read on every status: recorded mtime at or past the index file's own second.
const racyEntries = async (dir: string): Promise<number> => {
    const indexSecond = Math.floor((await stat(join(dir, ".git", "index"))).mtimeMs / 1000);
    const { stdout } = await exec("git", ["-C", dir, "ls-files", "--debug"]);
    return [...stdout.matchAll(/^\s+mtime: (\d+):/gm)].filter((match) => Number(match[1]) >= indexSecond).length;
};

test("settleIndex leaves a checkout with nothing a status must re-read", async () => {
    const dir = await racyCheckout(50);
    expect(await racyEntries(dir)).toBe(50);
    expect(await settleIndex(dir)).toBe(true);
    expect(await racyEntries(dir)).toBe(0);
});

test("settleIndex runs nothing in a checkout the daemon's own git is busy in", async () => {
    const dir = await racyCheckout(5);
    // Outlasts the settle's wait for the next second.
    const busy = defaultGit(dir, ["-c", "alias.nap=!sleep 1.5", "nap"]);
    expect(await settleIndex(dir)).toBe(false);
    await busy;
    expect(await racyEntries(dir)).toBe(5);
});

// An agent's own git shares the checkout and knows nothing of the daemon's settle: a commit that met its lock failed.
test("settleIndex reads the tree without holding the lock an agent's commit needs", async () => {
    const dir = await tempRepo();
    // Git reads the moved file through this filter while it compares the tree, so the filter says what was locked then.
    const seen = join(dir, "seen");
    const filter = join(dir, "clean.sh");
    await writeFile(filter, `#!/bin/sh\n[ -e "${dir}/.git/index.lock" ] && echo locked >> "${seen}" || echo free >> "${seen}"\ncat\n`, {
        mode: 0o755,
    });
    await writeFile(join(dir, "old.txt"), Array.from({ length: 40 }, (_, line) => `line ${String(line)}\n`).join(""));
    await exec("git", ["-C", dir, "add", "old.txt"]);
    await exec("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "files"]);
    await exec("git", ["-C", dir, "config", "filter.seen.clean", filter]);
    await writeFile(join(dir, ".git", "info", "attributes"), "new.txt filter=seen\n");
    await rename(join(dir, "old.txt"), join(dir, "new.txt"));
    await exec("git", ["-C", dir, "add", "-N", "new.txt"]);
    await rm(seen, { force: true });

    await settleIndex(dir);

    expect([...new Set((await readFile(seen, "utf8")).trim().split("\n"))]).toEqual(["free"]);
});

test("settleIndex leaves an index another git holds or wrote meanwhile", async () => {
    const held = await racyCheckout(5);
    await writeFile(join(held, ".git", "index.lock"), "");
    expect(await settleIndex(held)).toBe(false);
    expect(await racyEntries(held)).toBe(5);
    expect(await readFile(join(held, ".git", "index.lock"), "utf8")).toBe("");

    const written = await racyCheckout(5);
    // The commit runs inside the settle's own status, through a filter git reads a file with.
    const staged = join(written, "staged.sh");
    await writeFile(staged, `#!/bin/sh\nenv -u GIT_INDEX_FILE git -C "${written}" add late.txt >&2\ncat\n`, { mode: 0o755 });
    await writeFile(join(written, "late.txt"), "staged by the agent\n");
    await exec("git", ["-C", written, "config", "filter.late.clean", staged]);
    await writeFile(join(written, ".git", "info", "attributes"), "f0.txt filter=late\n");
    expect(await settleIndex(written)).toBe(false);
    expect((await exec("git", ["-C", written, "diff", "--cached", "--name-only"])).stdout.trim()).toBe("late.txt");
    expect((await readdir(join(written, ".git"))).filter((name) => name.startsWith("index."))).toEqual([]);
});

// The daemon's own git in a checkout starts only once a settle there is done, so a multi-step command (a rebase) never
// meets the lock halfway through.
test("the daemon's git in a checkout waits out a settle running there", async () => {
    // Enough racy content that the settle's status takes a measurable while to re-read it.
    const dir = await racyCheckout(400, 16_384);
    const seen: { readonly args: readonly string[]; readonly end: number; readonly ms: number }[] = [];
    observeGitCommands(({ dir: at, args, ms }) => {
        if (at === dir) {
            seen.push({ args, end: performance.now(), ms });
        }
    });
    const settled = settleIndex(dir);
    // Issued just after the settle's status starts: the next second boundary plus its margin.
    await new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000) + 60));
    await defaultGit(dir, ["add", "-A"]);
    expect(await settled).toBe(true);
    const settle = seen.find(({ args }) => args[0] === "status");
    const add = seen.find(({ args }) => args[0] === "add");
    expect(add!.end - add!.ms).toBeGreaterThanOrEqual(settle!.end - 1);
});

// Exercises the built dist/git/runner.js fallback path, the daemon's actual runtime. CI builds this package before its suite
// (this package's turbo.json); a checkout with no dist yet stands down.
const built = pathToFileURL(join(packageRoot(import.meta.url), "dist", "git", "runner.js"));
const dist = requires(existsSync(built), "this package's built dist/git/runner.js (pnpm --filter @intentic/base build)");
test.skipIf(!dist.runs)(dist.title("the forker passes git's output, env and failures through unchanged"), async () => {
    const dir = await tempRepo();
    await writeFile(join(dir, "a.txt"), "x\n");
    await defaultGit(dir, ["add", "a.txt"]);
    await defaultGit(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "one"]);

    const probe = `
        const { defaultGit, observeGitCommands } = await import(${JSON.stringify(built.href)});
        const dir = ${JSON.stringify(dir)};
        // The forked path is the only one where git's own clock and the caller's are separate numbers, so it
        // is the only one that can prove the split arrives at all: a forker that dropped execMs would report
        // every call as pure event-loop wait, which is the exact misreading the field exists to prevent.
        const seen = [];
        observeGitCommands((observation) => seen.push(observation));
        const head = (await defaultGit(dir, ["rev-parse", "HEAD"])).stdout.trim();
        // GIT_INDEX_FILE is the env a checkpoint snapshot stages with: it has no command-line spelling, so a
        // forker that dropped \`env\` would silently stage into the user's own index instead.
        const gitDir = (await defaultGit(dir, ["rev-parse", "--git-dir"], { GIT_INDEX_FILE: "/tmp/forker-probe-index" })).stdout.trim();
        let failure;
        try {
            await defaultGit(dir, ["rev-parse", "--verify", "refs/heads/nope"]);
        } catch (error) {
            failure = { code: error.code, stderr: String(error.stderr), message: typeof error.message };
        }
        const first = seen[0];
        process.stdout.write(JSON.stringify({
            head,
            gitDir,
            failure,
            observed: { forked: first.forked, execMs: first.execMs, ms: first.ms },
            // A failed call reports the far side's clock too, so an incident log can tell eight seconds of git
            // from eight seconds of stalled loop on the path where that matters most.
            failedExecMs: seen.at(-1).execMs,
        }));
    `;
    // Named, not process.execPath: dist is the daemon's node artifact, and this suite's own runtime is bun.
    const { stdout } = await exec("node", ["--input-type=module", "-e", probe]);
    const result = JSON.parse(stdout) as {
        head: string;
        gitDir: string;
        failure: { code: number; stderr: string; message: string };
        observed: { forked: boolean; execMs: number; ms: number };
        failedExecMs: number;
    };

    expect(result.head).toMatch(/^[0-9a-f]{40}$/);
    expect(result.gitDir).not.toBe("");
    // Forked, with a real execMs from the child, not zero; ms (the caller's clock) is never less than execMs.
    expect(result.observed.forked).toBe(true);
    expect(result.observed.execMs).toBeGreaterThan(0);
    expect(result.observed.ms).toBeGreaterThanOrEqual(result.observed.execMs);
    expect(result.failedExecMs).toBeGreaterThan(0);
    // Rejection matches execFile's shape: `stderr` feeds gitFailureReason, `code` feeds the ENOENT fallback.
    expect(result.failure.code).toBe(128);
    expect(result.failure.stderr).toMatch(/fatal/);
    expect(result.failure.message).toBe("string");
});

// A commit or stage run (cancellableGit) is pressed by a person and waited on; forked from the daemon itself, each of
// its gits paid the daemon's page-table copy (~15 ms at 700 MB against ~2 ms from the child). It forks from the child
// and the child kills for it, the stop still answered as execFile's AbortError.
test.skipIf(!dist.runs)(dist.title("cancellableGit forks from the resident child and still kills on abort"), async () => {
    const dir = await tempRepo();
    const probe = `
        const { cancellableGit } = await import(${JSON.stringify(built.href)});
        const dir = ${JSON.stringify(dir)};
        const stop = new AbortController();
        const git = cancellableGit(stop.signal);
        // git's own parent, read by the shell git starts for the alias: the forker, or this process.
        const parent = (await git(dir, ["-c", "alias.parent=!awk '{print $4}' /proc/$PPID/stat", "parent"])).stdout.trim();
        const hung = git(dir, ["hash-object", "--stdin"]);
        setTimeout(() => stop.abort(), 50);
        // Settled at all means killed: nothing ever closes the stdin it waits on.
        let stopped;
        try {
            await hung;
        } catch (error) {
            stopped = { name: error.name, code: error.code };
        }
        let refused;
        try {
            await git(dir, ["status"]);
        } catch (error) {
            refused = error.name;
        }
        process.stdout.write(JSON.stringify({ pid: process.pid, parent: Number(parent), stopped, refused }));
    `;
    const { stdout } = await exec("node", ["--input-type=module", "-e", probe]);
    // SAFETY: the probe above writes exactly this one JSON object and nothing else to stdout.
    const result = JSON.parse(stdout) as { pid: number; parent: number; stopped: { name: string; code: string }; refused: string };
    if (process.platform === "linux") {
        expect(result.parent).toBeGreaterThan(0);
        expect(result.parent).not.toBe(result.pid);
    }
    expect(result.stopped).toEqual({ name: "AbortError", code: "ABORT_ERR" });
    expect(result.refused).toBe("AbortError");
});

// A tmux poll or a status probe from the daemon must fork from the resident child as git does, carrying its directory,
// environment and time limit, or the daemon's own page tables are copied on every call.
test.skipIf(!dist.runs)(dist.title("forkedExec runs any command from the forker, with its directory, env and time limit"), async () => {
    const dir = await tempRepo();
    const probe = `
        const { forkedExec } = await import(${JSON.stringify(built.href)});
        const ran = await forkedExec("sh", ["-c", 'echo "$PPID $(pwd -P) $PROBE"'], { cwd: ${JSON.stringify(dir)}, env: { PROBE: "carried" } });
        const from = Date.now();
        let limited = false;
        try {
            await forkedExec("sleep", ["5"], { timeout: 100 });
        } catch {
            limited = true;
        }
        process.stdout.write(JSON.stringify({ pid: process.pid, ran: ran.stdout.trim(), limited, limitedMs: Date.now() - from }));
    `;
    const { stdout } = await exec("node", ["--input-type=module", "-e", probe]);
    const result = JSON.parse(stdout) as { pid: number; ran: string; limited: boolean; limitedMs: number };
    const [parent, cwd, carried] = result.ran.split(" ");
    // The command's parent is the forker, never the process that asked.
    expect(Number(parent)).not.toBe(result.pid);
    expect(cwd).toBe((await exec("sh", ["-c", "pwd -P"], { cwd: dir })).stdout.trim());
    expect(carried).toBe("carried");
    expect(result.limited).toBe(true);
    expect(result.limitedMs).toBeLessThan(3000);
});

// The sandbox daemon hands its ssh agent socket to the commands it runs itself (main.ts) and never to process.env, which
// every other child of the daemon would inherit: a fetch from the editor signs, an extension backend does not.
test("setRunnerEnv reaches every command the runner starts, under a call's own env and never into process.env", async () => {
    const dir = await tempRepo();
    const inherited = process.env["SSH_AUTH_SOCK"];
    setRunnerEnv({ SSH_AUTH_SOCK: "/run/intentic/ssh/owner.sock", RUNNER_PROBE: "runner" });
    try {
        const plain = await forkedExec("sh", ["-c", 'echo "$SSH_AUTH_SOCK $RUNNER_PROBE"']);
        const overridden = await forkedExec("sh", ["-c", 'echo "$RUNNER_PROBE"'], { env: { RUNNER_PROBE: "call" } });
        const git = await defaultGit(dir, ["-c", "alias.sock=!echo $SSH_AUTH_SOCK", "sock"]);
        expect(plain.stdout.trim()).toBe("/run/intentic/ssh/owner.sock runner");
        expect(overridden.stdout.trim()).toBe("call");
        expect(git.stdout.trim()).toBe("/run/intentic/ssh/owner.sock");
        expect(process.env["SSH_AUTH_SOCK"]).toBe(inherited);
        expect(process.env["RUNNER_PROBE"]).toBe(undefined);
    } finally {
        setRunnerEnv({});
    }
});

// The count by subcommand says how much git runs; a profile needs why, so each run is filed under the innermost
// labelled operation around it, across awaits, and one outside any label is still counted rather than lost.
test("each git run is counted under the operation that asked for it", async () => {
    const dir = await tempRepo();
    const before = gitRunCallers();
    const delta = (caller: string): number => (gitRunCallers()[caller] ?? 0) - (before[caller] ?? 0);
    await withGitCaller("probe.outer", async () => {
        await defaultGit(dir, ["rev-parse", "--git-dir"]);
        await new Promise((resolve) => setTimeout(resolve, 1));
        await withGitCaller("probe.inner", () => defaultGit(dir, ["status", "--porcelain"]));
        await defaultGit(dir, ["rev-parse", "--git-dir"]);
    });
    await defaultGit(dir, ["rev-parse", "--git-dir"]);
    expect(delta("probe.outer")).toBe(2);
    expect(delta("probe.inner")).toBe(1);
    expect(delta(UNLABELLED_GIT_CALLER)).toBeGreaterThanOrEqual(1);
});

// A part names what is doing the work inside the entry that started it, so a route's total still adds up: a narrower part
// replaces the one around it instead of stacking on it, a lock's tail is said once however deep, and an async
// generator's steps carry the part though its body resumes in whoever calls next().
test("a part keeps the entry around it, replaces the part before it, and follows a generator's steps", async () => {
    const dir = await tempRepo();
    const before = gitRunCallers();
    const delta = (caller: string): number => (gitRunCallers()[caller] ?? 0) - (before[caller] ?? 0);
    async function* steps(): AsyncGenerator<number, string> {
        await defaultGit(dir, ["rev-parse", "--git-dir"]);
        yield 1;
        await defaultGit(dir, ["rev-parse", "--git-dir"]);
        return "done";
    }
    await withGitCaller("http probe.route", async () => {
        await withGitCallerPart("probe.turn", async () => {
            await defaultGit(dir, ["rev-parse", "--git-dir"]);
            await withGitCallerPart("probe.hook", () => defaultGit(dir, ["status", "--porcelain"]));
            await withGitCaller(gitCallerWith(gitCallerWith("probe.held", "lock"), "lock"), () => defaultGit(dir, ["rev-parse", "--git-dir"]));
        });
        const yielded: number[] = [];
        const wrapped = inGitCallerPart("probe.steps", steps());
        let step = await wrapped.next();
        while (step.done !== true) {
            yielded.push(step.value);
            step = await wrapped.next();
        }
        expect([yielded, step.value]).toEqual([[1], "done"]);
    });
    await withGitCallerPart("probe.orphan", () => defaultGit(dir, ["rev-parse", "--git-dir"]));
    expect(delta("http probe.route › probe.turn")).toBe(1);
    expect(delta("http probe.route › probe.hook")).toBe(1);
    expect(delta("probe.held › lock")).toBe(1);
    expect(delta("http probe.route › probe.steps")).toBe(2);
    expect(delta(`${UNLABELLED_GIT_CALLER} › probe.orphan`)).toBe(1);
});
