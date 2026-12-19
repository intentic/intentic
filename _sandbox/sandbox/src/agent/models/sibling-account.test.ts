import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { HANDOFF_CARRY_UNDER } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import type { SeatRefusal } from "../providers/claude/claude-seats.js";
import { conversationEntry } from "../../conversations/registry/agents-store.testing.js";
import { bookLimitMove, siblingWithRoom } from "./sibling-account.js";
import { claudeReading } from "../providers/claude/claude-usage.testing.js";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { beginPulse, endPulse } from "../run/turn/turn-pulse.js";

const account = (id: string, extra: Partial<OauthAccount> = {}): OauthAccount => ({ id, label: id, ...extra }) as OauthAccount;
// A Claude account's five-hour pool, as the reader files it (rounded).
const reading = (utilization: number): AccountUsage => claudeReading({ five_hour: { utilization } });

const fakeServices = (params: {
    readonly accounts: readonly OauthAccount[];
    readonly usage: Record<string, AccountUsage>;
    readonly moveAfterLimit?: boolean;
    readonly override?: boolean;
    readonly seats?: Record<string, SeatRefusal>;
}): Pick<Services, "claudeStore" | "claudeSeats" | "cliProxy" | "providerAccounts" | "providerRefusals" | "accountUsage" | "agents" | "sandboxSettings"> => ({
    claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => [...params.accounts] }),
    claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => params.seats ?? {} }),
    cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {}),
    providerAccounts: async () => [],
    providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({}) }),
    accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => params.usage }),
    agents: unstubbed<Services["agents"]>("agents", {
        entry: () =>
            params.override === undefined ? undefined : conversationEntry({ id: "c", postures: { limit: params.override ? "move" : "wait" } }),
    }),
    sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
        get: async () => ({ mode: "hands-on", turnBreaks: { limit: params.moveAfterLimit === true ? "move" : "wait" } }) as never,
    }),
});

test("picks the emptiest sibling with room, skipping the refused, the dead and the unmeasured", async () => {
    const services = fakeServices({
        accounts: [account("spent"), account("half"), account("nearly-empty"), account("dead", { needsReauth: true }), account("unmeasured")],
        usage: { spent: reading(100), half: reading(50), "nearly-empty": reading(5), dead: reading(0) },
    });
    expect(await siblingWithRoom(services, { provider: "claude", harness: "native", model: undefined, refused: "spent" })).toBe("nearly-empty");
});

test("never moves a held turn onto an idle account whose organisation refused its seat", async () => {
    // The seat mark lives outside the account record, and a seatless account reads full headroom: the emptiest meter
    // here is the one account no turn can run on.
    const services = fakeServices({
        accounts: [account("spent"), account("seatless"), account("busy")],
        usage: { spent: reading(100), seatless: reading(0), busy: reading(80) },
        seats: { seatless: { at: 1, reason: "Your organization has disabled Claude Code." } },
    });
    expect(await siblingWithRoom(services, { provider: "claude", harness: "native", model: undefined, refused: "spent" })).toBe("busy");
    const onlySeatless = fakeServices({
        accounts: [account("spent"), account("seatless")],
        usage: { spent: reading(100), seatless: reading(0) },
        seats: { seatless: { at: 1, reason: "Your organization has disabled Claude Code." } },
        moveAfterLimit: true,
    });
    expect(
        await bookLimitMove(onlySeatless, { conversationId: "c", provider: "claude", harness: "native", model: undefined, refused: "spent", ran: true, contextTokens: 1 }),
    ).toBeUndefined();
});

test("answers nothing when every other account is at the cap, and for a routed provider", async () => {
    const services = fakeServices({
        accounts: [account("spent"), account("also-spent")],
        usage: { spent: reading(100), "also-spent": reading(100) },
    });
    expect(await siblingWithRoom(services, { provider: "claude", harness: "native", model: undefined, refused: "spent" })).toBeUndefined();
    expect(await siblingWithRoom(services, { provider: "codex", harness: "native", model: undefined, refused: undefined })).toBeUndefined();
});

