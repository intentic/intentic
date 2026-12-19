import { experimentArm } from "@intentic/agent-context/experiments";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { withHoldouts } from "./experiments.testing.js";
import { armKeyOf, type ConversationEntry, premiseOf, type TurnRuntime } from "./turn-premise.js";

// Whether the premise sends the map: the arm decides where one was drawn, the switch where none was.

const conversationIn = (salt: string, arm: boolean): string => {
    const id = Array.from({ length: 64 }, (_, index) => `conversation-${index}`).find((each) => experimentArm(salt, each, 0.5) === arm);
    if (id === undefined) {
        throw new Error(`no conversation draws ${String(arm)} under ${salt}`);
    }
    return id;
};

const RUNTIME: TurnRuntime = { provider: "claude", harness: "claude-code", capabilities: capabilitiesOf("claude", "claude-code"), conversationTurns: 0 };

// Under the shares of conversations held out, as INTENTIC_EXPERIMENT_HOLDOUTS names them (experiments.testing.ts).
const premise = (settings: object, conversationId: string | undefined, holdouts = "*=0") =>
    withHoldouts(holdouts, () =>
        premiseOf(
            { entry: undefined, settings: SandboxSettingsSchema.parse(settings), roles: [], areas: [] },
            { prompt: "hi", ...(conversationId === undefined ? {} : { conversationId }) } as AgentTurn,
            RUNTIME,
        ),
    );

test.each([
    ["a treated conversation", "workspaceMap=0.5", conversationIn("workspace-map-or-none", true), true],
    ["a held-out conversation", "workspaceMap=0.5", conversationIn("workspace-map-or-none", false), false],
    ["a sandbox measuring nothing", "*=0", "conversation-0", true],
] as const)("%s is sent the map on its opening turn only if its arm says so", (_case, holdouts, conversationId, sent) => {
    expect(premise({ workspaceMap: true }, conversationId, holdouts).send.map).toBe(sent);
});

test("with the switch off neither arm is sent a map", () => {
    expect(premise({ workspaceMap: false }, conversationIn("workspace-map-or-none", true), "workspaceMap=0.5").send.map).toBe(false);
});

// A spawned child opens on its parent's long brief and goes unmapped; a fresh session hangs under its origin the same
// way, but a person wrote its opening, so it is mapped like any person's conversation.
test("a spawned child is not sent the map, a fresh session on another conversation's work is", () => {
    const opening: AgentTurn = { prompt: "hi", conversationId: "conversation-0" };
    const mapFor = (identity: ConversationEntry["identity"]): boolean =>
        premiseOf(
            {
                entry: { id: "conversation-0", totals: { costUsd: 0, inputTokens: 0, outputTokens: 0, turns: 0, toolUses: 0, subagents: 0 }, profile: { provider: "claude", harness: "claude-code" }, identity },
                settings: SandboxSettingsSchema.parse({ workspaceMap: true }),
                roles: [],
                areas: [],
            },
            opening,
            RUNTIME,
        ).send.map;
    expect(mapFor({ startedBy: "agent:origin-1" })).toBe(false);
    expect(mapFor({ startedBy: "agent:origin-1", fresh: { of: "origin-1", kind: "review", at: 1 } })).toBe(true);
});

// A spawned child draws its prompt and tool-loading arms for the tree it hangs in, so it composes the prompt its parent
// cached (child-prompt-parity.test.ts); a review a person opened is a conversation of its own.
test("the arms are drawn for the top of the tree a conversation hangs in", () => {
    const chain: readonly Pick<ConversationEntry, "id" | "identity">[] = [
        { id: "lead", identity: { startedBy: "ada@example.com" } },
        { id: "kid", identity: { startedBy: "agent:lead" } },
        { id: "grandkid", identity: { startedBy: "agent:kid" } },
        { id: "review", identity: { startedBy: "agent:kid", fresh: { of: "kid", kind: "review", at: 1, by: "lead" } } },
        { id: "opened", identity: { startedBy: "agent:kid", fresh: { of: "kid", kind: "review", at: 1 } } },
        { id: "orphan", identity: { startedBy: "agent:gone" } },
        { id: "loop", identity: { startedBy: "agent:loop" } },
    ];
    const records = new Map(chain.map((record) => [record.id, record]));
    const keyOf = (id: string): string | undefined => armKeyOf(records.get(id), (up) => records.get(up));
    expect(["lead", "kid", "grandkid", "review"].map(keyOf)).toEqual(["lead", "lead", "lead", "lead"]);
    expect(keyOf("opened")).toBe("opened");
    // A parent whose record is gone is still the last id named; a record naming itself cannot hold the turn.
    expect(keyOf("orphan")).toBe("gone");
    expect(keyOf("loop")).toBe("loop");
    expect(armKeyOf(undefined, () => undefined)).toBeUndefined();

    // A child whose own id draws the other arm composes its root's.
    const root = conversationIn("stable-system-prompt", true);
    const child = conversationIn("stable-system-prompt", false);
    const drawn = (armKey: string | undefined) =>
        withHoldouts("*=0,stablePrompt=0.5", () =>
            premiseOf({ entry: undefined, settings: SandboxSettingsSchema.parse({}), roles: [], areas: [], armKey }, { prompt: "hi", conversationId: child }, RUNTIME),
        );
    expect(drawn(undefined).stablePrompt).toBe(false);
    expect(drawn(root)).toMatchObject({ stablePrompt: true, arms: { stablePrompt: true } });
});
