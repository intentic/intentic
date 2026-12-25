import { chmod } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { defaultGit, gitCommandLabel, gitInit, observeGitCommands } from "@intentic/base/git";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { repoGitDir } from "../../../workspace/layout/git-layout.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import type { AgentWorktrees, ConversationWorktree } from "../../worktrees/worktrees.js";
import { landAgent } from "../land.js";
import { commitFiles, landWorkspace, read, sh, write } from "./land-workspace.testing.js";

// What a land asks git of the repos of a composition the conversation wrote nothing in: nearly all of them, in nearly
// every land (2026-12-22: 93% of the 2,681 repos a day of lands planned had nothing outstanding, at some ten processes each).
const QUIET = ["one", "two", "three"];

let base: string;
let work: string;
let worktrees: AgentWorktrees;
let conversation: ConversationWorktree;

beforeEach(async () => {
    const workspace = await landWorkspace();
    ({ base, work, worktrees } = workspace);
    for (const repo of ["busy", ...QUIET]) {
        await gitInit(join(work, repo), repoGitDir(workspace.historyRoot, repo));
        await commitFiles(join(work, repo), { "app.ts": "one\n" });
    }
    conversation = await worktrees.ensure("c1", []);
});

const land = () => landAgent(worktrees, isolatedAgent(conversation.repos));

// The git commands `run` started, by the repository they ran in.
const spawned = async (run: () => Promise<void>): Promise<Map<string, string[]>> => {
    const seen = new Map<string, string[]>();
    observeGitCommands(({ dir, args }) => {
        const repo = [...QUIET, "busy"].find((name) => dir.endsWith(`/${name}`)) ?? "root";
        seen.set(repo, [...(seen.get(repo) ?? []), gitCommandLabel(args)]);
    });
    await run();
    observeGitCommands(() => undefined);
    return seen;
};
const statuses = (commands: readonly string[] | undefined): number => commands?.filter((command) => command.startsWith("status")).length ?? 0;

test("a land asks each repo one status, written in or not, and lands an agent's own commit beside what it left uncommitted", async () => {
    // The first capture on a commit also lists the gitlinks it records, once for every checkout that stands on it.
    await land();
    await write(join(conversation.cwd, "busy"), { "app.ts": "two\n" });
    await commitFiles(join(conversation.cwd, "two"), { "app.ts": "two\n" }, "the agent's own commit");
    const seen = await spawned(async () => {
        const result = await land();
        expect(result).toMatchObject({ landed: true, changed: true, diff: { files: 2, insertions: 2, deletions: 2 } });
        // In the composition's order, whichever repo was planned first.
        expect(result.repos.map(({ repo }) => repo)).toEqual(conversation.repos.map(({ repo }) => repo));
    });
    expect(await read(work, "busy/app.ts")).toBe("two\n");
    expect(await read(work, "two/app.ts")).toBe("two\n");
    expect([seen.get("one"), seen.get("three")]).toEqual([["status --porcelain -z"], ["status --porcelain -z"]]);
    expect(statuses(seen.get("busy"))).toBe(1);
});

test("a repo that cannot be planned fails the land, and nothing is written in any other", async () => {
    await write(join(conversation.cwd, "busy"), { "app.ts": "two\n" });
    const failing: typeof defaultGit = async (dir, args, env) => {
        if (dir.endsWith("/three") && (args.includes("status") || args.includes("add"))) {
            throw new Error("three cannot be read");
        }
        return defaultGit(dir, args, env);
    };
    await expect(landAgent(worktrees, isolatedAgent(conversation.repos), "check", "outstanding", undefined, undefined, failing)).rejects.toThrow("three cannot be read");
    expect(await read(work, "busy/app.ts")).toBe("one\n");
});

// A pressed land asks a dozen repos what they hold. Asked under the locks, it queued every commit, stage and other land
// behind those answers; only the main trees' reads and writes need them.
test("what a conversation's own checkouts hold is read and committed ahead of the repos' locks", async () => {
    await write(join(conversation.cwd, "busy"), { "app.ts": "two\n" });
    const release = Promise.withResolvers<void>();
    const holding = Promise.withResolvers<void>();
    const held = worktrees.withRepoLock("busy", async () => {
        holding.resolve();
        await release.promise;
    });
    await holding.promise;
    const landing = land();
    await waitFor(async () => expect(await sh(join(conversation.cwd, "busy"), "status", "--porcelain")).toBe(""), SETTLES);
    // Nothing reaches the main tree until its lock is free.
    expect(await read(work, "busy/app.ts")).toBe("one\n");
    release.resolve();
    await held;
    expect(await landing).toMatchObject({ landed: true, changed: true });
    expect(await read(work, "busy/app.ts")).toBe("two\n");
});

// A checkout's own status is the dearest thing a land asks of a large repository, and the lockfile's check asked for a
// second one (2026-12-22): it reads the delta the capture just committed instead.
test("a manifest edited by hand lands with the lockfile written for it", async () => {
    await write(base, { "bin/pnpm": "#!/bin/sh\ncat package.json > pnpm-lock.yaml\n" });
    await chmod(join(base, "bin", "pnpm"), 0o755);
    await write(join(conversation.cwd, "busy"), { "pnpm-lock.yaml": "old\n" });
    const entry = isolatedAgent((await land()).repos);
    await write(join(conversation.cwd, "busy"), { "package.json": "{}\n" });
    const path = process.env["PATH"];
    process.env["PATH"] = `${join(base, "bin")}${delimiter}${path}`;
    try {
        const seen = await spawned(async () => {
            const result = await landAgent(worktrees, entry);
            expect(result).toMatchObject({ landed: true, changed: true });
            expect(result.lockfileFailures).toBeUndefined();
        });
        // One for the manifest, one for the lockfile the resolution wrote after it.
        expect(statuses(seen.get("busy"))).toBe(2);
    } finally {
        process.env["PATH"] = path;
    }
    expect(await read(work, "busy/package.json")).toBe("{}\n");
    expect(await read(work, "busy/pnpm-lock.yaml")).toBe("{}\n");
});
