import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit, gitInit } from "@intentic/base/git";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../composition.js";
import { collectRepoDiff } from "../../../git/ops/commit-message.js";
import { ensureRootRepo } from "../../../git/remote/root-repo.js";
import { createLogger } from "../../../logger.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { rootExecutionService } from "../../../workload/agent-execution.testing.js";
import { repoGitDir } from "../../../workspace/layout/git-layout.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { noIsolation } from "../../worktrees/isolation.testing.js";
import { type AgentWorktrees, createAgentWorktrees } from "../../worktrees/worktrees.js";
import { type Claim, draftAhead, draftHeldWork, takeDraftAhead } from "./draft-ahead.js";
import type { DraftedMessage } from "./landing-message.js";
import { landAgent } from "../land.js";
import { syncBeforeLand } from "../sync.js";

// The message written while work waits on its branch, and when a land may take it: over real checkouts and real lands,
// with only the model standing in.
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const perf = createPerfTracker(logger);
const LINES = Array.from({ length: 30 }, (_, line) => `line ${line}`);
const MESSAGE: DraftedMessage = { subject: "feat: say two", note: "", breaking: "" };

let base: string;
let main: string;
let worktrees: AgentWorktrees;
let entry: IsolatedAgent;
let checkout: string;
let modelSet: boolean;
// Conversations are numbered across the file: what was written ahead is kept by conversation, for as long as the process.
let conversations = 0;
// Every ask made, each answered as its test says.
let asks: { readonly signal: AbortSignal; readonly answer: (message: DraftedMessage) => void; readonly fail: (error: Error) => void }[];

const commit = async (dir: string, message: string): Promise<void> => {
    await defaultGit(dir, ["add", "-A"]);
    await defaultGit(dir, ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-q", "-m", message]);
};
const fileOf = (edits: Readonly<Record<number, string>>): string => `${LINES.map((line, index) => edits[index] ?? line).join("\n")}\n`;

beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "intentic-draft-ahead-"));
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const workspace = workspacePaths(work);
    main = join(work, "app");
    await mkdir(work, { recursive: true });
    await ensureRootRepo(workspace, historyRoot);
    await gitInit(main, repoGitDir(historyRoot, "app"));
    await writeFile(join(main, "app.ts"), fileOf({}));
    await writeFile(join(main, ".gitattributes"), "*.lock.json merge=derived\n");
    await commit(main, "base");
    worktrees = createAgentWorktrees({ workspace, worktreesRoot: join(historyRoot, "worktrees"), historyRoot, isolation: noIsolation(work, historyRoot), logger, perf });
    const id = `ahead-${++conversations}`;
    const conversation = await worktrees.ensure(id, []);
    entry = isolatedAgent(conversation.repos, { id });
    checkout = join(conversation.cwd, "app");
    modelSet = true;
    asks = [];
});

afterEach(async () => {
    await rm(base, { recursive: true, force: true });
});

const services = (): Services =>
    unstubbed<Services>("services", {
        agentExecution: rootExecutionService(),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: join(base, "work") }),
        turnEngine: unstubbed<Services["turnEngine"]>("turnEngine", {
            roleModelIsSet: async () => modelSet,
            askRoleModel: async (_services, _execution, _role, _ask, signal) =>
                new Promise((resolve, reject) => {
                    // SAFETY: the only ask made here is the commit message's, whose answer is a DraftedMessage.
                    asks.push({ signal, answer: (value) => resolve({ value } as never), fail: reject });
                }),
        }),
        agents: unstubbed<Services["agents"]>("agents", { entry: (id) => (id === entry.id ? entry : undefined) }),
        agentWorktrees: worktrees,
        git: unstubbed<Services["git"]>("git", { collectRepoDiff }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ changelogRepos: [] }) as never }),
        perf,
        logger,
    });

// What the turn's end leaves on the branch: its writes captured, nothing landed.
const endTurn = async (content: string): Promise<void> => {
    await writeFile(join(checkout, "app.ts"), content);
    await landAgent(worktrees, entry, "measure");
};
// Starts the draft and answers once its ask was made.
const drafting = async (): Promise<{ readonly done: Promise<void> }> => {
    const before = asks.length;
    const done = draftAhead(services(), entry.id);
    await waitFor(() => expect(asks.length).toBe(before + 1), SETTLES);
    return { done };
};
const land = async (): Promise<void> => {
    const outcome = await landAgent(worktrees, entry);
    expect(outcome).toMatchObject({ landed: true, changed: true });
    entry = { ...entry, placement: { ...entry.placement, repos: [...outcome.repos] } };
};
const CLAIM: readonly Claim[] = [{ repo: "app", paths: ["app.ts"] }];
const take = (claims = CLAIM) => takeDraftAhead(services(), entry, claims, () => undefined);

