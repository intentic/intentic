import { join } from "node:path";
import { defaultGit } from "@intentic/base/git";
import { unstubbed } from "@intentic/testing";
import { childActor } from "../../../auth/principal.js";
import { branchSha } from "../../../git/agent-refs.js";
import { AGENT_GIT_AUTHOR } from "../../../git-identity.js";
import { identity } from "../../../git/git.js";
import { commitWorktreeRemainder } from "../../../git/remote/root-repo.js";
import { EMPTY_TREE } from "../../../workspace/layout/git-layout.js";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import type { IsolatedAgent, RepoRecord } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { restoreLostSubmodules } from "../branch/lost-submodules.js";
import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import { landAgent } from "../land.js";
import { createLandStandings } from "../standing.js";
import { syncBeforeLand } from "../sync.js";
import { commitAll, headOf, landWorkspace, lines, logger, read, sh, write } from "./land-workspace.testing.js";

// 2026-12-21: a child's work went into its parent's checkout and its card read landed. The owner then landed the parent
// as one commit, and the child's card read `conflict`, its parent told the clash was "on `integra`", a nested repo the
// child never changed. What moved the child was not the parent's land: retiring the child's idle checkout had committed
// the removal of that repo's gitlink onto the child's branch (git/remote/root-repo.ts commitWorktreeRemainder), so its
// branch carried work past its landed tip, and the next land of it refused on that path. Real git over a temp workspace,
// through the parent's land, the commit of it and the parent's move onto that commit.

interface Family {
    readonly work: string;
    readonly worktrees: AgentWorktrees;
    readonly parent: string;
    readonly parentRepos: readonly RepoRecord[];
    readonly child: string;
    readonly childRepos: readonly RepoRecord[];
}

// A workspace, optionally with a nested repo its root declares as a submodule; a parent whose uncommitted work a spawn
// checkpointed (checkpoint-worktree.ts), and a child cut from that checkpoint in every repo the parent carries.
const family = async (nested: boolean): Promise<Family> => {
    const { work, worktrees } = await landWorkspace({ "data.json": lines(), "other.json": lines() });
    if (nested) {
        const inner = join(work, "integra");
        await write(inner, { "lib.ts": "inner\n" });
        await sh(inner, "init", "-q", "--initial-branch=main");
        await commitAll(inner);
        await write(work, { ".gitmodules": '[submodule "integra"]\n\tpath = integra\n\turl = https://example.invalid/integra.git\n' });
        // Root's excludes hide every repo inside it; a declared submodule is recorded all the same.
        await sh(work, "add", "-f", "integra");
        await commitAll(work);
    }
    const { cwd: parent, repos: parentRepos } = await worktrees.ensure("p1", []);
    await write(parent, { "other.json": lines({ 3: "PARENT" }) });
    await commitWorktreeRemainder("root", parent, "Agent: before starting c1", work);
    const cut = await Promise.all(parentRepos.map(async ({ repo }) => ({ repo, base: await headOf(worktrees.worktreeDir("p1", repo)) })));
    const { cwd: child, repos: childRepos } = await worktrees.ensure("c1", [], cut);
    return { work, worktrees, parent, parentRepos, child, childRepos };
};

// The child's record as the daemon files it: started by its parent, cut from the parent's checkout.
const childEntry = (repos: readonly RepoRecord[], more: { readonly landedInto?: string; readonly conflicts?: IsolatedAgent["landing"]["conflicts"] } = {}): IsolatedAgent => {
    const agent = isolatedAgent(repos, { id: "c1", identity: { startedBy: childActor("p1") }, landing: more.conflicts === undefined ? {} : { conflicts: more.conflicts } });
    return { ...agent, placement: { ...agent.placement, parent: "p1", ...opt("landedInto", more.landedInto) } };
};

// The child's branch brought onto its parent's checkout, as its turn's close and a press both do first; the record with
// each repo's `base` where it now sits.
const followParent = async (worktrees: AgentWorktrees, repos: readonly RepoRecord[]): Promise<readonly RepoRecord[]> =>
    syncBeforeLand(worktrees, { id: "c1", repos }, async () => undefined, { kind: "parent", parent: "p1" });

