import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { beginTurn } from "../../conversations/actor/conversation-actors.testing.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { recordProviderFailure, recordProviderSuccess } from "../../usage/serviceability/provider-health.js";
import { WAIT_FOR_RESEND_MS, laterRungs, movesMarked, moveWakeOnward, movesOnward, wakeEnding, wakePostures } from "./wake-fallback.js";

// A wake nobody watches answers its own spent allowance: it goes again at a near reset, and moves onto the next open
// rung of its automation's ladder when no near reset answers.

const NOW = Date.UTC(2026, 9, 19, 19, 7);
const SONNET: ModelPin = { provider: "claude", model: "claude-sonnet-5-5" };
const OPUS_48: ModelPin = { provider: "cursor", model: "claude-opus-4-8" };
const SOL: ModelPin = { provider: "codex", model: "gpt-6.1-sol", effort: "medium" };
const CURSOR_OPUS: ModelPin = { provider: "cursor", model: "claude-opus-5-5" };
const LADDER = [SONNET, OPUS_48, SOL, CURSOR_OPUS];

test("a wake on an account it names opens answering a spent allowance itself where the sandbox would wait for a press", () => {
    expect(wakePostures("wait", true)).toEqual({ limit: "resend", stopped: "retry" });
    // A sandbox already answering by itself is inherited as it stands.
    expect(wakePostures("move", true)).toEqual({ stopped: "retry" });
    expect(wakePostures("resend", true)).toEqual({ stopped: "retry" });
});

// 2026-12-16: an x-grow wake refused by the one spent Devin account of eleven went down its ladder to Claude Haiku.
test("a wake on an account the sandbox picked moves a spent allowance onto another of the provider's accounts first", () => {
    expect(wakePostures("wait", false)).toEqual({ limit: "move", stopped: "retry" });
    expect(wakePostures("resend", false)).toEqual({ limit: "move", stopped: "retry" });
    expect(wakePostures("move", false)).toEqual({ stopped: "retry" });
});

test("the ladder answers an outage, and a spent allowance with no resend booked or one booked far off, and nothing else", () => {
    expect(movesOnward({ code: "provider-outage", autoResume: "scheduled", nextAt: (NOW + 30_000) / 1000 }, NOW)).toBe("outage");
    // Without the internet no other rung answers either, so the wake waits for that where it is.
    expect(movesOnward({ code: "provider-outage", offline: true, autoResume: "scheduled" }, NOW)).toBeUndefined();
    expect(movesOnward({ code: "rate_limit" }, NOW)).toBe("limit");
    expect(movesOnward({ code: "rate_limit", autoResume: "available" }, NOW)).toBe("limit");
    expect(movesOnward({ code: "rate_limit", autoResume: "scheduled", nextAt: (NOW + 3 * 60_000) / 1000 }, NOW)).toBeUndefined();
    expect(movesOnward({ code: "rate_limit", autoResume: "scheduled", nextAt: (NOW + WAIT_FOR_RESEND_MS + 60_000) / 1000 }, NOW)).toBe("limit");
    expect(movesOnward({ code: "agent-busy" }, NOW)).toBeUndefined();
    expect(movesOnward(undefined, NOW)).toBeUndefined();
    // A move onto another account of the same rung is booked: the ladder waits for it.
    expect(movesOnward({ code: "rate_limit", autoResume: "scheduled", moving: "sibling" }, NOW)).toBeUndefined();
});

test("only the rungs after the one that ran are candidates, in the ladder's order", () => {
    expect(laterRungs(LADDER, OPUS_48)).toEqual([SOL, CURSOR_OPUS]);
    expect(laterRungs(LADDER, CURSOR_OPUS)).toEqual([]);
    // A rung no longer on the ladder (the automation was edited since it fired) has nothing after it.
    expect(laterRungs(LADDER, { provider: "kimi", model: "kimi-k3" })).toEqual([]);
});

type Readiness = Awaited<ReturnType<Services["providerReadiness"]>>;
const NONE_READY: Readiness = { claude: false, codex: false, cursor: false, devin: false, gemini: false, grok: false, kimi: false, meta: false, zai: false };

