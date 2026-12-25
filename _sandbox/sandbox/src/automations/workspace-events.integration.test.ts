import type { Automation, WorkspaceEvent } from "@intentic/sandbox-contract/schemas/automations";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { drivenBy } from "../seams/turn-starter.testing.js";
import { automationDaemon, heldTurns } from "./automation-daemon.testing.js";
import { automationIdle } from "./fire/automation-fire.js";
import { mintConversationId } from "./fire/fire-sessions.js";
import { dispatchWorkspaceEvent } from "./workspace-events.js";

const TURN_SETTLED: Partial<Automation> = { trigger: { kind: "workspace", event: "turn.settled" } };

const event = (agentId: string, extra: Partial<WorkspaceEvent> = {}): WorkspaceEvent => ({
    event: "turn.settled",
    agentId,
    branch: `agent/${agentId}`,
    outcome: "landed",
    repos: [{ repo: "root", from: "abc123", dir: `/history/worktrees/${agentId}` }],
    ...extra,
});

// One chore `review` on every settled turn, whose own turns are held open until let go: how overlap is seen without a race.
const reviewing = async () => {
    const daemon = automationDaemon();
    await daemon.save("review", TURN_SETTLED);
    const held = heldTurns();
    const services = drivenBy(daemon.services, held.wake);
    return {
        ...daemon,
        ...held,
        settles: (agentId: string, extra?: Partial<WorkspaceEvent>) => dispatchWorkspaceEvent(services, event(agentId, extra)),
        // Which agents' turns have been reviewed so far, in order.
        reviewed: (count: number): Promise<void> => waitFor(() => expect(held.turns).toHaveLength(count), SETTLES),
        agents: () => held.turns.map((turn) => /"agentId":"([^"]+)"/.exec(turn.prompt)?.[1]),
    };
};

test("a chore wakes on the event it asked for, in the repos it asked for, with the event as its payload", async () => {
    const daemon = automationDaemon();
    await daemon.save("any", TURN_SETTLED);
    await daemon.save("off", { ...TURN_SETTLED, enabled: false });
    await daemon.save("landed", { trigger: { kind: "workspace", event: "agent.landed" } });
    await daemon.save("api", { trigger: { kind: "workspace", event: "turn.settled", repo: "api" } });
    await daemon.save("cron");
    expect(await dispatchWorkspaceEvent(daemon.services, event("a1"))).toEqual(["any"]);
    const inApi = event("a2", { repos: [{ repo: "api", from: "def456", dir: "/history/worktrees/a2/api" }] });
    expect(await dispatchWorkspaceEvent(daemon.services, inApi)).toEqual(["any", "api"]);
    await waitFor(() => expect(daemon.turns).toHaveLength(3), SETTLES);
    expect(daemon.prompts()[0]).toMatch(/^wake:any[^]*"agentId":"a1"/);
});

test("a chore never fires on the workspace event its own turn raised, only on another's", async () => {
    const chore = await reviewing();
    // Uses the minter itself, since recognizing its own fires is exactly what the id encodes.
    expect(await chore.settles(mintConversationId("review", Date.now()))).toEqual([]);
    expect(await chore.settles(mintConversationId("docs", Date.now()))).toEqual(["review"]);
    chore.releaseAll();
});

test("a burst queues, one turn at a time across chores: each agent reviewed once, as its newest event has it", async () => {
    const chore = await reviewing();
    await chore.settles("a1");
    await chore.reviewed(1);
    await chore.settles("a2", { outcome: "conflict" });
    await chore.settles("a3");
    // Supersedes a2's first event, which is still waiting.
    await chore.settles("a2", { outcome: "error" });
    await chore.save("docs", { ...TURN_SETTLED, enabled: true });
    expect(await chore.settles("a4")).toEqual(["review", "docs"]);
    expect(chore.turns).toHaveLength(1);

    chore.releaseAll();
    await chore.reviewed(5);
    expect(chore.agents().filter((agent) => agent !== "a4")).toEqual(["a1", "a2", "a3"]);
    expect(chore.agents().filter((agent) => agent === "a4")).toHaveLength(2);
    expect(chore.turns.find((turn) => turn.prompt.includes('"agentId":"a2"'))?.prompt).toContain('"outcome":"error"');
});

test("a chore disabled while its backlog waits does not run", async () => {
    const chore = await reviewing();
    await chore.settles("a1");
    await chore.reviewed(1);
    await chore.settles("a2");
    await chore.services.automations.setEnabled("review", false);
    chore.releaseAll();
    // The queue re-reads the manifest per event, so a disabled chore's backlog is abandoned, not run.
    await waitFor(async () => expect((await chore.get("review")).runs).toHaveLength(1), SETTLES);
    await automationIdle("review", chore.services);
    expect(chore.agents()).toEqual(["a1"]);
});
