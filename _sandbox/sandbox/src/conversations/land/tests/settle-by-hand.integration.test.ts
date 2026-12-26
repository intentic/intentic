import { isolatedAgent } from "../../registry/agents-store.testing.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import type { LandOutcome } from "../land.js";
import { settleByHand } from "../land-by-hand.js";
import { createLandStandings } from "../standing.js";
import { commitFiles, headOf, landConversation, logger, sh } from "./land-workspace.testing.js";

// 2026-10-20: a parent brought a held child's work in by hand, adapting it on the way (both sides of a clash kept, a
// version renumbered), and landed. Nothing about the child's content was in main as it stood, so the child read
// `conflict` for good; Discard, which deletes it, was the only press that cleared it.

const report = [{ repo: "root", paths: [{ path: "version.ts", reason: "diverged" as const }], clean: 0 }];

const standingOf = async (worktrees: AgentWorktrees, entry: IsolatedAgent): Promise<string> => {
    const standings = createLandStandings(worktrees);
    await standings.refresh([entry]);
    return standings.of(entry.id);
};

// The registry's one land write, kept to read back, over the one entry it holds; no parent, so the work was headed for
// the main tree. The lease runs its task at once: nothing else lands here.
const books = (worktrees: AgentWorktrees, held: IsolatedAgent): { deps: Parameters<typeof settleByHand>[0]; recorded: LandOutcome[] } => {
    const recorded: LandOutcome[] = [];
    return {
        recorded,
        deps: {
            agents: {
                entry: (id) => (id === held.id ? held : undefined),
                recordLanded: async (_id, outcome) => {
                    recorded.push(outcome);
                },
            },
            conversations: { withLandLease: (_id, task) => task() },
            agentWorktrees: worktrees,
            logger,
        },
    };
};

const version = (number: string) => ({ "version.ts": `export const VERSION = "${number}";\n` });

test("work adapted on its way in is still a conflict to the probe; settling it files it as landed, writes nothing, and later work is outstanding again", async () => {
    // The child claims 2.33.0; the parent's merge kept another child's claim to it and renumbered this one's to 2.34.0.
    const { work, worktrees, cwd, conversation } = await landConversation(version("2.32.0"));
    const tip = await commitFiles(cwd, version("2.33.0"), "agent work");
    const head = await commitFiles(work, version("2.34.0"), "merged by hand, renumbered");
    const stranded = isolatedAgent(conversation.repos, { landing: { conflicts: report } });
    expect(await standingOf(worktrees, stranded)).toBe("conflict");

    const { deps, recorded } = books(worktrees, stranded);
    expect(await settleByHand(deps, stranded.id)).toEqual({ settled: true, repos: ["root"] });

    expect(recorded).toHaveLength(1);
    const outcome = recorded[0]!;
    expect(outcome).toMatchObject({ landed: true, changed: false, advanced: true, conflicts: [] });
    expect(outcome.into).toBeUndefined();
    expect(outcome.repos).toEqual([{ repo: "root", base: conversation.repos[0]!.base, landedTip: tip, landedAt: expect.any(Number) }]);
    // Nothing written: main is where the person left it, and the branch keeps its commit.
    expect(await headOf(work)).toBe(head);
    expect(await sh(work, "status", "--porcelain")).toBe("");
    expect(await sh(work, "rev-parse", "agent/c1")).toBe(tip);

    const settled = isolatedAgent(outcome.repos, { landing: { conflicts: outcome.conflicts ?? [] } });
    expect(await standingOf(worktrees, settled)).toBe("landed");
    await commitFiles(cwd, { "later.ts": "written after the settle\n" }, "later work");
    expect(await standingOf(worktrees, settled)).toBe("ready");
});

// 2026-12-25: a parent settled a child it had just cherry-picked. The probe found the work in by content, so nothing was
// recorded, and once main had moved on the child's next turn clashed over work that had been in it for thirteen hours.
test("settled while its work still reads as there, it stays landed once main moves on over it", async () => {
    const { work, worktrees, cwd, conversation } = await landConversation(version("2.32.0"));
    const tip = await commitFiles(cwd, version("2.33.0"), "agent work");
    await commitFiles(work, version("2.33.0"), "brought in by hand");
    const held = isolatedAgent(conversation.repos, { landing: { conflicts: report } });
    expect(await standingOf(worktrees, held)).toBe("landed");

    const { deps, recorded } = books(worktrees, held);
    expect(await settleByHand(deps, held.id)).toEqual({ settled: true, repos: ["root"] });
    await commitFiles(work, version("2.40.0"), "main moves on");
    expect(await standingOf(worktrees, held)).toBe("conflict");
    expect(recorded[0]!.repos[0]?.landedTip).toBe(tip);
    expect(await standingOf(worktrees, isolatedAgent(recorded[0]!.repos))).toBe("landed");
});

test("a card that holds nothing records nothing", async () => {
    const { worktrees, conversation } = await landConversation();
    const { deps, recorded } = books(worktrees, isolatedAgent(conversation.repos));
    expect(await settleByHand(deps, "c1")).toEqual({ settled: false });
    expect(await settleByHand(deps, "nobody")).toEqual({ settled: false });
    expect(recorded).toEqual([]);
});