const heldWake = async (ready: Partial<Readiness>, reason: "limit" | "outage" = "limit") => {
    const input = { conversationId: "wake", prompt: "run the x-engage job", agent: "cursor", harness: "native" as const, model: "claude-opus-4-8" };
    const fleet = memoryFleet();
    await fleet.agents.init();
    fleet.conversations.send("wake", {
        kind: "turn-held",
        held: reason === "limit" ? { input, reason, ran: false } : { input, reason, ran: false },
    }, 1);
    const pressed: ResumeRouting[] = [];
    const services = unstubbed<Services>("services", {
        conversations: fleet.conversations,
        providerReadiness: async (): Promise<Readiness> => ({ ...NONE_READY, ...ready }),
        usage: unstubbed<Services["usage"]>("usage", { turns: async () => [] }),
        providerModules: [],
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {} }),
        turns: unstubbed<Services["turns"]>("turns", {
            resume: async (_conversationId: string, routing?: ResumeRouting) => {
                if (routing !== undefined) {
                    pressed.push(routing);
                }
                return { id: "run-moved", async *frames() {} };
            },
        }),
    });
    return { services, pressed };
};

test("a refusal with no reset moves the held turn onto the next open rung, with that rung's own tier", async () => {
    // Codex is out, so the move steps over Sol to the rung after it.
    const { services, pressed } = await heldWake({ claude: true, cursor: true, codex: false });
    const moved = await moveWakeOnward(services, { conversationId: "wake", ladder: LADDER, ran: OPUS_48 }, { code: "rate_limit" }, NOW);
    expect(moved).toEqual({ rung: CURSOR_OPUS, run: "run-moved" });
    expect(pressed).toEqual([{ agent: "cursor", harness: "native", model: "claude-opus-5-5" }]);

    const { services: open, pressed: toSol } = await heldWake({ claude: true, cursor: true, codex: true });
    await moveWakeOnward(open, { conversationId: "wake", ladder: LADDER, ran: OPUS_48 }, { code: "rate_limit" }, NOW);
    expect(toSol).toEqual([{ agent: "codex", harness: "native", model: "gpt-6.1-sol", effort: "medium" }]);
});

// Sampled 2026-12-28: a wake refused on one rung stood as failed in Attention for the 0.7 s its ladder took to start the next.
test.each<[string, { readonly ran: ModelPin; readonly code: "rate_limit" | "claude-not-entitled" }, "resuming" | "error"]>([
    ["a refusal its ladder answers reads as going on", { ran: OPUS_48, code: "rate_limit" }, "resuming"],
    ["one on the ladder's last rung is the failure it is", { ran: CURSOR_OPUS, code: "rate_limit" }, "error"],
    ["a failure the ladder does not answer is the failure it is", { ran: OPUS_48, code: "claude-not-entitled" }, "error"],
])("%s from the turn's end, until the wake's ending is settled", async (_, { ran, code }, reads) => {
    const { agents, conversations } = memoryFleet();
    await agents.init();
    const given = movesMarked(conversations, { conversationId: "wake", ladder: LADDER, ran });
    await beginTurn(conversations, { conversationId: "wake", isolated: true, prompt: "run the x-engage job", profile: { agent: "cursor", harness: "native" } }, 1_000);
    await conversations.send("wake", { kind: "frame", frame: { kind: "error", code, message: "Provider refused." } }).settled;
    await conversations.send("wake", { kind: "settle" }, 1_100).settled;
    expect(agents.get("wake")?.status).toBe(reads);
    // No rung was open after all: the card says so.
    given();
    expect(agents.get("wake")?.status).toBe("error");
});

