import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { defaultGit } from "@intentic/base/git";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { createApp } from "../../../app.js";
import type { CompositionCore } from "../../../composition.js";
import { gitSlice } from "../../../git/git-slice.js";
import { clientFor } from "../../../harness/route-client.testing.js";
import { services } from "../../../harness/route-services.testing.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import type { AgentsRegistry } from "../../registry/agents-registry.js";
import { createExpiryTracker } from "../../registry/expiry.js";
import { noIsolation } from "../../worktrees/isolation.testing.js";
import { createAgentWorktrees, type AgentWorktrees } from "../../worktrees/worktrees.js";
import { ensureRootRepo } from "../../../git/remote/root-repo.js";
import { createLogger } from "../../../logger.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { runtimeGeneration } from "../../../seams/runtime-feed.js";
import type { GitChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { presenceOf } from "../agent-changes.js";
import { landAgent } from "../land.js";
import { createAgentOrigins } from "../origins.js";
import { afterLand, type FixersPass, type FixersRunner, REPO_FIXERS, rederiveSettled, scheduleRederive, withoutBuilds, withRederivedRepo } from "../rederive.js";
import { syncConversation } from "../sync.js";

// A file the repository marks `merge=derived` is a function of the tree it sits in. The evidence this pins: in two weeks
// of October, 21 lands were refused on intentic's contract.lock.json alone, each a pair of conversations that had both
// moved the contract, and five of main's CI runs failed on a lock nobody had written again. Here `derived.txt` is every
// file of `src/` in name order, and the repository's own fixers (a stand-in for _tools/scripts/verify/fixers.mjs) write
// it. Two lines next to each other, so two conversations that each moved one of them cannot both apply as text. The
// land itself is a git operation only: the writers run after it, in the background (afterLand), and the tests wait for
// them with rederiveSettled, as a version commit does.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const commit = (cwd: string, message: string): Promise<string> => sh(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-am", message);
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const perf = createPerfTracker(logger);
const realGit = gitSlice.build(unstubbed<CompositionCore>("core", {})).git;

const originsOf = (entries: readonly ReturnType<typeof isolatedAgent>[]) => {
    const agents = unstubbed<AgentsRegistry>("agents", {
        ids: () => entries.map((entry) => entry.id),
        entry: (id) => entries.find((entry) => entry.id === id),
        markLandingAbsorbed: async () => {},
    });
    return createAgentOrigins({ agents, logger, expiry: createExpiryTracker(defaultGit) });
};

// What a door does once the land's lease is released, and the wait a version commit makes before it commits.
const landThenDerive = async (worktrees: AgentWorktrees, work: string, entry: Parameters<typeof landAgent>[1]) => {
    const landed = await landAgent(worktrees, entry);
    afterLand({ agentWorktrees: worktrees, logger }, entry.id, landed);
    await rederiveSettled([work]);
    return landed;
};

// Its untracked half (the dist, in intentic's) writes nothing a test reads.
const FIXERS = `import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
if (process.argv.includes("derived:untracked")) {
    console.log(JSON.stringify({ ran: [], wrote: [] }));
    process.exit(0);
}
const dir = process.argv[process.argv.indexOf("--worktree") + 1];
const src = join(dir, "src");
writeFileSync(join(dir, "derived.txt"), readdirSync(src).sort().map((name) => readFileSync(join(src, name), "utf8")).join(""));
console.log("writing derived.txt");
console.log(JSON.stringify({ ran: ["derived"], wrote: ["derived.txt"] }));
`;

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const write = async (dir: string, files: Readonly<Record<string, string>>): Promise<void> => {
    for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), text);
    }
};

const setup = async (): Promise<{ work: string; worktrees: AgentWorktrees }> => {
    const base = await mkdtemp(join(tmpdir(), "intentic-derived-"));
    tempDirs.push(base);
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = workspacePaths(work);
    await mkdir(work, { recursive: true });
    await ensureRootRepo(workspace, historyRoot);
    await write(work, {
        ".gitattributes": "/derived.txt merge=derived\n",
        "src/a.txt": "a\n",
        "src/b.txt": "b\n",
        "derived.txt": "a\nb\n",
        [REPO_FIXERS]: FIXERS,
    });
    await sh(work, "add", "-A");
    await commit(work, "baseline");
    const worktrees = createAgentWorktrees({ workspace, worktreesRoot: join(historyRoot, "worktrees"), historyRoot, isolation: noIsolation(work, historyRoot), logger, perf });
    return { work, worktrees };
};