// The owner's land of the parent as one commit on the main line, then the parent's next turn opening: its branch moves
// onto that commit, so every commit the child was cut from and landed onto leaves the parent's history.
const landParentAsOneCommit = async ({ work, worktrees, parentRepos }: Family): Promise<readonly RepoRecord[]> => {
    const landed = await landAgent(worktrees, isolatedAgent(parentRepos, { id: "p1" }));
    expect({ landed: landed.landed, conflicts: landed.conflicts }).toEqual({ landed: true, conflicts: undefined });
    const squash = await commitAll(work, "the parent's work, one commit");
    const moved = await syncBeforeLand(worktrees, { id: "p1", repos: landed.repos }, async () => undefined);
    expect(await headOf(worktrees.worktreeDir("p1", "root"))).toBe(squash);
    return moved;
};

const standingOf = async (worktrees: AgentWorktrees, parentRepos: readonly RepoRecord[], child: IsolatedAgent): Promise<string> => {
    const standings = createLandStandings(worktrees);
    await standings.refresh([isolatedAgent(parentRepos, { id: "p1" }), child]);
    return standings.of("c1");
};

test("a child landed into its parent stays landed, clashing with nothing, once the parent is landed as one commit", async () => {
    const fixture = await family(false);
    const { worktrees, parent, child } = fixture;
    await write(child, { "data.json": lines({ 10: "CHILD" }) });
    await write(parent, { "other.json": lines({ 3: "PARENT", 12: "PARENT" }) });
    const landed = await landAgent(worktrees, childEntry(await followParent(worktrees, fixture.childRepos)), "check", "outstanding", "p1");
    expect({ landed: landed.landed, changed: landed.changed, files: landed.diff.files }).toEqual({ landed: true, changed: true, files: 1 });
    // The parent keeps working, on the child's file too, and is landed.
    await write(parent, { "data.json": lines({ 10: "CHILD, then PARENT", 11: "PARENT" }) });
    const parentRepos = await landParentAsOneCommit(fixture);
    const settled = childEntry(landed.repos, { landedInto: "p1" });

    expect(await standingOf(worktrees, parentRepos, settled)).toBe("landed");
    // Judged again without writing, as a card's books are: nothing of the parent's own checkpointed work is the child's.
    const measured = await landAgent(worktrees, settled, "measure", "outstanding", "p1");
    expect({ changed: measured.changed, held: measured.held, conflicts: measured.conflicts, files: measured.diff.files }).toEqual({ changed: false, held: undefined, conflicts: undefined, files: 1 });
    // Pressed: its branch follows the parent first, and the land finds nothing left to bring.
    const pressed = await landAgent(worktrees, childEntry(await followParent(worktrees, landed.repos), { landedInto: "p1" }), "check", "outstanding", "p1");
    expect({ landed: pressed.landed, changed: pressed.changed, conflicts: pressed.conflicts }).toEqual({ landed: true, changed: false, conflicts: undefined });
    expect(await sh(parent, "status", "--porcelain")).toBe("");
    expect(await read(parent, "data.json")).toBe(lines({ 10: "CHILD, then PARENT", 11: "PARENT" }));
});

test("a held child's clash still names its own file alone after the parent is landed as one commit", async () => {
    const fixture = await family(false);
    const { worktrees, parent, child } = fixture;
    await write(child, { "data.json": lines({ 10: "CHILD" }) });
    await write(parent, { "data.json": lines({ 10: "PARENT" }) });
    const held = await landAgent(worktrees, childEntry(await followParent(worktrees, fixture.childRepos)), "check", "outstanding", "p1");
    expect(held.conflicts?.flatMap(({ repo, paths }) => paths.map(({ path }) => `${repo}:${path}`))).toEqual(["root:data.json"]);
    const parentRepos = await landParentAsOneCommit(fixture);
    const stranded = childEntry(held.repos, { conflicts: held.conflicts });

    expect(await standingOf(worktrees, parentRepos, stranded)).toBe("conflict");
    const pressed = await landAgent(worktrees, childEntry(await followParent(worktrees, held.repos), { conflicts: held.conflicts }), "check", "outstanding", "p1");
    // Its one file, measured from the parent commit it sits on: never other.json, which the parent's checkpoint changed.
    expect({ landed: pressed.landed, files: pressed.diff.files }).toEqual({ landed: false, files: 1 });
    expect(pressed.conflicts?.flatMap(({ repo, paths }) => paths.map(({ path, reason }) => `${repo}:${path}:${reason}`))).toEqual(["root:data.json:diverged"]);
    expect(await read(parent, "data.json")).toBe(lines({ 10: "PARENT" }));
});

