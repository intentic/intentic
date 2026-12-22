import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { defaultGit, gitCommandLabel, gitInit, observeGitCommands } from "@intentic/base/git";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { ensureRootRepo } from "../../../git/remote/root-repo.js";
import { createLogger } from "../../../logger.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { repoGitDir } from "../../../workspace/layout/git-layout.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { noIsolation } from "../../worktrees/isolation.testing.js";
import { type AgentWorktrees, type ConversationWorktree, createAgentWorktrees } from "../../worktrees/worktrees.js";
import { landAgent } from "../land.js";

// What a land asks git of the repos of a composition the conversation wrote nothing in: nearly all of them, in nearly
// every land (2026-12-22: 93% of the 2,681 repos a day of lands planned had nothing outstanding, at some ten processes each).
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const perf = createPerfTracker(logger);
const QUIET = ["one", "two", "three"];

let base: string;
let work: string;
let worktrees: AgentWorktrees;
let conversation: ConversationWorktree;

const commit = async (dir: string, message: string): Promise<void> => {
    await defaultGit(dir, ["add", "-A"]);
    await defaultGit(dir, ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-q", "-m", message]);
};

beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "intentic-land-spawns-"));
    work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = workspacePaths(work);
    await mkdir(work, { recursive: true });
    await ensureRootRepo(workspace, historyRoot);
    for (const repo of ["busy", ...QUIET]) {
        const dir = join(work, repo);
        await gitInit(dir, repoGitDir(historyRoot, repo));
        await writeFile(join(dir, "app.ts"), "one\n");
        await commit(dir, "base");
    }
    worktrees = createAgentWorktrees({
        workspace,
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: noIsolation(work, historyRoot),
        logger,
        perf,
    });
    conversation = await worktrees.ensure("c1", []);
});

afterEach(async () => {
    await rm(base, { recursive: true, force: true });
});

// The git commands `run` started, by the repository they ran in.
const spawned = async (run: () => Promise<void>): Promise<Map<string, string[]>> => {
    const seen = new Map<string, string[]>();
    let on = true;
    observeGitCommands(({ dir, args }) => {
        const repo = [...QUIET, "busy"].find((name) => dir.endsWith(`/${name}`)) ?? "root";
        if (on) {
            seen.set(repo, [...(seen.get(repo) ?? []), gitCommandLabel(args)]);
        }
    });
    await run();
    on = false;
    return seen;
};

test("a land asks one status of a repo nothing was written in, and lands what was written beside it", async () => {
    // The first capture on a commit also lists the gitlinks it records, once for every checkout that stands on it.
    await landAgent(worktrees, isolatedAgent(conversation.repos));
    await writeFile(join(conversation.cwd, "busy", "app.ts"), "two\n");
    const seen = await spawned(async () => {
        const result = await landAgent(worktrees, isolatedAgent(conversation.repos));
        expect(result).toMatchObject({ landed: true, changed: true, diff: { files: 1, insertions: 1, deletions: 1 } });
        // In the composition's order, whichever repo was planned first.
        expect(result.repos.map(({ repo }) => repo)).toEqual(conversation.repos.map(({ repo }) => repo));
    });
    expect(await readFile(join(work, "busy", "app.ts"), "utf8")).toBe("two\n");
    expect(QUIET.map((repo) => seen.get(repo))).toEqual(QUIET.map(() => ["status --porcelain -z"]));
});

test("work committed in a repo since is counted and landed, though its checkout reads as clean", async () => {
    await landAgent(worktrees, isolatedAgent(conversation.repos));
    const dir = join(conversation.cwd, "two");
    await writeFile(join(dir, "app.ts"), "two\n");
    await commit(dir, "the agent's own commit");
    const result = await landAgent(worktrees, isolatedAgent(conversation.repos));
    expect(result).toMatchObject({ landed: true, changed: true, diff: { files: 1, insertions: 1, deletions: 1 } });
    expect(await readFile(join(work, "two", "app.ts"), "utf8")).toBe("two\n");
});