test("two conversations that both moved a derived file land one after the other, and the tree holds what its sources make", async () => {
    const { work, worktrees } = await setup();
    const first = await worktrees.ensure("c1", []);
    const second = await worktrees.ensure("c2", []);
    // Each wrote its own copy of the derived file, as an agent running the generator to make its tests pass does.
    await write(first.cwd, { "src/a.txt": "a1\n", "derived.txt": "a1\nb\n" });
    await write(second.cwd, { "src/b.txt": "b2\n", "derived.txt": "a\nb2\n" });

    const landedFirst = await landThenDerive(worktrees, work, isolatedAgent(first.repos));
    expect(landedFirst.landed).toBe(true);
    expect(landedFirst.rederive?.map(({ repo, main }) => ({ repo, main }))).toEqual([{ repo: "root", main: work }]);
    expect(await readFile(join(work, "derived.txt"), "utf8")).toBe("a1\nb\n");

    // As text the second copy cannot apply over the first (its context line `a` is `a1` now): no land carries it.
    const landedSecond = await landThenDerive(worktrees, work, isolatedAgent(second.repos, { id: "c2" }));
    expect(landedSecond.conflicts).toBeUndefined();
    expect(landedSecond.landed).toBe(true);
    expect(await readFile(join(work, "src/b.txt"), "utf8")).toBe("b2\n");
    expect(await readFile(join(work, "derived.txt"), "utf8")).toBe("a1\nb2\n");
});

test("a branch's stale copy of a derived file never reaches the tree it lands in", async () => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    // The agent moved a source and left the derived file as it found it.
    await write(conversation.cwd, { "src/a.txt": "a1\n", "derived.txt": "left behind\n" });
    const landed = await landThenDerive(worktrees, work, isolatedAgent(conversation.repos));
    expect(landed.landed).toBe(true);
    expect(await readFile(join(work, "derived.txt"), "utf8")).toBe("a1\nb\n");
});

test("a land is a git operation: it returns with its patch in the tree and no fixer run, and the writers run after", async () => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    await write(conversation.cwd, { "src/a.txt": "a1\n" });
    const landed = await landAgent(worktrees, isolatedAgent(conversation.repos));
    expect(landed.landed).toBe(true);
    expect(await readFile(join(work, "src/a.txt"), "utf8")).toBe("a1\n");
    // Nothing derived yet: the land ran no fixer, under its locks or anywhere else.
    expect(await readFile(join(work, "derived.txt"), "utf8")).toBe("a\nb\n");
    afterLand({ agentWorktrees: worktrees, logger }, "c1", landed);
    await rederiveSettled([work]);
    expect(await readFile(join(work, "derived.txt"), "utf8")).toBe("a1\nb\n");
});

