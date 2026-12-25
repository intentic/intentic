import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { unstubbed } from "@intentic/testing";
import { ensureComposedWorktree } from "../../../agent/context/conversation-context.js";
import type { Services } from "../../../composition.js";
import { branchLandings } from "../../../git/review/branch-landings.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { beginTurn } from "../../actor/conversation-actors.testing.js";
import { memoryFleet } from "../../registry/agents-registry.testing.js";
import { type IsolatedAgent, isIsolated } from "../../registry/agents-store.js";
import { createExpiryTracker } from "../../registry/expiry.js";
import { createBranchCheckouts } from "../../worktrees/branches/branch-checkouts.js";
import { branchLinesOf } from "../branch/branch-land.js";
import { landAgent } from "../land.js";
import { createAgentOrigins } from "../origins.js";
import { syncConversation } from "../sync.js";
import { commitAll, commitFiles, headOf, landWorkspace, lines, logger, read, sh, write } from "./land-workspace.testing.js";

// A CONVERSATION STARTED FROM A BRANCH (branch-repos.ts, branch-land.ts): its copy of that repo cut from the branch's tip,
// synced onto the branch as it moves, and its land left in the branch's own checkout, while the shared checkout never
// leaves its main line. Changes in any other repo refuse the land before anything is written. The real registry and the
// real opening compose, since what is under test is where every change ends up.

const ID = "c1";
const TITLE = "Fix the login bug";

// A workspace on `main` whose `feature` adds feature.ts; nested `libs/ui` also has a `feature` branch.
const setup = async (repo = "root") => {
    const { base, work, historyRoot, worktrees } = await landWorkspace({ "app.ts": lines(), ".gitignore": "libs/\n" });
    const mainTip = await headOf(work);
    await sh(work, "checkout", "-q", "-b", "feature");
    const featureTip = await commitFiles(work, { "feature.ts": "feature\n" });
    await sh(work, "checkout", "-q", "main");
    const ui = join(work, "libs", "ui");
    await mkdir(ui, { recursive: true });
    await sh(ui, "init", "-q", "-b", "main");
    const uiTip = await commitFiles(ui, { "button.ts": "button\n" });
    await sh(ui, "branch", "feature");
    const branchCheckouts = createBranchCheckouts({ historyRoot, worktrees, logger });
    const { agents, conversations } = memoryFleet();
    await beginTurn(conversations, { conversationId: ID, isolated: true, prompt: TITLE, title: TITLE, profile: { agent: "claude", harness: "native" } }, 1_000);
    const services = unstubbed<Services>("services", {
        agents,
        conversations,
        agentWorktrees: worktrees,
        branchCheckouts,
        workspace: workspacePaths(work),
        areas: unstubbed<Services["areas"]>("areas", { list: async () => [] }),
    });
    const opening: AgentTurn = { prompt: TITLE, conversationId: ID, isolated: true, fromBranch: { repo, branch: "feature" } };
    const worktree = await ensureComposedWorktree(services, opening, ID, undefined, false);
    const entry = (): IsolatedAgent => {
        const found = agents.entry(ID);
        if (found === undefined || !isIsolated(found)) {
            throw new Error("the conversation has no checkout");
        }
        return found;
    };
    const land = async (mode: "check" | "merge" = "check") => {
        const outcome = await landAgent(worktrees, entry(), mode, "outstanding", undefined, await branchLinesOf(services, entry().placement));
        await agents.recordLanded(ID, outcome);
        return outcome;
    };
    // The branch moved by someone else (a push from another copy, a fetch): a commit made away from every checkout.
    const moveFeature = async (file: string, text: string): Promise<string> => {
        const aside = join(base, "aside");
        await sh(work, "worktree", "add", "-q", "--detach", aside, "feature");
        const moved = await commitFiles(aside, { [file]: text });
        await sh(work, "update-ref", "refs/heads/feature", moved);
        await sh(work, "worktree", "remove", "--force", aside);
        return moved;
    };
    // The shared checkout as it was opened: on its line, nothing written in it or the nested repo.
    const expectSharedUntouched = async (): Promise<void> => {
        expect(await sh(work, "symbolic-ref", "--short", "HEAD")).toBe("main");
        expect(await headOf(work)).toBe(mainTip);
        expect([await sh(work, "status", "--porcelain"), await sh(ui, "status", "--porcelain")]).toEqual(["", ""]);
    };
    const checkout = branchCheckouts.checkoutDir(repo, "feature");
    return { work, ui, featureTip, uiTip, worktrees, worktree, checkout, agents, services, entry, land, moveFeature, expectSharedUntouched };
};