test("retiring a landed child's checkout leaves its branch at its landed tip, a nested repo it never changed included", async () => {
    const fixture = await family(true);
    const { work, worktrees, parent, child } = fixture;
    expect(fixture.childRepos.map(({ repo }) => repo)).toEqual(["root", "integra"]);
    await write(child, { "data.json": lines({ 10: "CHILD" }) });
    const landed = await landAgent(worktrees, childEntry(await followParent(worktrees, fixture.childRepos)), "check", "outstanding", "p1");
    const landedTip = landed.repos.find(({ repo }) => repo === "root")?.landedTip;
    expect({ landed: landed.landed, files: landed.diff.files, tip: landedTip }).toEqual({ landed: true, files: 1, tip: await headOf(child) });
    const settled = childEntry(landed.repos, { landedInto: "p1" });

    // The idle sweep (child-checkout-retirement.ts): the nested checkout goes first, then the root one around it.
    await worktrees.retire("c1", landed.repos, "the child");

    // Nothing the child wrote was left to commit, and the nested repo's folder going with its checkout is no edit of its.
    expect(await branchSha(work, "agent/c1", defaultGit)).toBe(landedTip);
    expect(await standingOf(worktrees, fixture.parentRepos, settled)).toBe("landed");

    await write(parent, { "data.json": lines({ 10: "CHILD, then PARENT" }) });
    const parentRepos = await landParentAsOneCommit(fixture);
    expect(await standingOf(worktrees, parentRepos, settled)).toBe("landed");
    // A press on its card now: nothing to bring, and no repo named as clashing.
    const pressed = await landAgent(worktrees, settled, "check", "outstanding", "p1");
    expect({ landed: pressed.landed, changed: pressed.changed, conflicts: pressed.conflicts, files: pressed.diff.files }).toEqual({ landed: true, changed: false, conflicts: undefined, files: 1 });
});

