// A remainder that refuses only because the last land left the tree lands as the whole branch (patch/whole-branch.ts); work
// taken out on purpose stays out when the new work lands without it, and a real clash still refuses.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { noIsolation } from "../../worktrees/isolation.testing.js";
import { ensureRootRepo } from "../../../git/remote/root-repo.js";
import { createLogger } from "../../../logger.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { landAgent } from "../land.js";
import { outstandingConflicts } from "../patch/outstanding-conflicts.js";
import { createAgentWorktrees, type AgentWorktrees, type ConversationWorktree } from "../../worktrees/worktrees.js";

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const perf = createPerfTracker(logger);
const BASELINE = "line one\nline two\nline three\n";

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const setup = async (): Promise<{ work: string; worktrees: AgentWorktrees; conversation: ConversationWorktree }> => {
    const base = await mkdtemp(join(tmpdir(), "intentic-whole-"));
    tempDirs.push(base);
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = workspacePaths(work);
    await mkdir(work, { recursive: true });
    await ensureRootRepo(workspace, historyRoot);
    await writeFile(join(work, "app.ts"), BASELINE);
    await sh(work, "add", "-A");
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "baseline");
    const worktrees = createAgentWorktrees({ workspace, worktreesRoot: join(historyRoot, "worktrees"), historyRoot, isolation: noIsolation(work, historyRoot), logger, perf });
    return { work, worktrees, conversation: await worktrees.ensure("c1", []) };
};

// The first turn's land, then the owner discarding it from the main tree: the land's books still say landed.
const landedThenDiscarded = async (): Promise<{ work: string; worktrees: AgentWorktrees; conversation: ConversationWorktree; repos: Awaited<ReturnType<typeof landAgent>>["repos"] }> => {
    const { work, worktrees, conversation } = await setup();
    await writeFile(join(conversation.cwd, "app.ts"), "line one GLASS\nline two\nline three STREAK\n");
    const first = await landAgent(worktrees, isolatedAgent(conversation.repos));
    expect(first.landed).toBe(true);
    await sh(work, "checkout", "--", "app.ts");
    expect(await readFile(join(work, "app.ts"), "utf8")).toBe(BASELINE);
    return { work, worktrees, conversation, repos: first.repos };
};

test("a later turn re-touching discarded landed work lands the whole branch instead of refusing for good", async () => {
    const { work, worktrees, conversation, repos } = await landedThenDiscarded();
    // The next turn edits the very lines the discarded land put there: its remainder cannot apply to the baseline.
    await writeFile(join(conversation.cwd, "app.ts"), "line one GLASS\nline two\nline three\n");

    const result = await landAgent(worktrees, isolatedAgent(repos));

    expect(result).toMatchObject({ landed: true, changed: true });
    expect(result.conflicts).toBeUndefined();
    expect(await readFile(join(work, "app.ts"), "utf8")).toBe("line one GLASS\nline two\nline three\n");
    const tip = await sh(conversation.cwd, "rev-parse", "HEAD");
    const root = result.repos.find((repo) => repo.repo === "root");
    expect(root?.landedTip).toBe(tip);
    expect(result.wholeBranch).toEqual([{ repo: "root", from: await sh(work, "rev-parse", "HEAD") }]);
});

test("held work over a discarded land measures ready, and its stored refusal re-reads as nothing", async () => {
    const { worktrees, conversation, repos } = await landedThenDiscarded();
    await writeFile(join(conversation.cwd, "app.ts"), "line one GLASS\nline two\nline three\n");
    const entry = isolatedAgent(repos);

    const measured = await landAgent(worktrees, entry, "measure");

    expect(measured).toMatchObject({ landed: false, held: true });
    expect(measured.conflicts).toBeUndefined();
    expect(await outstandingConflicts(worktrees, entry)).toEqual([]);
});

test("discarded landed work stays out when the next turn's work lands without it", async () => {
    const { work, worktrees, conversation, repos } = await landedThenDiscarded();
    await writeFile(join(conversation.cwd, "other.ts"), "unrelated\n");

    const result = await landAgent(worktrees, isolatedAgent(repos));

    expect(result).toMatchObject({ landed: true, changed: true });
    expect(result.wholeBranch).toBeUndefined();
    expect(await readFile(join(work, "other.ts"), "utf8")).toBe("unrelated\n");
    expect(await readFile(join(work, "app.ts"), "utf8")).toBe(BASELINE);
});

test("a real clash under discarded landed work still refuses, the whole branch included", async () => {
    const { work, worktrees, conversation, repos } = await landedThenDiscarded();
    // The main line commits its own edit to the same lines; neither the remainder nor the whole branch can go in.
    await writeFile(join(work, "app.ts"), "line one MAIN\nline two\nline three\n");
    await sh(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "main moved");
    await writeFile(join(conversation.cwd, "app.ts"), "line one GLASS\nline two\nline three\n");
    const entry = isolatedAgent(repos);

    const result = await landAgent(worktrees, entry);

    expect(result.landed).toBe(false);
    expect(result.conflicts).toEqual([{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" }], clean: 0, mainBranch: "main" }]);
    expect(await readFile(join(work, "app.ts"), "utf8")).toBe("line one MAIN\nline two\nline three\n");
    expect(await outstandingConflicts(worktrees, entry)).toEqual(result.conflicts ?? []);
});