test("lands that come while the writers run are folded into one next run, under the repo lock", async () => {
    const { work, worktrees } = await setup();
    const first = await worktrees.ensure("c1", []);
    const second = await worktrees.ensure("c2", []);
    const third = await worktrees.ensure("c3", []);
    await write(first.cwd, { "src/a.txt": "a1\n" });
    await write(second.cwd, { "src/b.txt": "b2\n" });
    await write(third.cwd, { "src/c.txt": "c3\n" });
    const runs: string[][] = [];
    const locked: boolean[] = [];
    const { promise: started, resolve: start } = Promise.withResolvers<void>();
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const run = async (_dir: string, pathsFile: string, pass: FixersPass): Promise<string> => {
        // The build after them takes no lock, and is the next test's.
        if (pass === "untracked") {
            return JSON.stringify({ ran: [], wrote: [] });
        }
        runs.push((await readFile(pathsFile, "utf8")).split("\n"));
        // The first run is held, so the next two lands come while it is going.
        if (runs.length === 1) {
            start();
            await released;
        }
        // Under the repo lock: a land into the same repo cannot be writing the tree now.
        locked.push(worktrees.repoBusy("root"));
        return JSON.stringify({ ran: [], wrote: [] });
    };
    // Landed first: a land takes the repo lock a run holds, so one pressed during the held run would wait it out.
    const one = await landAgent(worktrees, isolatedAgent(first.repos));
    const two = await landAgent(worktrees, isolatedAgent(second.repos, { id: "c2" }));
    const three = await landAgent(worktrees, isolatedAgent(third.repos, { id: "c3" }));
    // Each hand-off reads its delta's paths first; the held run is released once the later two are both queued.
    let read = 0;
    const { promise: bothRead, resolve: readBoth } = Promise.withResolvers<void>();
    const git: typeof defaultGit = async (cwd, args, options) => {
        const answer = await defaultGit(cwd, args, options);
        read += 1;
        if (read === 3) {
            readBoth();
        }
        return answer;
    };
    const handOff = (id: string, outcome: typeof one): void => scheduleRederive({ agentWorktrees: worktrees, logger }, id, outcome.rederive ?? [], git, run);
    handOff("c1", one);
    await started;
    handOff("c2", two);
    handOff("c3", three);
    await bothRead;
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await rederiveSettled([work]);
    expect(runs).toEqual([["src/a.txt"], ["src/b.txt", "src/c.txt"]]);
    expect(locked).toEqual([true, true]);
});