test("its copy is cut from the branch's tip and its land stays uncommitted in the branch's checkout, the shared tree untouched", async () => {
    const { work, featureTip, uiTip, worktree, checkout, agents, entry, land, expectSharedUntouched } = await setup();
    expect(worktree.repos).toEqual([{ repo: "root", base: featureTip }, { repo: "libs/ui", base: uiTip }]);
    expect(await read(worktree.cwd, "feature.ts")).toBe("feature\n");
    expect(entry().placement.branches).toEqual([{ repo: "root", branch: "feature" }]);

    await write(worktree.cwd, { "agent.ts": "the agent's work\n" });
    const outcome = await land();
    expect(outcome.landed).toBe(true);
    expect(await sh(work, "rev-parse", "feature")).toBe(featureTip);
    expect(await read(checkout, "agent.ts")).toBe("the agent's work\n");
    expect(await sh(checkout, "status", "--porcelain")).toBe("?? agent.ts");
    expect((await branchLandings(checkout, work)).commits).toEqual([]);
    const origins = createAgentOrigins({ agents, logger, expiry: createExpiryTracker() });
    expect(await origins.forRepo("root", work)).toEqual({});
    expect(await origins.forRepo("root", checkout, undefined, { repo: "root", branch: "feature" })).toEqual({ "agent.ts": [ID] });
    await expectSharedUntouched();
});

test("an edit in a repository with no branch to take it refuses the whole land, which goes through once it is undone", async () => {
    const { ui, uiTip, worktrees, worktree, checkout, land, expectSharedUntouched } = await setup("libs/ui");
    const own = worktrees.worktreeDir(ID, "libs/ui");
    const original = await read(worktree.cwd, "app.ts");
    await write(worktree.cwd, { "app.ts": "root edit\n" });
    await write(own, { "button.ts": "branch edit\n" });
    for (const mode of ["check", "merge"] as const) {
        await expect(land(mode)).rejects.toThrow("Changes in root have no branch destination");
    }
    expect(await sh(checkout, "status", "--porcelain")).toBe("");
    await expectSharedUntouched();
    expect([await read(worktree.cwd, "app.ts"), await read(own, "button.ts")]).toEqual(["root edit\n", "branch edit\n"]);

    await write(worktree.cwd, { "app.ts": original });
    expect((await land()).landed).toBe(true);
    expect(await sh(ui, "rev-parse", "feature")).toBe(uiTip);
    expect(await read(checkout, "button.ts")).toBe("branch edit\n");
    await expectSharedUntouched();
});

test("a branch that moved on is synced onto, and the next land stays uncommitted on top of it", async () => {
    const { work, worktrees, worktree, checkout, services, entry, land, moveFeature } = await setup();
    await write(worktree.cwd, { "agent.ts": "first\n" });
    await land();
    await commitAll(checkout, "the owner commits the first landing");
    const moved = await moveFeature("other.ts", "from elsewhere\n");
    const branchLines = await branchLinesOf(services, entry().placement);
    const recorded = entry().placement.repos;
    const following = recorded.map(({ repo, base, landedTip }) => ({ repo, base, landedTip, line: branchLines.get(repo)?.dir }));
    expect(await syncConversation(worktrees, ID, following, TITLE)).toMatchObject([{ repo: "root", onto: moved }]);
    // What it had landed is on the branch already, so it is not carried twice.
    expect(await headOf(worktree.cwd)).toBe(moved);
    await services.agents.recordWorktree(ID, recorded.map((composed) => (composed.repo === "root" ? { ...composed, base: moved } : composed)));

    await write(worktree.cwd, { "agent.ts": "first, then second\n" });
    expect((await land()).landed).toBe(true);
    expect(await sh(work, "rev-parse", "feature")).toBe(moved);
    expect(await read(checkout, "agent.ts")).toBe("first, then second\n");
});

test("a conflicting branch land leaves editable markers in the branch's checkout without moving its branch", async () => {
    const { work, worktree, checkout, land, moveFeature, expectSharedUntouched } = await setup();
    await write(worktree.cwd, { "app.ts": lines({ 3: "AGENT" }) });
    const moved = await moveFeature("app.ts", lines({ 3: "BRANCH" }));
    expect(await land()).toMatchObject({ landed: false, conflicts: [{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" }], clean: 0, mainBranch: "feature" }] });
    expect(await land("merge")).toMatchObject({ landed: true, resolving: [{ repo: "root", paths: ["app.ts"] }] });
    expect(await sh(work, "rev-parse", "feature")).toBe(moved);
    expect(await sh(checkout, "status", "--porcelain")).toBe("M app.ts");
    expect(await read(checkout, "app.ts")).toContain("<<<<<<<");
    await expectSharedUntouched();
});
