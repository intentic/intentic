import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { packageRoot } from "@intentic/constants/node";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { type CommandBounds, withCommandBounds } from "./limits.js";
import {
    cancellableGit,
    defaultGit,
    forkedExec,
    gitCallerWith,
    gitRunCallers,
    gitSpawnStats,
    idleGit,
    politeGit,
    RUN_REPO_HOOKS,
    setRunnerEnv,
    settleIndex,
    inGitCallerPart,
    narratedGit,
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
    // `hash-object --stdin` waits on a stdin nobody closes: a git that only a kill ends, so settling at all is the proof.
    const hung = cancellableGit(stop.signal)(dir, ["hash-object", "--stdin"]);
    setTimeout(() => stop.abort(), 50);
    await expect(hung).rejects.toMatchObject({ name: "AbortError" });
    await expect(cancellableGit(stop.signal)(dir, ["status"])).rejects.toMatchObject({ name: "AbortError" });
});

// A boot step past its deadline: its git ends, it starts no more, and what it armed for later is not held to it.
test("work bounded by a signal ends its git and starts no more, until the bound is lifted", async () => {
    const dir = await tempRepo();
    const stop = new AbortController();
    let bounds: CommandBounds | undefined = { signal: stop.signal };
    await withCommandBounds(
        () => bounds,
        async () => {
            setTimeout(() => stop.abort(), 50);
            const ended = await Promise.allSettled([defaultGit(dir, ["hash-object", "--stdin"]), forkedExec("sleep", ["60"])]);
            expect(ended.map((run) => run.status === "rejected" && (run.reason as Error).name)).toEqual(["AbortError", "AbortError"]);
            await expect(defaultGit(dir, ["status"])).rejects.toMatchObject({ name: "AbortError" });
            bounds = undefined;
            expect((await defaultGit(dir, ["rev-parse", "--is-inside-work-tree"])).stdout.trim()).toBe("true");
        },
    );
});