test("the untracked writers run after the tracked ones with the repo lock released: a commit and the next tracked run go ahead, a land's writes wait", async () => {
    const { work, worktrees } = await setup();
    const first = await worktrees.ensure("c1", []);
    const second = await worktrees.ensure("c2", []);
    await write(first.cwd, { "src/a.txt": "a1\n" });
    await write(second.cwd, { "src/b.txt": "b2\n" });
    const one = await landAgent(worktrees, isolatedAgent(first.repos));
    const two = await landAgent(worktrees, isolatedAgent(second.repos, { id: "c2" }));
    const passes: string[] = [];
    const { promise: building, resolve: buildStarted } = Promise.withResolvers<void>();
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const run: FixersRunner = async (_dir, pathsFile, pass) => {
        passes.push(`${pass} ${await readFile(pathsFile, "utf8")} ${worktrees.repoBusy("root") ? "locked" : "unlocked"}`);
        // The first build is held, so what comes after it comes while it runs.
        if (passes.length === 2) {
            buildStarted();
            await held;
        }
        return JSON.stringify({ ran: [], wrote: [] });
    };
    const handOff = (id: string, outcome: Awaited<ReturnType<typeof landAgent>>): void =>
        scheduleRederive({ agentWorktrees: worktrees, logger }, id, outcome.rederive ?? [], defaultGit, run);
    handOff("c1", one);
    // What a Stage or a Commit waits for is over once the tracked writers are, the build still going, and the lock is free.
    await rederiveSettled([work]);
    await building;
    expect(await worktrees.withRepoLock("root", async () => "committed")).toBe("committed");
    // A later land's tracked writers run beside the build, and are waited for without it.
    handOff("c2", two);
    await rederiveSettled([work]);
    expect(passes).toEqual(["tracked src/a.txt locked", "untracked src/a.txt unlocked", "tracked src/b.txt locked"]);
    // A land's writes, though, wait the build out: it may be compiling the very source they would change.
    let wrote = false;
    const writing = withoutBuilds([work], async () => {
        wrote = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(wrote).toBe(false);
    release();
    await writing;
    expect(wrote).toBe(true);
    await waitFor(() => expect(passes).toEqual([...passes.slice(0, 3), "untracked src/b.txt unlocked"]), SETTLES);
});

test("a checkout whose fixers know no halves still has its derived files written, every writer under the lock", async () => {
    const { work, worktrees } = await setup();
    // What fixers.mjs said to an --only it did not take, before the halves.
    await write(work, {
        [REPO_FIXERS]: `const only = process.argv[process.argv.indexOf("--only") + 1];
if (only !== "derived") {
    process.stderr.write("fixers: --only takes \\"derived\\" or \\"format\\", not " + only + "\\n");
    process.exit(2);
}
${FIXERS}`,
    });
    const conversation = await worktrees.ensure("c1", []);
    await write(conversation.cwd, { "src/a.txt": "a1\n" });
    const landed = await landThenDerive(worktrees, work, isolatedAgent(conversation.repos));
    expect(landed.landed).toBe(true);
    expect(await readFile(join(work, "derived.txt"), "utf8")).toBe("a1\nb\n");
});

test("a derived path reads as landed, and while it differs from HEAD it is the newest landing's alone", async () => {
    const { work, worktrees } = await setup();
    const first = await worktrees.ensure("c1", []);
    await write(first.cwd, { "src/a.txt": "a1\n", "derived.txt": "mine\n" });
    const landedFirst = await landThenDerive(worktrees, work, isolatedAgent(first.repos));
    const second = await worktrees.ensure("c2", []);
    await write(second.cwd, { "src/b.txt": "b2\n" });
    const landedSecond = await landThenDerive(worktrees, work, isolatedAgent(second.repos, { id: "c2" }));

    // The branch's own copy differs from the tree's, and still counts as in it: the tree wrote its own.
    const tip = await sh(first.cwd, "rev-parse", "HEAD");
    const presence = await presenceOf(work, first.cwd, tip, ["derived.txt", "src/a.txt"]);
    expect([...presence.inWorkspace].toSorted()).toEqual(["derived.txt", "src/a.txt"]);

    const entries = [isolatedAgent(landedFirst.repos), isolatedAgent(landedSecond.repos, { id: "c2" })];
    const origins = originsOf(entries);
    // The next commit of landed work carries it, from the sources it was written from.
    expect(await origins.forRepo("root", work)).toEqual({ "src/a.txt": ["c1"], "src/b.txt": ["c2"], "derived.txt": ["c2"] });
});

test("a scan before background generation never hides its later writes or keeps a reverted output attributed", async () => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    await write(conversation.cwd, { "src/a.txt": "a1\n" });
    const landed = await landAgent(worktrees, isolatedAgent(conversation.repos));
    const origins = originsOf([isolatedAgent(landed.repos)]);
    const before = await origins.forRepo("root", work);
    expect(before).toEqual({ "src/a.txt": ["c1"] });

    afterLand({ agentWorktrees: worktrees, logger }, "c1", landed);
    await rederiveSettled([work]);
    expect(await origins.forRepo("root", work)).toEqual({ "src/a.txt": ["c1"], "derived.txt": ["c1"] });
    // Source claims may be cached; the mutable generated output must be read again, without mutating prior answers.
    expect(before).toEqual({ "src/a.txt": ["c1"] });
    await write(work, { "derived.txt": "a\nb\n" });
    expect(await origins.forRepo("root", work)).toEqual({ "src/a.txt": ["c1"] });
});

// A writer's first output is a file HEAD does not have, which `git diff HEAD` never lists: intentic's state-defaults.json
// (2026-12) sat untracked after its land, in no landing's group, and the land's commit went without it.
test("a derived file the writers create for the first time is the landing's, and its commit carries it", async () => {
    const { work, worktrees } = await setup();
    await sh(work, "rm", "-q", "derived.txt");
    await commit(work, "before the writer existed");
    const conversation = await worktrees.ensure("c1", []);
    await write(conversation.cwd, { "src/a.txt": "a1\n" });
    const landed = await landThenDerive(worktrees, work, isolatedAgent(conversation.repos));
    expect(await sh(work, "status", "--porcelain", "--", "derived.txt")).toBe("?? derived.txt");

    const origins = originsOf([isolatedAgent(landed.repos)]);
    expect(await origins.forRepo("root", work)).toEqual({ "src/a.txt": ["c1"], "derived.txt": ["c1"] });
    const client = clientFor(createApp(services({ workspace: workspacePaths(work), git: realGit, agentWorktrees: worktrees, agentOrigins: origins })));
    expect(await client.git.commit({ repo: "root", stage: { scope: { origin: "c1" } }, message: "fix: landed sources" })).toMatchObject({ committed: true });
    expect(await sh(work, "show", "--format=", "--name-only", "HEAD")).toBe("derived.txt\nsrc/a.txt");
    expect(await sh(work, "status", "--porcelain")).toBe("");
});

test("staging releases the lock and waits again when a land queues generation while it was acquiring the lock", async () => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    await write(conversation.cwd, { "src/a.txt": "a1\n" });
    const landed = await landAgent(worktrees, isolatedAgent(conversation.repos));
    let attempts = 0;
    const result = await withRederivedRepo(work, (run) => {
        attempts += 1;
        if (attempts === 1) {
            afterLand({ agentWorktrees: worktrees, logger }, "c1", landed);
        }
        return worktrees.withRepoLock("root", run);
    }, async () => {
        expect(worktrees.repoBusy("root")).toBe(true);
        return readFile(join(work, "derived.txt"), "utf8");
    });
    expect(attempts).toBe(2);
    expect(result).toBe("a1\nb\n");
});

