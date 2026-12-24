import { AgentPickSchema, PickServingSchema, ServingPickedSchema } from "./agent-pick.js";
import { AgentSummarySchema } from "./agents.js";
import { PlacementQuerySchema } from "./providers/capacity.js";

// A pick is sent once, kept by the sandbox and drawn back by every window off the card (AgentSummary.picked), so it must
// survive both ways whole: a key the schema strips is a choice the person made and nothing runs on.

const WHOLE = { agent: "claude", harness: "native", model: "claude-opus-5-5", effort: "high", account: "acct-b" } as const;

describe("a pick on the wire", () => {
    test.each([
        ["everything named", WHOLE],
        ["a provider alone, the rest left to the conversation", { agent: "codex", harness: "native" }],
        ["an API key's endpoint", { agent: "endpoint/anthropic", harness: "native", model: "claude-opus-5-5" }],
    ] as const)("goes out, comes back and stands on the card as it was made: %s", (_name, pick) => {
        const sent = JSON.parse(JSON.stringify(pick)) as unknown;
        expect(PickServingSchema.parse({ conversationId: "c1", ...pick })).toEqual({ conversationId: "c1", ...pick });
        expect(ServingPickedSchema.parse({ picked: sent })).toEqual({ picked: pick });
        expect(AgentSummarySchema.pick({ picked: true }).parse({ picked: sent })).toEqual({ picked: pick });
    });

    test("says which conversation, provider and loop, or is refused", () => {
        expect(PickServingSchema.safeParse(WHOLE).success).toBe(false);
        expect(PickServingSchema.safeParse({ ...WHOLE, conversationId: "" }).success).toBe(false);
        expect(AgentPickSchema.safeParse({ agent: "claude" }).success).toBe(false);
        expect(AgentPickSchema.safeParse({ harness: "native" }).success).toBe(false);
    });

    test("is absent from a card nobody picked on, and from an older sandbox's", () => {
        expect(AgentSummarySchema.pick({ picked: true }).parse({})).toEqual({});
    });
});

describe("asking where a turn that remembers an account would run", () => {
    test("names the account only where the conversation has one, and never as an empty string", () => {
        expect(PlacementQuerySchema.parse({ provider: "claude", model: "", account: "acct-a" })).toEqual({ provider: "claude", model: "", account: "acct-a" });
        expect(PlacementQuerySchema.parse({ provider: "claude", model: "" })).toEqual({ provider: "claude", model: "" });
        expect(PlacementQuerySchema.safeParse({ provider: "claude", model: "", account: "" }).success).toBe(false);
    });
});