test("a git past its limit fails naming itself, and one that has no limit is not given one", async () => {
    const dir = await tempRepo();
    await withCommandBounds(
        () => ({ limitMs: 150 }),
        async () => {
            await expect(defaultGit(dir, ["hash-object", "--stdin"])).rejects.toMatchObject({
                code: "ETIMEDOUT",
                message: expect.stringMatching(/^git hash-object --stdin was still running after \d+ s and was stopped$/u),
            });
            await exec("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "first"]);
            await defaultGit(dir, ["fetch", "-q", "--upload-pack=sleep 0.5; git-upload-pack", dir, "HEAD"]);
        },
    );
});

// What git sees of the locale, printed by a shell alias git runs with its own environment.
const LOCALE_PROBE = ["-c", 'alias.locale=!printf "%s|%s|%s" "${LC_MESSAGES-unset}" "${LC_ALL-unset}" "${LANGUAGE-unset}"', "locale"];

// A git whose words are read only when it is over says nothing of a download that takes minutes.
test("narratedGit hears what git says while it runs, and fails and answers like any other", async () => {
    const dir = await tempRepo();
    await exec("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "first"], { cwd: dir });
    const heard: string[] = [];
    const git = narratedGit((chunk) => void heard.push(chunk));
    const copy = join(await mkdtemp(join(tmpdir(), "intentic-narrated-")), "copy");
    tempDirs.push(join(copy, ".."));
    const cloned = await git(dir, ["clone", "--progress", "--no-local", dir, copy]);
    expect(heard.join("")).toContain("Receiving objects: 100%");
    expect(cloned.stderr).toContain("Receiving objects: 100%");
    await expect(git(dir, ["rev-parse", "--verify", "no-such-ref"])).rejects.toThrow("no-such-ref");
});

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

test("agent-side git is held to the bulk ceiling, and the reads a person is waiting on are never queued behind it", async () => {
    const dir = await tempRepo();
    const { bulkSlots } = gitSpawnStats();
    const inside = ["rev-parse", "--is-inside-work-tree"];
    // Several agents starting turns, then the owner's Changes panel reading: the worst case for the panel.
    const agents = Array.from({ length: bulkSlots * 4 }, () => politeGit(dir, inside));
    const panel = Array.from({ length: 8 }, () => defaultGit(dir, inside));
    // Read before any call resolves, so a slot's claim or wait is settled, not sampled mid-race.
    expect(gitSpawnStats()).toMatchObject({ activeBulk: bulkSlots, queuedBulk: bulkSlots * 3 });
    expect(new Set((await Promise.all([...agents, ...panel])).map(({ stdout }) => stdout))).toEqual(new Set(["true\n"]));
    expect(gitSpawnStats()).toMatchObject({ activeBulk: 0, queuedBulk: 0 });
});

test("git nobody waits for runs behind every other process, in no slot of the work somebody does", async () => {
    const dir = await tempRepo();
    const bulk = Array.from({ length: gitSpawnStats().bulkSlots * 2 }, () => politeGit(dir, ["rev-parse", "--is-inside-work-tree"]));
    const queued = gitSpawnStats().queuedBulk;
    const idle = idleGit(dir, ["-c", "alias.priority=!nice", "priority"]);
    expect(gitSpawnStats().queuedBulk).toBe(queued);
    expect((await idle).stdout).toBe("19\n");
    await Promise.all(bulk);
});

// A checkout whose every entry is racily clean, the state `worktree add` leaves: its index file stamped with the second
// its files were written in, so no status can trust their stat data. Answers the checkout.
const racyCheckout = async (): Promise<string> => {
    const dir = await tempRepo();
    await Promise.all(Array.from({ length: 5 }, (_, index) => writeFile(join(dir, `f${String(index)}.txt`), String(index))));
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
    const dir = await racyCheckout();
    expect(await racyEntries(dir)).toBe(5);
    expect(await settleIndex(dir)).toBe(true);
    expect(await racyEntries(dir)).toBe(0);
});

test("settleIndex runs nothing in a checkout the daemon's own git is busy in", async () => {
    const dir = await racyCheckout();
    const stop = new AbortController();
    const busy = cancellableGit(stop.signal)(dir, ["hash-object", "--stdin"]);
    expect(await settleIndex(dir)).toBe(false);
    stop.abort();
    await expect(busy).rejects.toMatchObject({ name: "AbortError" });
    expect(await racyEntries(dir)).toBe(5);
});

// Runs `script` inside the settle's own status, through a filter git reads f0.txt with.
const whileSettling = async (dir: string, script: string): Promise<void> => {
    const filter = join(dir, ".git", "filter.sh");
    await writeFile(filter, `#!/bin/sh\n${script}\ncat\n`, { mode: 0o755 });
    await exec("git", ["-C", dir, "config", "filter.probe.clean", filter]);
    await writeFile(join(dir, ".git", "info", "attributes"), "f0.txt filter=probe\n");
};

// An agent's own git shares the checkout and knows nothing of the settle, so the settle reads the tree without the lock
// a commit needs; the daemon's own git waits it out, so a multi-step command never meets the lock halfway through.
test("a settle holds no lock while it reads the tree, and the daemon's own git there waits for it", async () => {
    const dir = await racyCheckout();
    const [seen, go] = [join(dir, ".git", "seen"), join(dir, ".git", "go")];
    await whileSettling(dir, `[ -e "${dir}/.git/index.lock" ] && echo locked > "${seen}" || echo free > "${seen}"\nwhile [ ! -e "${go}" ]; do sleep 0.02; done`);
    const order: string[] = [];
    const settled = settleIndex(dir).then(() => order.push("settled"));
    await waitFor(() => expect(existsSync(seen)).toBe(true), { timeout: 4_000 });
    const read = defaultGit(dir, ["rev-parse", "--git-dir"]).then(() => order.push("read"));
    await Bun.sleep(50);
    await writeFile(go, "");
    await Promise.all([settled, read]);
    expect(await readFile(seen, "utf8")).toBe("free\n");
    expect(order).toEqual(["settled", "read"]);
});

test("settleIndex leaves an index another git holds or wrote meanwhile", async () => {
    const [heldBy, writtenBy] = await Promise.all([racyCheckout(), racyCheckout()]);
    await writeFile(join(heldBy, ".git", "index.lock"), "");
    await writeFile(join(writtenBy, "late.txt"), "staged by the agent\n");
    await whileSettling(writtenBy, `env -u GIT_INDEX_FILE git -C "${writtenBy}" add late.txt >&2`);
    expect(await Promise.all([settleIndex(heldBy), settleIndex(writtenBy)])).toEqual([false, false]);
    expect(await racyEntries(heldBy)).toBe(5);
    expect(existsSync(join(heldBy, ".git", "index.lock"))).toBe(true);
    expect((await exec("git", ["-C", writtenBy, "diff", "--cached", "--name-only"])).stdout.trim()).toBe("late.txt");
    expect((await readdir(join(writtenBy, ".git"))).filter((name) => name.startsWith("index."))).toEqual([]);
});

// The daemon's actual path, forked from a resident child, exists only in the built dist/git/runner.js. CI builds this
// package before its suite (this package's turbo.json); a checkout with no dist yet stands down.
const built = pathToFileURL(join(packageRoot(import.meta.url), "dist", "git", "runner.js"));
const dist = requires(existsSync(built), "this package's built dist/git/runner.js (pnpm --filter @intentic/base build)");
test.skipIf(!dist.runs)(dist.title("the forker passes output, env, directory, failures, a time limit and a stop through"), async () => {
    const dir = await tempRepo();
    const probe = `
        const { cancellableGit, defaultGit, forkedExec, observeGitCommands } = await import(${JSON.stringify(built.href)});
        const dir = ${JSON.stringify(dir)};
        const caught = (promise) => promise.then(() => "resolved", (error) => ({ name: error.name, code: error.code, stderr: error.stderr }));
        const seen = [];
        observeGitCommands((observation) => seen.push(observation));
        // GIT_INDEX_FILE has no command-line spelling: a forker that dropped env would stage a checkpoint into the
        // user's own index.
        const index = (await defaultGit(dir, ["rev-parse", "--git-path", "index"], { GIT_INDEX_FILE: "/tmp/probe-index" })).stdout.trim();
        const failure = await caught(defaultGit(dir, ["rev-parse", "--verify", "refs/heads/nope"]));
        const ran = (await forkedExec("sh", ["-c", 'echo "$PPID $(pwd -P) $PROBE"'], { cwd: dir, env: { PROBE: "carried" } })).stdout.trim();
        const limited = await caught(forkedExec("sleep", ["60"], { timeout: 100 }));
        const stop = new AbortController();
        const hung = caught(cancellableGit(stop.signal)(dir, ["hash-object", "--stdin"]));
        setTimeout(() => stop.abort(), 50);
        const stopped = await hung;
        const refused = await caught(cancellableGit(stop.signal)(dir, ["status"]));
        process.stdout.write(JSON.stringify({ pid: process.pid, index, failure, ran, limited: limited !== "resolved", stopped, refused: refused.name, seen }));
    `;
    // Named, not process.execPath: dist is the daemon's node artifact, and this suite's own runtime is bun.
    const { stdout } = await exec("node", ["--input-type=module", "-e", probe]);
    const result = JSON.parse(stdout);
    expect(result.index).toBe("/tmp/probe-index");
    // execFile's own rejection shape: callers classify by \`stderr\` and \`code\`.
    expect(result.failure).toMatchObject({ code: 128, stderr: expect.stringMatching(/fatal/) });
    const [parent, cwd, carried] = result.ran.split(" ");
    // The command's parent is the forker, never the process that asked, whose page tables would be copied per call.
    expect(Number(parent)).not.toBe(result.pid);
    expect([cwd, carried]).toEqual([await realpath(dir), "carried"]);
    expect(result.limited).toBe(true);
    expect(result.stopped).toMatchObject({ name: "AbortError", code: "ABORT_ERR" });
    expect(result.refused).toBe("AbortError");
    // Git's own clock arrives beside the caller's, a failed run's too: without it a stalled loop reads as slow git.
    for (const { forked, execMs, ms } of result.seen.slice(0, 2)) {
        expect(forked).toBe(true);
        expect(execMs).toBeGreaterThan(0);
        expect(ms).toBeGreaterThanOrEqual(execMs);
    }
});

// The sandbox daemon hands its ssh agent socket to the commands it runs itself (main.ts) and never to process.env, which
// every other child of the daemon would inherit: a fetch from the editor signs, an extension backend does not.
test("setRunnerEnv reaches every command the runner starts, under a call's own env and never into process.env", async () => {
    const dir = await tempRepo();
    const inherited = process.env["SSH_AUTH_SOCK"];
    setRunnerEnv({ SSH_AUTH_SOCK: "/run/intentic/ssh/owner.sock", RUNNER_PROBE: "runner" });
    try {
        const overridden = await forkedExec("sh", ["-c", 'echo "$RUNNER_PROBE"'], { env: { RUNNER_PROBE: "call" } });
        const git = await defaultGit(dir, ["-c", "alias.sock=!echo $SSH_AUTH_SOCK", "sock"]);
        expect(overridden.stdout.trim()).toBe("call");
        expect(git.stdout.trim()).toBe("/run/intentic/ssh/owner.sock");
        expect(process.env["SSH_AUTH_SOCK"]).toBe(inherited);
        expect(process.env["RUNNER_PROBE"]).toBe(undefined);
    } finally {
        setRunnerEnv({});
    }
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
    expect(delta("unlabelled › probe.orphan")).toBe(1);
});