test("a land takes the message written while its work waited", async () => {
    await endTurn(fileOf({ 20: "two" }));
    const { done } = await drafting();
    asks[0]?.answer(MESSAGE);
    await done;
    await land();
    const taken = await take();
    expect(await taken?.message).toEqual(MESSAGE);
    expect(taken?.diffs[0]?.blocks.map(({ path }) => path)).toEqual(["app.ts"]);
    expect(asks).toHaveLength(1);
    // Taken once: the next land's message is about the next change.
    expect(await take()).toBeUndefined();
});

test("a land joins an ask still under way", async () => {
    await endTurn(fileOf({ 20: "two" }));
    await drafting();
    await land();
    const taken = await take();
    expect(asks[0]?.signal.aborted).toBe(false);
    asks[0]?.answer(MESSAGE);
    expect(await taken?.message).toEqual(MESSAGE);
});

test("the message stands when the main line moved the change's lines and the branch was rebased onto it", async () => {
    await endTurn(fileOf({ 20: "two" }));
    const { done } = await drafting();
    asks[0]?.answer(MESSAGE);
    await done;
    await writeFile(join(main, "app.ts"), `// a line above\n${await readFile(join(main, "app.ts"), "utf8")}`);
    await commit(main, "somebody else's");
    const before = entry.placement.repos;
    const repos = await syncBeforeLand(worktrees, { id: entry.id, repos: before }, async () => undefined);
    expect(repos).not.toEqual(before);
    entry = { ...entry, placement: { ...entry.placement, repos: [...repos] } };
    await land();
    expect(await (await take())?.message).toEqual(MESSAGE);
});

test("work that changed after its message was asked for is described anew", async () => {
    await endTurn(fileOf({ 20: "two" }));
    await drafting();
    await writeFile(join(checkout, "app.ts"), fileOf({ 20: "two", 25: "three" }));
    await land();
    expect(await take()).toBeUndefined();
    expect(asks[0]?.signal.aborted).toBe(true);
});

test("a tree holding more of the conversation's work than the message describes is described anew", async () => {
    await endTurn(fileOf({ 20: "two" }));
    await drafting();
    await land();
    await writeFile(join(main, "other.ts"), "earlier\n");
    expect(await take([{ repo: "app", paths: ["app.ts", "other.ts"] }])).toBeUndefined();
});

test("files the repository derived from the land do not stand against its message", async () => {
    await endTurn(fileOf({ 20: "two" }));
    await drafting();
    await land();
    await writeFile(join(main, "contract.lock.json"), "{}\n");
    expect(await take([{ repo: "app", paths: ["app.ts", "contract.lock.json"] }])).toMatchObject({ removed: [], wantsNote: false });
});

test("a turn that changed nothing further asks nothing, and one that did gives the older ask up", async () => {
    await endTurn(fileOf({ 20: "two" }));
    await drafting();
    await draftAhead(services(), entry.id);
    expect(asks).toHaveLength(1);
    await endTurn(fileOf({ 20: "two", 25: "three" }));
    await drafting();
    expect(asks.map(({ signal }) => signal.aborted)).toEqual([true, false]);
});

test("an ask that failed leaves nothing for the land to take", async () => {
    await endTurn(fileOf({ 20: "two" }));
    const { done } = await drafting();
    asks[0]?.fail(new Error("usage limit"));
    await done;
    await land();
    expect(await take()).toBeUndefined();
});

test("nothing is asked with no model set, for a branch that holds nothing, or for a turn that landed", async () => {
    await draftAhead(services(), entry.id);
    await endTurn(fileOf({ 20: "two" }));
    modelSet = false;
    await draftAhead(services(), entry.id);
    modelSet = true;
    const settled = { event: "turn.settled", agentId: entry.id } as const;
    for (const outcome of ["landed", "conflict", "idle", "error"] as const) {
        // SAFETY: only the outcome and the conversation are read off a settled turn here.
        await draftHeldWork(services())({ ...settled, outcome } as never);
    }
    expect(asks).toHaveLength(0);
});