// What the Changes panel lists in the root repository.
const unstagedPaths = (changes: GitChanges): string[] => changes.repos.flatMap((repo) => repo.unstaged.map((change) => change.path)).toSorted();

test("Changes names a repository while its tracked writers are queued or running, and the read after they end lists what they wrote", async () => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    await write(conversation.cwd, { "src/a.txt": "a1\n" });
    const landed = await landAgent(worktrees, isolatedAgent(conversation.repos));
    const origins = originsOf([isolatedAgent(landed.repos)]);
    const client = clientFor(createApp(services({ workspace: workspacePaths(work), git: realGit, agentWorktrees: worktrees, agentOrigins: origins })));
    expect((await client.git.changes()).deriving).toBeUndefined();

    const held = Promise.withResolvers<void>();
    const run: FixersRunner = async (dir, _pathsFile, pass) => {
        if (pass === "tracked") {
            await held.promise;
            await writeFile(join(dir, "derived.txt"), "a1\nb\n");
        }
        return JSON.stringify({ ran: [], wrote: [] });
    };
    const announced = runtimeGeneration("landings");
    scheduleRederive({ agentWorktrees: worktrees, logger }, "c1", landed.rederive ?? [], defaultGit, run);
    // Open editors hear the start on the feed that refreshes their Changes list, with no poll.
    expect(runtimeGeneration("landings")).toBe(announced + 1);
    const during = await client.git.changes();
    expect(during.deriving).toEqual(["root"]);
    expect(unstagedPaths(during)).toEqual(["src/a.txt"]);

    held.resolve();
    await rederiveSettled([work]);
    expect(runtimeGeneration("landings")).toBe(announced + 2);
    // Read well inside the window a scan is reused for: the one taken while the writers ran must not answer it.
    const after = await client.git.changes();
    expect(after.deriving).toBeUndefined();
    expect(unstagedPaths(after)).toEqual(["derived.txt", "src/a.txt"]);
});

test("a land announced to a recently read Changes list starts its scan at once, and the read that follows joins it", async () => {
    const { work, worktrees } = await setup();
    const scans: number[] = [];
    const watched = { ...perf, record: (...args: Parameters<typeof perf.record>) => {
        if (args[0] === "git.scan") {
            scans.push(Number(args[2]["coalesced"]));
        }
        perf.record(...args);
    } };
    const routed = services({ workspace: workspacePaths(work), git: realGit, agentWorktrees: worktrees, agentOrigins: originsOf([]), perf: watched });
    const client = clientFor(createApp(routed));
    const announce = (): void => routed.events.publish("workspace", { event: "agent.landed", agentId: "c1", branch: "agent/c1", outcome: "landed", repos: [] });
    // Nobody has read the list yet: a land starts no speculative scan.
    announce();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(scans).toEqual([]);

    await client.git.changes();
    expect(scans).toEqual([1]);
    announce();
    await client.git.changes();
    // One scan for the land, shared by the read that followed it, not a second scan of its own.
    expect(scans).toEqual([1, 2]);
});

