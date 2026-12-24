import type { ParkedRequest } from "@intentic/sandbox-contract/events/requests";
import { parkedCards } from "../../../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { permissionAnswer, restoreParkedCard } from "./restored-offers.js";

// A card put back after a restart answers to the rules it went up with, read off its own frame, and its answer is acted
// on by whoever owns it, once.

type PermissionRequest = Extract<ParkedRequest, { kind: "permission" }>;
const permission = (over: Partial<PermissionRequest> = {}): PermissionRequest => ({ kind: "permission", requestId: "r-1", toolName: "omen__run_command", ...over });

// The cards of a fleet whose conversation c-1 holds "allow everything in this conversation".
const standingYes = () =>
    parkedCards(memoryFleet().conversations, { allowed: async (conversationId, hardRule) => !hardRule && conversationId === "c-1", allow: async () => {}, failed: () => {} });

describe("a card put back after a restart", () => {
    // 2026-10-20: a hard rule's card came back without its `alwaysAsks`, and the conversation's standing yes answered it.
    it("still always asks when its frame says so: the conversation's standing yes answers only the other", async () => {
        const cards = standingYes();
        const controller = new AbortController();
        const hard = restoreParkedCard(cards, permission({ requestId: "hard", alwaysAsks: true }), "c-1", undefined).wait(controller.signal);
        const plain = restoreParkedCard(cards, permission({ requestId: "plain" }), "c-1", undefined).wait(controller.signal);
        expect((await plain).reply).toMatchObject({ kind: "permission", requestId: "plain", decision: "everything" });
        // Asked first, so the standing yes would have reached it by now.
        controller.abort();
        expect((await hard).resolved.reply).toBeUndefined();
    });

    // A build from before a gate's ask was a need parked its card; the current release may leave one behind.
    it("answers a loosened guard's only to the owner", async () => {
        const cards = standingYes();
        const settled = restoreParkedCard(cards, permission({ requestId: "guard", toolName: "secrets.hosts" }), "c-1", "owner@example.com").wait(new AbortController().signal);
        const yes = { kind: "permission", requestId: "guard", decision: "once" } as const;
        expect(cards.resolve(yes, { email: "someone@example.com", tier: "maintainer" })).toEqual({ refused: "Only the owner (owner@example.com) can loosen a secret's host guard." });
        expect(cards.resolve(yes, { email: "owner@example.com", tier: "owner" })).toBe("settled");
        expect((await settled).reply).toMatchObject({ decision: "once" });
    });
});

describe("what a restored permission card's answer starts", () => {
    // A held child start's card answers the start, which its own record carries on with: the turn told to make the call
    // again started the child a second time.
    it("tells the turn a held child start is under way, and grants no call to make again", () => {
        const spawn = permission({ toolName: "agents.spawn", child: { move: "spawn", provider: "claude", model: "claude-sonnet-4-6", task: "Port the parser" } });
        expect(permissionAnswer(spawn, { kind: "permission", requestId: "r-1", decision: "once" })).toEqual({
            words: 'The owner allowed the subagent start you asked for ("Port the parser"): it starts by itself and its report reaches you when it ends. Do not start it again.',
            grant: false,
        });
    });

    it("grants any other call once, to make again, and a deny with a note redirects while a bare one ends the turn", () => {
        expect(permissionAnswer(permission(), { kind: "permission", requestId: "r-1", decision: "always" })).toEqual({
            words: "The user allowed omen__run_command: run it and continue where the session left off.",
            grant: true,
        });
        expect(permissionAnswer(permission(), { kind: "permission", requestId: "r-1", decision: "deny", feedback: " use the staging box " })).toEqual({ words: "use the staging box", grant: false });
        expect(permissionAnswer(permission(), { kind: "permission", requestId: "r-1", decision: "deny" })).toEqual({ words: undefined, grant: false });
    });
});