// 2026-12-25: an X reply wake went back to a Gemini model with no capacity for an hour, refused twelve times.
test("an outage moves the held turn onto the next open rung, one on a provider being waited out only where no other is", async () => {
    recordProviderFailure("cursor");
    recordProviderFailure("codex");
    const outage = { code: "provider-outage", autoResume: "scheduled", nextAt: (NOW + 30_000) / 1000 } as const;
    const wake = { conversationId: "wake", ladder: [OPUS_48, SOL, SONNET, CURSOR_OPUS], ran: OPUS_48 };
    try {
        const { services, pressed } = await heldWake({ claude: true, cursor: true, codex: true }, "outage");
        expect(await moveWakeOnward(services, wake, outage, NOW)).toEqual({ rung: SONNET, run: "run-moved" });
        expect(pressed).toEqual([{ agent: "claude", harness: "native", model: "claude-sonnet-5-5" }]);

        const { services: waiting } = await heldWake({ claude: false, cursor: true, codex: true }, "outage");
        expect((await moveWakeOnward(waiting, wake, outage, NOW))?.rung).toEqual(SOL);

        // Nothing open behind it: the provider's own wait still brings the turn back, and the run says so.
        const { services: alone } = await heldWake({}, "outage");
        expect(await wakeEnding(alone, wake, "No capacity.", { code: "provider-outage", autoResume: "scheduled" })).toEqual({
            failed: false,
            run: { outcome: "carried", detail: "No capacity. Goes again once the provider is back." },
        });
        // One the lost connection ended is not moved, open rungs or not, and says what it waits for.
        const cut = { code: "provider-outage", offline: true, autoResume: "scheduled" } as const;
        expect(await wakeEnding(alone, wake, "The sandbox lost its internet connection.", cut)).toEqual({
            failed: false,
            run: { outcome: "carried", detail: "The sandbox lost its internet connection. Goes again once the internet connection is back." },
        });
    } finally {
        recordProviderSuccess("cursor");
        recordProviderSuccess("codex");
    }
});

test("a move waits for the refused turn's hold, and goes the moment the conversation files it", async () => {
    const { services, pressed } = await heldWake({ claude: true, cursor: true, codex: false });
    // A fresh conversation whose refusal the stream reported before the hold landed.
    const moving = moveWakeOnward(services, { conversationId: "later", ladder: LADDER, ran: OPUS_48 }, { code: "rate_limit" }, NOW);
    await Promise.resolve();
    expect(pressed).toEqual([]);
    services.conversations.send("later", {
        kind: "turn-held",
        held: { input: { conversationId: "later", prompt: "run it", agent: "cursor", harness: "native", model: "claude-opus-4-8" }, reason: "limit", ran: false },
    }, 2);
    expect(await moving).toEqual({ rung: CURSOR_OPUS, run: "run-moved" });
    expect(pressed).toHaveLength(1);
});

test("a wake's ending names what happens next, and only a failure nothing carries on counts against it", async () => {
    const { services } = await heldWake({ claude: true, cursor: true, codex: true });
    const wake = { conversationId: "wake", ladder: LADDER, ran: OPUS_48 };
    expect(await wakeEnding(services, wake, undefined, undefined)).toEqual({ run: { outcome: "completed" }, failed: false });
    const moved = await wakeEnding(services, wake, "You're out of usage.", { code: "rate_limit" });
    expect(moved).toMatchObject({ failed: false, run: { outcome: "carried", detail: "You're out of usage. Moved on to codex/gpt-6.1-sol (run run-moved)." } });
    // A reset a few minutes off is waited for: the run says when it goes again, and nothing moves.
    const nextAt = Math.floor(Date.now() / 1000) + 180;
    const booked = await wakeEnding(services, wake, "Out of allowance.", { code: "rate_limit", autoResume: "scheduled", nextAt });
    expect(booked).toEqual({ failed: false, run: { outcome: "carried", detail: `Out of allowance. Goes again at ${new Date(nextAt * 1000).toISOString().slice(11, 16)} UTC.` } });
    expect(await wakeEnding(services, wake, "The provider crashed.", { code: "agent-busy" })).toEqual({ run: { outcome: "error", detail: "The provider crashed." }, failed: true });
    // A move booked onto another account of the rung it ran on: nothing steps down the ladder, and the run says so.
    const sibling = await wakeEnding(services, wake, "Your weekly usage quota has been exhausted.", { code: "rate_limit", autoResume: "scheduled", moving: "sibling" });
    expect(sibling).toEqual({
        failed: false,
        run: { outcome: "carried", detail: "Your weekly usage quota has been exhausted. Goes again now on another cursor account, still on claude-opus-4-8." },
    });
    // Turned away for memory after waiting as long as it was this slot's run: a missed slot, never counted against it.
    expect(await wakeEnding(services, wake, "Sandbox memory is low.", { code: "sandbox-memory-low" })).toEqual({
        run: { outcome: "skipped", detail: "Sandbox memory is low. This slot was missed; the next runs at its own time." },
        failed: false,
    });
});