test("a land's writes start a scan of a recently read list before the land is announced, and nobody else's do", async () => {
    const { work, worktrees } = await setup();
    let taken = 0;
    const watched = { ...perf, record: (...args: Parameters<typeof perf.record>) => {
        taken += args[0] === "git.scan" ? 1 : 0;
        perf.record(...args);
    } };
    const routed = services({ workspace: workspacePaths(work), git: realGit, agentWorktrees: worktrees, agentOrigins: originsOf([]), perf: watched });
    const client = clientFor(createApp(routed));
    routed.events.publish("tree.written", { conversationId: "c1" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(taken).toBe(0);

    await client.git.changes();
    routed.events.publish("tree.written", { conversationId: "c1" });
    await waitFor(() => expect(taken).toBe(2), SETTLES);
});

test.each(["scope", "commit", "stage-run", "commit-run"] as const)("%s includes background outputs with landed work and preserves unrelated staging", async (mode) => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    await write(conversation.cwd, { "src/a.txt": "a1\n" });
    const landed = await landAgent(worktrees, isolatedAgent(conversation.repos));
    const origins = originsOf([isolatedAgent(landed.repos)]);
    expect(await origins.forRepo("root", work)).toEqual({ "src/a.txt": ["c1"] });
    // A staged snapshot with a later worktree edit must survive staging the agent's work.
    await write(work, { "owner.txt": "staged\n" });
    await sh(work, "add", "owner.txt");
    await write(work, { "owner.txt": "unstaged\n", "unrelated.txt": "leave me\n" });

    const handOff = Promise.withResolvers<void>();
    scheduleRederive({ agentWorktrees: worktrees, logger }, "c1", landed.rederive ?? [], async (cwd, args, options) => {
        await handOff.promise;
        return defaultGit(cwd, args, options);
    });
    const client = clientFor(createApp(services({ workspace: workspacePaths(work), git: realGit, agentWorktrees: worktrees, agentOrigins: origins })));
    const scope = { origin: "c1" };
    const message = "fix: landed sources";
    // The writer has not even taken its lock yet. Start the user operation before allowing the hand-off through.
    const operation = mode === "scope" ? client.git.stage({ repo: "root", scope })
        : mode === "commit" ? client.git.commit({ repo: "root", stage: { scope }, message })
        : mode === "stage-run" ? client.git.indexRunStart({ repo: "root", op: "stage", target: { scope } })
        : client.git.indexRunStart({ repo: "root", op: "commit", target: { scope }, message });
    try {
        if (mode === "stage-run" || mode === "commit-run") {
            await operation;
            expect((await client.git.indexRunState({ repo: "root" })).phase).toBe("waiting");
        }
    } finally {
        handOff.resolve();
    }
    await operation;
    if (mode === "stage-run" || mode === "commit-run") {
        await waitFor(async () => expect((await client.git.indexRunState({ repo: "root" })).status).toBe("passed"), SETTLES);
        expect((await client.git.indexRunState({ repo: "root" })).files).toEqual({ total: 2, done: 2 });
    }
    if (mode !== "commit" && mode !== "commit-run") {
        expect(await sh(work, "diff", "--cached", "--name-only")).toBe("derived.txt\nowner.txt\nsrc/a.txt");
        expect(await client.git.commit({ repo: "root", message })).toMatchObject({ committed: true });
    }
    expect(await sh(work, "show", "--format=", "--name-only", "HEAD")).toBe("derived.txt\nowner.txt\nsrc/a.txt");
    expect(await sh(work, "show", "HEAD:derived.txt")).toBe("a1\nb");
    expect(await sh(work, "show", "HEAD:owner.txt")).toBe("staged");
    expect(await sh(work, "status", "--porcelain")).toBe("M owner.txt\n?? unrelated.txt");
});

// A chip pressed right after a land waited out the writers, 4 to 7 s of the owner's presses on 2026-12-22, though a
// writer never touches the index and a chip never touches a file. Held here until told to go, so the staging can only
// answer by not waiting for them.
const whileDeriving = async () => {
    const { work, worktrees } = await setup();
    const conversation = await worktrees.ensure("c1", []);
    await write(conversation.cwd, { "src/a.txt": "a1\n" });
    const landed = await landAgent(worktrees, isolatedAgent(conversation.repos));
    const origins = originsOf([isolatedAgent(landed.repos)]);
    const client = clientFor(createApp(services({ workspace: workspacePaths(work), git: realGit, agentWorktrees: worktrees, agentOrigins: origins })));
    const { promise: begun, resolve: begin } = Promise.withResolvers<void>();
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    scheduleRederive({ agentWorktrees: worktrees, logger }, "c1", landed.rederive ?? [], defaultGit, async (dir, _pathsFile, pass) => {
        if (pass === "tracked") {
            begin();
            await held;
            await writeFile(join(dir, "derived.txt"), "a1\nb\n");
            return JSON.stringify({ ran: ["derived"], wrote: ["derived.txt"] });
        }
        return JSON.stringify({ ran: [], wrote: [] });
    });
    await begun;
    const staged = (): Promise<string> => sh(work, "diff", "--cached", "--name-only");
    return { work, client, staged, release };
};

test.each(["chip", "paths"] as const)("staging by %s goes ahead of the writers, and a commit after it still carries what they wrote", async (by) => {
    const { work, client, staged, release } = await whileDeriving();
    await client.git.stage(by === "chip" ? { repo: "root", chip: "c1" } : { repo: "root", paths: ["src/a.txt"] });
    expect(await staged()).toBe("src/a.txt");
    // The commit does wait: what it records has to include what the sources make.
    const committing = client.git.commit({ repo: "root", message: "fix: landed sources" });
    release();
    expect(await committing).toMatchObject({ committed: true });
    // A chip stands for its landing, whose derived file it takes; a file staged by hand stands for itself.
    expect(await sh(work, "show", "--format=", "--name-only", "HEAD")).toBe(by === "chip" ? "derived.txt\nsrc/a.txt" : "src/a.txt");
});

test("a derived file staged by hand while the writers run is staged again as they leave it", async () => {
    const { work, client, release } = await whileDeriving();
    await write(work, { "derived.txt": "half\n" });
    await client.git.stage({ repo: "root", paths: ["derived.txt"] });
    release();
    await rederiveSettled([work]);
    expect(await sh(work, "show", ":derived.txt")).toBe("a1\nb");
});

test("a chip cleared while the writers run takes nothing they write, and one lit then clears whole", async () => {
    const cleared = await whileDeriving();
    await cleared.client.git.stage({ repo: "root", chip: "c1" });
    await cleared.client.git.unstage({ repo: "root", chip: "c1" });
    cleared.release();
    await rederiveSettled([cleared.work]);
    expect(await cleared.staged()).toBe("");

    const kept = await whileDeriving();
    await kept.client.git.stage({ repo: "root", chip: "c1" });
    kept.release();
    await rederiveSettled([kept.work]);
    expect(await kept.staged()).toBe("derived.txt\nsrc/a.txt");
    await kept.client.git.unstage({ repo: "root", chip: "c1" });
    expect(await kept.staged()).toBe("");
});

test("with the repository's merge driver armed, a sync onto a main that moved the derived file does not stop on it", async () => {
    const { work, worktrees } = await setup();
    // What _tools/scripts/ci/githooks.mjs configures on install.
    await sh(work, "config", "merge.derived.driver", "true");
    const conversation = await worktrees.ensure("c1", []);
    await write(conversation.cwd, { "src/a.txt": "a1\n", "derived.txt": "a1\nb\n" });
    await sh(conversation.cwd, "add", "-A");
    await commit(conversation.cwd, "a1");
    await write(work, { "src/b.txt": "b2\n", "derived.txt": "a\nb2\n" });
    await commit(work, "b2");

    const [synced] = await syncConversation(worktrees, "c1", conversation.repos, "a1");
    expect(synced?.blocked).toBeUndefined();
    expect(await readFile(join(conversation.cwd, "src/b.txt"), "utf8")).toBe("b2\n");
    expect(await readFile(join(conversation.cwd, "src/a.txt"), "utf8")).toBe("a1\n");
});
