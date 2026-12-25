import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit } from "@intentic/base/git";
import type { GitChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { createApp } from "../../../app.js";
import type { CompositionCore } from "../../../composition.js";
import { gitSlice } from "../../../git/git-slice.js";
import { clientFor } from "../../../harness/route-client.testing.js";
import { services } from "../../../harness/route-services.testing.js";
import { runtimeGeneration } from "../../../seams/runtime-feed.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import type { AgentsRegistry } from "../../registry/agents-registry.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { createExpiryTracker } from "../../registry/expiry.js";
import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import { presenceOf } from "../agent-changes.js";
import { landAgent } from "../land.js";
import { createAgentOrigins } from "../origins.js";
import { afterLand, type FixersRunner, REPO_FIXERS, rederiveSettled, scheduleRederive, withoutBuilds, withRederivedRepo } from "../rederive.js";
import { commitAll, type Files, headOf, landWorkspace, logger, read, sh, write } from "./land-workspace.testing.js";

// A file the repository marks `merge=derived` is a function of the tree it sits in. The evidence this pins: in two weeks
// of October, 21 lands were refused on intentic's contract.lock.json alone, each a pair of conversations that had both
// moved the contract, and five of main's CI runs failed on a lock nobody had written again. Here `derived.txt` is every
// file of `src/` in name order, and the repository's own fixers (a stand-in for _tools/scripts/verify/fixers.mjs) write
// it. Two lines next to each other, so two conversations that each moved one of them cannot both apply as text. The
// land itself is a git operation only: the writers run after it, in the background (afterLand), and the tests wait for
// them with rederiveSettled, as a version commit does.

const realGit = gitSlice.build(unstubbed<CompositionCore>("core", {})).git;

const originsOf = (entries: readonly IsolatedAgent[]) => {
    const agents = unstubbed<AgentsRegistry>("agents", {
        ids: () => entries.map((entry) => entry.id),
        entry: (id) => entries.find((entry) => entry.id === id),
        markLandingAbsorbed: async () => {},
    });
    return createAgentOrigins({ agents, logger, expiry: createExpiryTracker(defaultGit) });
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

const setup = (files: Files = {}) =>
    landWorkspace({ ".gitattributes": "/derived.txt merge=derived\n", "src/a.txt": "a\n", "src/b.txt": "b\n", "derived.txt": "a\nb\n", [REPO_FIXERS]: FIXERS, ...files });

// One conversation's work landed, its derived files not written yet: what the land answered, and its record after it.
const landed = async (worktrees: AgentWorktrees, id: string, files: Files) => {
    const { cwd, repos } = await worktrees.ensure(id, []);
    await write(cwd, files);
    const outcome = await landAgent(worktrees, isolatedAgent(repos, { id }));
    expect({ landed: outcome.landed, conflicts: outcome.conflicts }).toEqual({ landed: true, conflicts: undefined });
    return { cwd, outcome, entry: isolatedAgent(outcome.repos, { id }) };
};
type Landed = Awaited<ReturnType<typeof landed>>;

// What a door does once the land's lease is released, and the wait a version commit makes before it commits.
const derive = async (worktrees: AgentWorktrees, work: string, { entry, outcome }: Landed): Promise<void> => {
    afterLand({ agentWorktrees: worktrees, logger }, entry.id, outcome);
    await rederiveSettled([work]);
};
const handOff = (worktrees: AgentWorktrees, { entry, outcome }: Landed, run: FixersRunner, git = defaultGit): void =>
    scheduleRederive({ agentWorktrees: worktrees, logger }, entry.id, outcome.rederive ?? [], git, run);
const NOTHING = JSON.stringify({ ran: [], wrote: [] });

const clientOver = (work: string, worktrees: AgentWorktrees, entries: readonly IsolatedAgent[]) =>
    clientFor(createApp(services({ workspace: workspacePaths(work), git: realGit, agentWorktrees: worktrees, agentOrigins: originsOf(entries) })));

test("two conversations that both moved a derived file land one after the other, and the writers make it from what landed", async () => {
    const { work, worktrees } = await setup();
    const first = await landed(worktrees, "c1", { "src/a.txt": "a1\n", "derived.txt": "left behind\n" });
    // The land carried neither the branch's stale copy nor a fixer run under its locks.
    expect(await read(work, "derived.txt")).toBe("a\nb\n");
    await derive(worktrees, work, first);
    expect(await read(work, "derived.txt")).toBe("a1\nb\n");

    // As text the second copy cannot apply over the first (its context line `a` is `a1` now): no land carries it.
    await derive(worktrees, work, await landed(worktrees, "c2", { "src/b.txt": "b2\n", "derived.txt": "a\nb2\n" }));
    expect(await read(work, "derived.txt")).toBe("a1\nb2\n");
});

test("lands that come while the writers run are folded into one next run, under the repo lock", async () => {
    const { work, worktrees } = await setup();
    // Landed first: a land takes the repo lock a run holds, so one pressed during the held run would wait it out.
    const one = await landed(worktrees, "c1", { "src/a.txt": "a1\n" });
    const two = await landed(worktrees, "c2", { "src/b.txt": "b2\n" });
    const three = await landed(worktrees, "c3", { "src/c.txt": "c3\n" });
    const runs: string[] = [];
    const started = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const run: FixersRunner = async (_dir, pathsFile, pass) => {
        if (pass === "tracked") {
            const paths = (await readFile(pathsFile, "utf8")).replaceAll("\n", " ");
            // The first run is held, so the next two lands come while it is going.
            started.resolve();
            await released.promise;
            runs.push(`${paths} ${worktrees.repoBusy("root") ? "locked" : "unlocked"}`);
        }
        return NOTHING;
    };
    // Each hand-off reads its delta's paths first; the held run is released once the later two are both queued.
    const reads: Promise<unknown>[] = [];
    const git: typeof defaultGit = (cwd, args, options) => {
        const answer = defaultGit(cwd, args, options);
        reads.push(answer);
        return answer;
    };
    handOff(worktrees, one, run, git);
    await started.promise;
    handOff(worktrees, two, run, git);
    handOff(worktrees, three, run, git);
    await Promise.all(reads);
    await new Promise(setImmediate);
    released.resolve();
    await rederiveSettled([work]);
    expect(runs).toEqual(["src/a.txt locked", "src/b.txt src/c.txt locked"]);
});

test("the untracked writers run with the repo lock released: a commit and the next tracked run go ahead, a land's writes wait", async () => {
    const { work, worktrees } = await setup();
    const one = await landed(worktrees, "c1", { "src/a.txt": "a1\n" });
    const two = await landed(worktrees, "c2", { "src/b.txt": "b2\n" });
    const passes: string[] = [];
    const building = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const run: FixersRunner = async (_dir, pathsFile, pass) => {
        passes.push(`${pass} ${await readFile(pathsFile, "utf8")} ${worktrees.repoBusy("root") ? "locked" : "unlocked"}`);
        // The first build is held, so what comes after it comes while it runs.
        if (pass === "untracked") {
            building.resolve();
            await held.promise;
        }
        return NOTHING;
    };
    handOff(worktrees, one, run);
    // What a Stage or a Commit waits for is over once the tracked writers are, the build still going, and the lock is free.
    await rederiveSettled([work]);
    await building.promise;
    expect(await worktrees.withRepoLock("root", async () => "committed")).toBe("committed");
    // A later land's tracked writers run beside the build, and are waited for without it.
    handOff(worktrees, two, run);
    await rederiveSettled([work]);
    // A land's writes, though, wait the build out: it may be compiling the very source they would change.
    const writing = withoutBuilds([work], async () => void passes.push("a land writes"));
    await new Promise(setImmediate);
    passes.push("the build ends");
    held.resolve();
    await writing;
    await waitFor(() => expect(passes).toHaveLength(6), SETTLES);
    expect(passes.slice(0, 4)).toEqual(["tracked src/a.txt locked", "untracked src/a.txt unlocked", "tracked src/b.txt locked", "the build ends"]);
    expect(passes.slice(4).toSorted()).toEqual(["a land writes", "untracked src/b.txt unlocked"]);
});

test("a checkout whose fixers know no halves still has its derived files written", async () => {
    // What fixers.mjs answered to an --only it did not take, before the halves.
    const { work, worktrees } = await setup({
        [REPO_FIXERS]: `if (process.argv[process.argv.indexOf("--only") + 1] !== "derived") process.exit(2);\n${FIXERS}`,
    });
    await derive(worktrees, work, await landed(worktrees, "c1", { "src/a.txt": "a1\n" }));
    expect(await read(work, "derived.txt")).toBe("a1\nb\n");
});

test("a derived path reads as landed, and while it differs from HEAD it is the newest landing's alone", async () => {
    const { work, worktrees } = await setup();
    const first = await landed(worktrees, "c1", { "src/a.txt": "a1\n", "derived.txt": "mine\n" });
    const second = await landed(worktrees, "c2", { "src/b.txt": "b2\n" });
    const origins = originsOf([first.entry, second.entry]);
    const before = { "src/a.txt": ["c1"], "src/b.txt": ["c2"] };
    expect(await origins.forRepo("root", work)).toEqual(before);
    await derive(worktrees, work, first);
    await derive(worktrees, work, second);

    // The branch's own copy differs from the tree's, and still counts as in it: the tree wrote its own.
    const presence = await presenceOf(work, first.cwd, await headOf(first.cwd), ["derived.txt", "src/a.txt"]);
    expect([...presence.inWorkspace].toSorted()).toEqual(["derived.txt", "src/a.txt"]);
    // Source claims may be cached; what the writers left, or an owner put back, is read again.
    expect(await origins.forRepo("root", work)).toEqual({ ...before, "derived.txt": ["c2"] });
    await write(work, { "derived.txt": "a\nb\n" });
    expect(await origins.forRepo("root", work)).toEqual(before);
});

// A writer's first output is a file HEAD does not have, which `git diff HEAD` never lists: intentic's state-defaults.json
// (2026-12) sat untracked after its land, in no landing's group, and the land's commit went without it.
test("a derived file the writers create for the first time is the landing's, and its commit carries it", async () => {
    const { work, worktrees } = await setup();
    await sh(work, "rm", "-q", "derived.txt");
    await commitAll(work, "before the writer existed");
    const first = await landed(worktrees, "c1", { "src/a.txt": "a1\n" });
    await derive(worktrees, work, first);

    const client = clientOver(work, worktrees, [first.entry]);
    expect(await client.git.commit({ repo: "root", stage: { scope: { origin: "c1" } }, message: "fix: landed sources" })).toMatchObject({ committed: true });
    expect(await sh(work, "show", "--format=", "--name-only", "HEAD")).toBe("derived.txt\nsrc/a.txt");
    expect(await sh(work, "status", "--porcelain")).toBe("");
});

test("staging releases the lock and waits again when a land queues generation while it was acquiring the lock", async () => {
    const { work, worktrees } = await setup();
    const { outcome } = await landed(worktrees, "c1", { "src/a.txt": "a1\n" });
    let attempts = 0;
    const result = await withRederivedRepo(work, (run) => {
        attempts += 1;
        if (attempts === 1) {
            afterLand({ agentWorktrees: worktrees, logger }, "c1", outcome);
        }
        return worktrees.withRepoLock("root", run);
    }, () => read(work, "derived.txt"));
    expect({ attempts, result }).toEqual({ attempts: 2, result: "a1\nb\n" });
});

// A chip pressed right after a land waited out the writers, 4 to 7 s of the owner's presses on 2026-12-22, though a
// writer never touches the index and a chip never touches a file. Held here until told to go, so the staging can only
// answer by not waiting for them.
const whileDeriving = async () => {
    const { work, worktrees } = await setup();
    const first = await landed(worktrees, "c1", { "src/a.txt": "a1\n" });
    const client = clientOver(work, worktrees, [first.entry]);
    const begun = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const start = async (): Promise<void> => {
        handOff(worktrees, first, async (dir, _pathsFile, pass) => {
            if (pass === "untracked") {
                return NOTHING;
            }
            begun.resolve();
            await held.promise;
            await writeFile(join(dir, "derived.txt"), "a1\nb\n");
            return JSON.stringify({ ran: ["derived"], wrote: ["derived.txt"] });
        });
        await begun.promise;
    };
    const end = async (): Promise<void> => {
        held.resolve();
        await rederiveSettled([work]);
    };
    return { work, client, start, end, staged: (): Promise<string> => sh(work, "diff", "--cached", "--name-only") };
};

test("Changes names a repository while its tracked writers run, and the read after they end lists what they wrote", async () => {
    const { client, start, end } = await whileDeriving();
    const listed = ({ deriving, repos }: GitChanges) => ({ deriving, unstaged: repos.flatMap((repo) => repo.unstaged.map(({ path }) => path)).toSorted() });
    expect(listed(await client.git.changes())).toEqual({ deriving: undefined, unstaged: ["src/a.txt"] });
    const announced = runtimeGeneration("landings");
    await start();
    // Open editors hear the start on the feed that refreshes their Changes list, with no poll.
    expect(runtimeGeneration("landings")).toBe(announced + 1);
    expect(listed(await client.git.changes())).toEqual({ deriving: ["root"], unstaged: ["src/a.txt"] });
    await end();
    expect(runtimeGeneration("landings")).toBe(announced + 2);
    // Read well inside the window a scan is reused for: the one taken while the writers ran must not answer it.
    expect(listed(await client.git.changes())).toEqual({ deriving: undefined, unstaged: ["derived.txt", "src/a.txt"] });
});

test.each(["scope", "commit", "stage-run", "commit-run"] as const)("%s includes background outputs with landed work and preserves unrelated staging", async (mode) => {
    const { work, worktrees } = await setup();
    const first = await landed(worktrees, "c1", { "src/a.txt": "a1\n" });
    // A staged snapshot with a later worktree edit must survive staging the agent's work.
    await write(work, { "owner.txt": "staged\n" });
    await sh(work, "add", "owner.txt");
    await write(work, { "owner.txt": "unstaged\n", "unrelated.txt": "leave me\n" });

    const held = Promise.withResolvers<void>();
    scheduleRederive({ agentWorktrees: worktrees, logger }, "c1", first.outcome.rederive ?? [], async (cwd, args, options) => {
        await held.promise;
        return defaultGit(cwd, args, options);
    });
    const { git } = clientOver(work, worktrees, [first.entry]);
    const scope = { origin: "c1" };
    const message = "fix: landed sources";
    // The writer has not even taken its lock yet. Start the user operation before allowing the hand-off through.
    if (mode === "scope" || mode === "commit") {
        const operation = mode === "scope" ? git.stage({ repo: "root", scope }) : git.commit({ repo: "root", stage: { scope }, message });
        held.resolve();
        await operation;
    } else {
        const target = { scope };
        await git.indexRunStart(mode === "stage-run" ? { repo: "root", op: "stage", target } : { repo: "root", op: "commit", target, message });
        const waiting = await git.indexRunState({ repo: "root" });
        held.resolve();
        expect(waiting.phase).toBe("waiting");
        await waitFor(async () => expect(await git.indexRunState({ repo: "root" })).toMatchObject({ status: "passed", files: { total: 2, done: 2 } }), SETTLES);
    }
    if (mode === "scope" || mode === "stage-run") {
        expect(await git.commit({ repo: "root", message })).toMatchObject({ committed: true });
    }
    expect(await sh(work, "show", "--format=", "--name-only", "HEAD")).toBe("derived.txt\nowner.txt\nsrc/a.txt");
    expect(await sh(work, "show", "HEAD:derived.txt", "HEAD:owner.txt")).toBe("a1\nb\nstaged");
    expect(await sh(work, "status", "--porcelain")).toBe("M owner.txt\n?? unrelated.txt");
});

test.each(["chip", "paths"] as const)("staging by %s goes ahead of the writers, and a commit after it still carries what they wrote", async (by) => {
    const { work, client, staged, start, end } = await whileDeriving();
    await start();
    await client.git.stage(by === "chip" ? { repo: "root", chip: "c1" } : { repo: "root", paths: ["src/a.txt"] });
    expect(await staged()).toBe("src/a.txt");
    // The commit does wait: what it records has to include what the sources make.
    const committing = client.git.commit({ repo: "root", message: "fix: landed sources" });
    await end();
    expect(await committing).toMatchObject({ committed: true });
    // A chip stands for its landing, whose derived file it takes; a file staged by hand stands for itself.
    expect(await sh(work, "show", "--format=", "--name-only", "HEAD")).toBe(by === "chip" ? "derived.txt\nsrc/a.txt" : "src/a.txt");
});

test("a derived file staged by hand while the writers run is staged again as they leave it", async () => {
    const { work, client, start, end } = await whileDeriving();
    await start();
    await write(work, { "derived.txt": "half\n" });
    await client.git.stage({ repo: "root", paths: ["derived.txt"] });
    await end();
    expect(await sh(work, "show", ":derived.txt")).toBe("a1\nb");
});

test("a chip cleared while the writers run takes nothing they write, and one lit then clears whole", async () => {
    const cleared = await whileDeriving();
    await cleared.start();
    await cleared.client.git.stage({ repo: "root", chip: "c1" });
    await cleared.client.git.unstage({ repo: "root", chip: "c1" });
    await cleared.end();
    expect(await cleared.staged()).toBe("");

    const kept = await whileDeriving();
    await kept.start();
    await kept.client.git.stage({ repo: "root", chip: "c1" });
    await kept.end();
    expect(await kept.staged()).toBe("derived.txt\nsrc/a.txt");
    await kept.client.git.unstage({ repo: "root", chip: "c1" });
    expect(await kept.staged()).toBe("");
});
