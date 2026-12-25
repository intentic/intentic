import { join } from "node:path";
import { gitInit } from "@intentic/base/git";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../composition.js";
import { collectRepoDiff } from "../../../git/ops/commit-message.js";
import { rootExecutionService } from "../../../workload/agent-execution.testing.js";
import { repoGitDir } from "../../../workspace/layout/git-layout.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import { landAgent } from "../land.js";
import { syncBeforeLand } from "../sync.js";
import { commitFiles, landWorkspace, lines, logger, perf, read, write } from "../tests/land-workspace.testing.js";
import { type Claim, draftAhead, draftHeldWork, takeDraftAhead } from "./draft-ahead.js";
import type { DraftedMessage } from "./landing-message.js";

// The message written while work waits on its branch, and when a land may take it: over real checkouts and real lands,
// with only the model standing in.
const MESSAGE: DraftedMessage = { subject: "feat: say two", note: "", breaking: "" };

let work: string;
let main: string;
let worktrees: AgentWorktrees;
let entry: IsolatedAgent;
let checkout: string;
let modelSet: boolean;
// Conversations are numbered across the file: what was written ahead is kept by conversation, for as long as the process.
let conversations = 0;
// Every ask made, each answered as its test says.
let asks: { readonly signal: AbortSignal; readonly answer: (message: DraftedMessage) => void; readonly fail: (error: Error) => void }[];

beforeEach(async () => {
    const workspace = await landWorkspace();
    ({ work, worktrees } = workspace);
    main = join(work, "app");
    await gitInit(main, repoGitDir(workspace.historyRoot, "app"));
    await commitFiles(main, { "app.ts": lines(), ".gitattributes": "*.lock.json merge=derived\n" });
    const id = `ahead-${++conversations}`;
    const conversation = await worktrees.ensure(id, []);
    entry = isolatedAgent(conversation.repos, { id });
    checkout = join(conversation.cwd, "app");
    modelSet = true;
    asks = [];
});

const services = (): Services =>
    unstubbed<Services>("services", {
        agentExecution: rootExecutionService(),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: work }),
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

// What a turn's end leaves on the branch: its writes captured, nothing landed.
const endTurn = async (edits: Readonly<Record<number, string>> = { 9: "two" }): Promise<void> => {
    await write(checkout, { "app.ts": lines(edits) });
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

test("a land takes the message written while its work waited, once, though the main line moved and the branch was rebased", async () => {
    await endTurn();
    const { done } = await drafting();
    asks[0]?.answer(MESSAGE);
    await done;
    await commitFiles(main, { "app.ts": `// a line above\n${await read(main, "app.ts")}` }, "somebody else's");
    const before = entry.placement.repos;
    const repos = await syncBeforeLand(worktrees, { id: entry.id, repos: before }, async () => undefined);
    expect(repos).not.toEqual(before);
    entry = { ...entry, placement: { ...entry.placement, repos: [...repos] } };
    await land();
    const taken = await take();
    expect(await taken?.message).toEqual(MESSAGE);
    expect(taken?.diffs[0]?.blocks.map(({ path }) => path)).toEqual(["app.ts"]);
    expect(asks).toHaveLength(1);
    // The next land's message is about the next change.
    expect(await take()).toBeUndefined();
});

test("a land joins an ask still under way, and files the repository derived from it do not stand against its message", async () => {
    await endTurn();
    await drafting();
    await land();
    await write(main, { "contract.lock.json": "{}\n" });
    const taken = await take([{ repo: "app", paths: ["app.ts", "contract.lock.json"] }]);
    expect(taken).toMatchObject({ removed: [], wantsNote: false });
    expect(asks[0]?.signal.aborted).toBe(false);
    asks[0]?.answer(MESSAGE);
    expect(await taken?.message).toEqual(MESSAGE);
});

test("work the message does not describe, on the branch or in the main tree, is described anew", async () => {
    await endTurn();
    await drafting();
    await land();
    await write(main, { "other.ts": "earlier\n" });
    expect(await take([{ repo: "app", paths: ["app.ts", "other.ts"] }])).toBeUndefined();

    await endTurn({ 9: "three" });
    await drafting();
    await write(checkout, { "app.ts": lines({ 9: "three", 12: "four" }) });
    await land();
    expect(await take()).toBeUndefined();
    expect(asks[1]?.signal.aborted).toBe(true);
});

test("a turn that changed nothing further asks nothing, and one that did gives the older ask up", async () => {
    await endTurn();
    await drafting();
    await draftAhead(services(), entry.id);
    expect(asks).toHaveLength(1);
    await endTurn({ 9: "two", 12: "three" });
    await drafting();
    expect(asks.map(({ signal }) => signal.aborted)).toEqual([true, false]);
});

test("an ask that failed leaves nothing for the land to take", async () => {
    await endTurn();
    const { done } = await drafting();
    asks[0]?.fail(new Error("usage limit"));
    await done;
    await land();
    expect(await take()).toBeUndefined();
});

test("nothing is asked with no model set, for a branch that holds nothing, or for a turn that landed", async () => {
    await draftAhead(services(), entry.id);
    await endTurn();
    modelSet = false;
    await draftAhead(services(), entry.id);
    modelSet = true;
    for (const outcome of ["landed", "conflict", "idle", "error"] as const) {
        // SAFETY: only the outcome and the conversation are read off a settled turn here.
        await draftHeldWork(services())({ event: "turn.settled", agentId: entry.id, outcome } as never);
    }
    expect(asks).toHaveLength(0);
});
