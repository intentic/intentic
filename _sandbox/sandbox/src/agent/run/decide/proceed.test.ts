import { resolveGuardrail } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import type { PersistedAgent } from "../../../conversations/registry/agents-store.js";
import { proceedsWithoutAsking } from "./proceed.js";

// Whose answer a turn proceeds by: its own, else the nearest one up the conversations that started it, else the owner's
// guardrails (`agents.questions`: Comfort allows, Secure asks). A subagent of a parent switched on for the night
// proceeds too, with nothing written into its prompt.

type Entry = Pick<PersistedAgent, "postures" | "identity">;

const entry = (proceed: boolean | undefined, startedBy?: string): Entry => ({
    postures: proceed === undefined ? {} : { proceed },
    identity: startedBy === undefined ? {} : { startedBy },
});

const lookup =
    (entries: Record<string, Entry>) =>
    (id: string): Entry | undefined =>
        entries[id];

// What `agents.questions` resolves to under each posture with nothing set for it (policy/guardrails/resolve.ts).
const SECURE = resolveGuardrail(GuardrailsSchema.parse({ posture: "secure" }), "agents.questions").rule;
const COMFORT = resolveGuardrail(GuardrailsSchema.parse({ posture: "comfort" }), "agents.questions").rule;

describe("proceeding without asking", () => {
    it("follows the guardrails when nothing says otherwise: Comfort proceeds, Secure asks", () => {
        expect(proceedsWithoutAsking(SECURE, entry(undefined), lookup({}))).toBe(false);
        expect(proceedsWithoutAsking(COMFORT, entry(undefined), lookup({}))).toBe(true);
        expect(proceedsWithoutAsking(COMFORT, undefined, lookup({}))).toBe(true);
        // The owner's own answer for the use case wins over the posture's.
        const asked = resolveGuardrail(GuardrailsSchema.parse({ posture: "comfort", useCases: { "agents.questions": "ask" } }), "agents.questions").rule;
        expect(proceedsWithoutAsking(asked, entry(undefined), lookup({}))).toBe(false);
    });

    it("takes the conversation's own answer over the guardrails', either way", () => {
        expect(proceedsWithoutAsking(SECURE, entry(true), lookup({}))).toBe(true);
        expect(proceedsWithoutAsking(COMFORT, entry(false), lookup({}))).toBe(false);
    });

    it("carries a parent's answer to its subagents, and theirs, unless one says otherwise", () => {
        const fleet = lookup({ parent: entry(true), child: entry(undefined, "agent:parent"), opted: entry(false, "agent:parent") });
        expect(proceedsWithoutAsking(SECURE, entry(undefined, "agent:child"), fleet)).toBe(true);
        expect(proceedsWithoutAsking(COMFORT, entry(undefined, "agent:opted"), fleet)).toBe(false);
        // A person who started it is no conversation to inherit from.
        expect(proceedsWithoutAsking(SECURE, entry(undefined, "owner@acme.dev"), fleet)).toBe(false);
    });

    it("stops climbing a loop in the records and falls back to the guardrails", () => {
        const loop = lookup({ a: entry(undefined, "agent:b"), b: entry(undefined, "agent:a") });
        expect(proceedsWithoutAsking(COMFORT, entry(undefined, "agent:a"), loop)).toBe(true);
        expect(proceedsWithoutAsking(SECURE, entry(undefined, "agent:a"), loop)).toBe(false);
    });
});
