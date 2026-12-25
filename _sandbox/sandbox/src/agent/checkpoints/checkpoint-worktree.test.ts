import { checkpointWorktree, type CheckpointDeps, forkWorktreeBase, takeCheckpointNote } from "./checkpoint-worktree.js";
import type { TurnCheckpoint } from "../../store/journals/turn-checkpoints.js";

const CONVERSATION = "conv-1";
const REPOS = [
    { repo: "root", base: "old-root" },
    { repo: "intent", base: "old-intent" },
];
// Commit title where there is something to keep; only ever read by a human, so tests assert nothing about it.
const TITLE = "Agent: before this turn";

const services = {
    agentWorktrees: { worktreeDir: (_id: string, repo: string) => `/w/${repo}`, mainDir: (repo: string) => `/main/${repo}` },
    logger: { warn: jest.fn(), info: jest.fn() },
} as unknown as CheckpointDeps;

// Finds the git verb the way git does: `-c key=value` pairs come before the subcommand, so the first token isn't it.
const subcommandOf = (args: readonly string[]): string => {
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index] ?? "";
        if (arg === "-c") {
            index += 1;
            continue;
        }
        if (!arg.startsWith("-")) {
            return arg;
        }
    }
    return "";
};

// Stands in for git: `dirty` names repos with uncommitted changes, `broken` ones that throw. The rev-parse result
// reflects whether a commit happened, so assertions can tell a fresh pin from a stale HEAD.
const gitFake = (options: { dirty?: readonly string[]; broken?: readonly string[] } = {}) => {
    const calls: string[] = [];
    const git = async (dir: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }> => {
        const repo = dir.split("/").at(-1) ?? "";
        if (options.broken?.includes(repo) === true) {
            throw new Error(`no checkout at ${dir}`);
        }
        const verb = subcommandOf(args);
        calls.push(`${verb}:${repo}`);
        const dirty = options.dirty?.includes(repo) === true;
        if (verb === "status") {
            return { stdout: dirty ? `1 .M N... 100644 100644 100644 ${"a".repeat(40)} ${"a".repeat(40)} file.ts\0` : "", stderr: "" };
        }
        // `diff --cached --quiet` exits non-zero when the index differs from HEAD, which is what makes commitIndex commit.
        if (verb === "diff" && args.includes("--cached") && args.includes("--quiet") && dirty) {
            throw new Error("exit 1");
        }
        if (verb === "diff-tree") {
            return { stdout: "file.ts\0other.ts\0", stderr: "" };
        }
        if (verb === "rev-parse") {
            return { stdout: `${calls.includes(`commit:${repo}`) || calls.includes(`add:${repo}`) ? "new" : "head"}-${repo}\n`, stderr: "" };
        }
        return { stdout: "", stderr: "" };
    };
    return { git, calls };
};

test("a clean checkout is pinned without committing anything", async () => {
    const { git, calls } = gitFake();

    const anchored = await checkpointWorktree(services, CONVERSATION, REPOS, TITLE, git);

    expect(anchored).toEqual([
        { repo: "root", base: "head-root" },
        { repo: "intent", base: "head-intent" },
    ]);
    expect(calls.filter((call) => call.startsWith("commit") || call.startsWith("add"))).toEqual([]);
    expect(takeCheckpointNote(CONVERSATION)).toBeUndefined();
});

// The checkpoint exists for this: uncommitted edits between turns would be missing from a HEAD-only pin, so a fork or
// rewind aimed at this message would silently lose that work. A clean `git status` after a resume read as lost work, until
// the prompt said where it went.
test("a checkout holding work commits it before pinning, and says so once, in the next prompt", async () => {
    const { git } = gitFake({ dirty: ["root"] });
    const messages: string[] = [];
    const anchored = await checkpointWorktree(services, CONVERSATION, REPOS, TITLE, async (dir, args) => {
        const commit = args.indexOf("-m");
        if (commit !== -1) {
            messages.push(args[commit + 1] ?? "");
        }
        return git(dir, args);
    });

    expect(anchored).toEqual([
        { repo: "root", base: "new-root" },
        { repo: "intent", base: "head-intent" },
    ]);
    // Every agent commit has one author; the trailer is what says whose conversation made it.
    expect(messages).toEqual([`${TITLE}\n\nConversation-Id: ${CONVERSATION}`]);
    expect(takeCheckpointNote(CONVERSATION)?.text).toContain(`root: 2 files committed as new-root "${TITLE}"`);
    expect(takeCheckpointNote(CONVERSATION)).toBeUndefined();
});

// The note went out with a prompt that was called back before it was sent.
test("a note taken by a turn called back before it was sent is owed again", async () => {
    await checkpointWorktree(services, "conv-back", REPOS, TITLE, gitFake({ dirty: ["root"] }).git);
    let callBack = (): void => {};
    expect(takeCheckpointNote("conv-back", { whenCalledBack: (undo) => void (callBack = undo as () => void) })).toMatchObject({ text: expect.stringContaining("root: 2 files") });
    callBack();
    expect(takeCheckpointNote("conv-back")?.text).toContain("root: 2 files");
});

test("a repo that refuses drops out of the checkpoint without taking the others with it", async () => {
    const { git } = gitFake({ broken: ["root"] });

    expect(await checkpointWorktree(services, CONVERSATION, REPOS, TITLE, git)).toEqual([{ repo: "intent", base: "head-intent" }]);
});

// Old files are answerable only from the source's own commits; a main-tree checkpoint is no commit a checkout can be
// created at. Anything else falls through to today's files rather than refusing the fork.
test("only a fork asking for the files as they were, of a message with commits of its own, starts at them", async () => {
    const worktree: TurnCheckpoint = { kind: "worktree", repos: [{ repo: "root", base: "sha-root" }] };
    const base = (checkpoint: TurnCheckpoint | undefined, files: "then" | "now") =>
        forkWorktreeBase({ of: async () => checkpoint }, { conversationId: "src", keep: 4, files });

    expect(await base(worktree, "then")).toEqual([{ repo: "root", base: "sha-root" }]);
    expect(await base(worktree, "now")).toBeUndefined();
    expect(await base({ kind: "tree", snapshot: "snap-1" }, "then")).toBeUndefined();
    expect(await base(undefined, "then")).toBeUndefined();
});
