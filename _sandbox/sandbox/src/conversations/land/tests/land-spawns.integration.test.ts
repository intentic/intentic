import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit, gitCommandLabel, gitInit, observeGitCommands } from "@intentic/base/git";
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