test("a repo that cannot be planned fails the land, and nothing is written in any other", async () => {
    await writeFile(join(conversation.cwd, "busy", "app.ts"), "two\n");
    const failing: typeof defaultGit = async (dir, args, env) => {
        if (dir.endsWith("/three") && (args.includes("status") || args.includes("add"))) {
            throw new Error("three cannot be read");
        }
        return defaultGit(dir, args, env);
    };
    await expect(landAgent(worktrees, isolatedAgent(conversation.repos), "check", "outstanding", undefined, undefined, failing)).rejects.toThrow("three cannot be read");
    expect(await readFile(join(work, "busy", "app.ts"), "utf8")).toBe("one\n");
});

// A pressed land asks a dozen repos what they hold. Asked under the locks, it queued every commit, stage and other land
// behind those answers; only the main trees' reads and writes need them.
test("what a conversation's own checkouts hold is read and committed ahead of the repos' locks", async () => {
    await writeFile(join(conversation.cwd, "busy", "app.ts"), "two\n");
    const release = Promise.withResolvers<void>();
    const holding = Promise.withResolvers<void>();
    const held = worktrees.withRepoLock("busy", async () => {
        holding.resolve();
        await release.promise;
    });
    await holding.promise;
    const landing = landAgent(worktrees, isolatedAgent(conversation.repos));
    const committed = async (): Promise<string> => (await defaultGit(join(conversation.cwd, "busy"), ["status", "--porcelain"])).stdout;
    await waitFor(async () => expect(await committed()).toBe(""), SETTLES);
    // Nothing reaches the main tree until its lock is free.
    expect(await readFile(join(work, "busy", "app.ts"), "utf8")).toBe("one\n");
    release.resolve();
    await held;
    expect(await landing).toMatchObject({ landed: true, changed: true });
    expect(await readFile(join(work, "busy", "app.ts"), "utf8")).toBe("two\n");
});

// A checkout's own status is the dearest thing a land asks of a large repository, and the lockfile's check asked for a
// second one (2026-12-22): it reads the delta the capture just committed instead.
test("a manifest edited by hand lands with the lockfile written for it", async () => {
    const bin = join(base, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "pnpm"), "#!/bin/sh\ncat package.json > pnpm-lock.yaml\n");
    await chmod(join(bin, "pnpm"), 0o755);
    await writeFile(join(conversation.cwd, "busy", "pnpm-lock.yaml"), "old\n");
    let entry = isolatedAgent(conversation.repos);
    entry = isolatedAgent((await landAgent(worktrees, entry)).repos);
    await writeFile(join(conversation.cwd, "busy", "package.json"), "{}\n");
    const path = process.env["PATH"];
    process.env["PATH"] = `${bin}${delimiter}${path}`;
    try {
        const seen = await spawned(async () => {
            const result = await landAgent(worktrees, entry);
            expect(result).toMatchObject({ landed: true, changed: true });
            expect(result.lockfileFailures).toBeUndefined();
        });
        // One for the manifest, one for the lockfile the resolution wrote after it.
        expect(seen.get("busy")?.filter((command) => command.startsWith("status"))).toHaveLength(2);
    } finally {
        process.env["PATH"] = path;
    }
    expect(await readFile(join(work, "busy", "package.json"), "utf8")).toBe("{}\n");
    expect(await readFile(join(work, "busy", "pnpm-lock.yaml"), "utf8")).toBe("{}\n");
});

test("a repo that was written in is asked for one status as well", async () => {
    await landAgent(worktrees, isolatedAgent(conversation.repos));
    await writeFile(join(conversation.cwd, "busy", "pnpm-lock.yaml"), "locked\n");
    await writeFile(join(conversation.cwd, "busy", "app.ts"), "two\n");
    const seen = await spawned(async () => {
        expect(await landAgent(worktrees, isolatedAgent(conversation.repos))).toMatchObject({ landed: true, diff: { files: 2 } });
    });
    expect(seen.get("busy")?.filter((command) => command.startsWith("status"))).toHaveLength(1);
});