// The branches retired before that fix: each still ends on the commit that took the nested repo's gitlink out. On
// 2026-12-22 one sandbox's board held sixteen of them asking to be landed, and the press on one did nothing, every time.
describe("a branch that already recorded the nested repo as deleted", () => {
    // The child's work landed in its parent and its checkout was put away the old way.
    const poisoned = async (): Promise<Family & { readonly settled: IsolatedAgent; readonly landedTip: string }> => {
        const fixture = await family(true);
        const { work, worktrees, child } = fixture;
        await write(child, { "data.json": lines({ 10: "CHILD" }) });
        const landed = await landAgent(worktrees, childEntry(await followParent(worktrees, fixture.childRepos)), "check", "outstanding", "p1");
        await worktrees.retire("c1", landed.repos, "the child");
        const landedTip = await branchSha(work, "agent/c1", defaultGit);
        const scratch = join(work, "..", "phantom");
        await sh(work, "worktree", "add", "-q", "--detach", scratch, landedTip!);
        await sh(scratch, "update-index", "--force-remove", "integra");
        await sh(scratch, "commit", "-q", "-m", "Agent: the child");
        const [ref] = (await sh(work, "for-each-ref", "--format=%(refname)", "refs/heads/agent/c1", "refs/agent/c1")).split("\n");
        await sh(work, "update-ref", ref!, await headOf(scratch));
        await sh(work, "worktree", "remove", "--force", scratch);
        return { ...fixture, settled: childEntry(landed.repos, { landedInto: "p1" }), landedTip: landedTip! };
    };

    test("is refused once as a clash of its own, never as the owner's edits that nobody made", async () => {
        const { work, worktrees, parentRepos, settled } = await poisoned();
        expect(await standingOf(worktrees, parentRepos, settled)).toBe("ready");

        const pressed = await landAgent(worktrees, settled, "check", "outstanding");

        expect(pressed.conflicts?.flatMap(({ paths }) => paths)).toEqual([{ path: "integra", reason: "diverged" }]);
        expect(await read(work, "integra/lib.ts")).toBe("inner\n");
        // The refusal stands, so the card does not offer the same press again.
        expect(await standingOf(worktrees, [], childEntry(pressed.repos, { conflicts: pressed.conflicts }))).not.toBe("ready");
    });

    test("gets it back as the sandbox starts, and holds nothing past its last land", async () => {
        const { work, worktrees, parentRepos, settled, landedTip } = await poisoned();
        let refreshed = 0;
        const services = {
            agentWorktrees: worktrees,
            agents: unstubbed<Services["agents"]>("agents", {
                // SAFETY: the pass reads a card's id alone.
                list: () => [{ id: "c1" }] as ReturnType<Services["agents"]["list"]>,
                entry: () => settled,
                refreshStandings: async () => void (refreshed += 1),
            }),
            conversations: unstubbed<Services["conversations"]>("conversations", { withLandLock: async (_id, task) => task() }),
        };

        await restoreLostSubmodules(services, logger);

        const healed = await branchSha(work, "agent/c1", defaultGit);
        expect(await sh(work, "diff", "--name-only", landedTip, healed!)).toBe("");
        expect({ standing: await standingOf(worktrees, parentRepos, settled), refreshed }).toEqual({ standing: "landed", refreshed: 1 });
        const pressed = await landAgent(worktrees, settled, "check", "outstanding", "p1");
        expect({ landed: pressed.landed, changed: pressed.changed, conflicts: pressed.conflicts }).toEqual({ landed: true, changed: false, conflicts: undefined });
        // Nothing left to repair: the next start moves no branch.
        await restoreLostSubmodules(services, logger);
        expect({ tip: await branchSha(work, "agent/c1", defaultGit), refreshed }).toEqual({ tip: healed, refreshed: 1 });
    });
});

// Until 2026-12-26 a rebuilt checkout of the nested repo came back without its files, and the sync before the turn
// committed that onto the branch, over the work retiring had just kept.
test("a put-away branch that says every file of the nested repo was deleted gets them back as the sandbox starts", async () => {
    const { work, worktrees, child, childRepos } = await family(true);
    const inner = join(work, "integra");
    await write(join(child, "integra"), { "new.ts": "CHILD\n" });
    await worktrees.retire("c1", childRepos, "the child");
    const kept = await branchSha(inner, "agent/c1", defaultGit);
    const emptied = (await defaultGit(inner, [...identity(AGENT_GIT_AUTHOR), "commit-tree", EMPTY_TREE, "-p", kept!, "-m", "Agent: the child"])).stdout.trim();
    await sh(inner, "update-ref", "refs/agent/c1", emptied);
    let refreshed = 0;
    const services = {
        agentWorktrees: worktrees,
        agents: unstubbed<Services["agents"]>("agents", {
            // SAFETY: the pass reads a card's id alone.
            list: () => [{ id: "c1" }] as ReturnType<Services["agents"]["list"]>,
            entry: () => childEntry(childRepos),
            refreshStandings: async () => void (refreshed += 1),
        }),
        conversations: unstubbed<Services["conversations"]>("conversations", { withLandLock: async (_id, task) => task() }),
    };

    await restoreLostSubmodules(services, logger);

    const healed = await branchSha(inner, "agent/c1", defaultGit);
    expect(await sh(inner, "diff", "--name-status", "main", healed!)).toBe("A\tnew.ts");
    expect({ over: await sh(inner, "rev-parse", `${healed}^`), refreshed }).toEqual({ over: emptied, refreshed: 1 });
    // Nothing left to repair: the next start moves no branch.
    await restoreLostSubmodules(services, logger);
    expect({ tip: await branchSha(inner, "agent/c1", defaultGit), refreshed }).toEqual({ tip: healed, refreshed: 1 });
});