test("books a move only under the policy, and carries only under the line", async () => {
    const accounts = [account("spent"), account("room")];
    const usage = { spent: reading(100), room: reading(10) };
    const ask = { conversationId: "c", provider: "claude" as const, harness: "native" as const, model: undefined, refused: "spent", ran: true, contextTokens: 40_000 };

    expect(await bookLimitMove(fakeServices({ accounts, usage }), ask)).toBeUndefined();
    expect(await bookLimitMove(fakeServices({ accounts, usage, moveAfterLimit: true }), ask)).toEqual({ account: "room", carry: true });
    // A context at the hand-off's carry line (HANDOFF_CARRY_UNDER) is not carried: it goes fresh, without the prior context.
    expect(await bookLimitMove(fakeServices({ accounts, usage, moveAfterLimit: true }), { ...ask, contextTokens: HANDOFF_CARRY_UNDER })).toEqual({
        account: "room",
        carry: false,
    });
    // An unran turn has nothing worth carrying; an unmeasured context is not carried on a guess.
    expect(await bookLimitMove(fakeServices({ accounts, usage, moveAfterLimit: true }), { ...ask, ran: false })).toEqual({
        account: "room",
        carry: false,
    });
    expect(await bookLimitMove(fakeServices({ accounts, usage, moveAfterLimit: true }), { ...ask, contextTokens: undefined })).toEqual({
        account: "room",
        carry: false,
    });
    // A carry the other account already refused is not retried.
    expect(await bookLimitMove(fakeServices({ accounts, usage, moveAfterLimit: true }), { ...ask, carryRefused: true })).toEqual({
        account: "room",
        carry: false,
    });
});

test("a conversation's override outranks the sandbox default", async () => {
    const accounts = [account("spent"), account("room")];
    const usage = { spent: reading(100), room: reading(10) };
    const ask = { conversationId: "c", provider: "claude" as const, harness: "native" as const, model: undefined, refused: "spent", ran: false, contextTokens: undefined };
    expect(await bookLimitMove(fakeServices({ accounts, usage, moveAfterLimit: true, override: false }), ask)).toBeUndefined();
    expect(await bookLimitMove(fakeServices({ accounts, usage, moveAfterLimit: false, override: true }), ask)).toEqual({
        account: "room",
        carry: false,
    });
});

// Ten children once moved together onto the account reading most room and emptied it in thirty minutes (2026-10-20): a
// move lands where the planner projects most room once what already runs there is counted, not on the fullest meter.
test("moves onto the account the fan-out planner projects roomiest once its load is counted", async () => {
    const now = Date.now();
    const crowdedTurns = Array.from({ length: 6 }, (_, index) => `kid-${String(index)}`);
    for (const conversationId of crowdedTurns) {
        beginPulse({ conversationId, turnId: `t-${conversationId}`, provider: "claude", harness: "native", model: "claude-opus-5-5", account: "crowded", startedAt: now });
    }
    try {
        const base = fakeServices({ accounts: [account("spent"), account("crowded"), account("quiet")], usage: { spent: reading(100), crowded: reading(30), quiet: reading(40) } });
        expect(await siblingWithRoom(base, { provider: "claude", harness: "native", model: "claude-opus-5-5", refused: "spent" })).toBe("crowded");
        const planned = {
            ...base,
            burnRates: { ready: async () => {}, tokensPerPoint: () => undefined, modelPace: () => undefined, reading: async () => {}, turnEnded: async () => {} },
            runOuts: { read: async () => ({}), record: async () => {} },
            sandboxSettings: { get: async () => SandboxSettingsSchema.parse({}) },
        };
        expect(await siblingWithRoom(planned, { provider: "claude", harness: "native", model: "claude-opus-5-5", refused: "spent" })).toBe("quiet");
    } finally {
        for (const conversationId of crowdedTurns) {
            endPulse(conversationId, `t-${conversationId}`);
        }
    }
});

// The 2026-10-29 Devin chat: refused for a weekly quota on one account, held for a press with two connected beside it
// that nothing had refused. A provider that publishes no allowance moves onto an account nothing has refused.
test("a Devin turn refused on one account moves onto one nothing has refused, never back onto a refused one", async () => {
    const devin = (refusedOn: readonly string[]) => ({
        ...fakeServices({ accounts: [], usage: {} }),
        providerAccounts: async (provider: string) => (provider === "devin" ? [account("first"), account("second"), account("third")] : []),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
            onFile: async () => ({
                devin: refusedOn.map((id) => ({ at: Date.now(), kind: "limit" as const, message: "Your weekly usage quota has been exhausted.", account: id, model: "swe-1-6-slow" })),
            }),
        }),
    });
    expect(await siblingWithRoom(devin(["first"]), { provider: "devin", harness: "native", model: "swe-1-6-slow", refused: "first" })).toBe("second");
    expect(await siblingWithRoom(devin(["first", "second"]), { provider: "devin", harness: "native", model: "swe-1-6-slow", refused: "second" })).toBe("third");
    expect(await siblingWithRoom(devin(["first", "second", "third"]), { provider: "devin", harness: "native", model: "swe-1-6-slow", refused: "third" })).toBeUndefined();
});
