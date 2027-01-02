import type { AccountState } from "../schemas/providers/plan-limits.js";
import { moveDestination } from "./account-moves.js";

const entry = (id: string, state: AccountState, flapping?: boolean) => ({ id, state, flapping });
const SPENT: AccountState = { kind: "spent" };
const UNREAD: AccountState = { kind: "unknown" };
const SEATLESS: AccountState = { kind: "blocked", fix: "admin", reason: "no seat" };

test("proven room wins over an unread account of unknown tier", () => {
    expect(moveDestination([entry("unread", UNREAD), entry("low", { kind: "ready", room: 5 }), entry("high", { kind: "ready", room: 60 })], true)?.id).toBe("high");
    expect(moveDestination([entry("unread", UNREAD), entry("line", { kind: "ready", room: 0 })], true)).toBeUndefined();
});

test("an eligible free plan comes before a subscription, even if only the subscription has a meter", () => {
    const paid = entry("paid", { kind: "ready", room: 95 });
    const free = entry("free", { kind: "unknown", freeTier: true });
    const measured = entry("measured", { kind: "ready", room: 1, freeTier: true });
    expect(moveDestination([paid, free], true)?.id).toBe("free");
    expect(moveDestination([paid, free, measured], true)?.id).toBe("measured");
    expect(moveDestination([paid, entry("empty", { kind: "ready", room: 0, freeTier: true })], true)?.id).toBe("paid");
});

// The shinobi-society audit (2026-11-17): a Claude account refused for its seat, the other's reading aged out.
test("where every account with a reading is refused, an unread one qualifies even where the provider publishes an allowance", () => {
    expect(moveDestination([entry("unread", UNREAD), entry("spent", SPENT)], true)?.id).toBe("unread");
    expect(moveDestination([entry("seatless", SEATLESS), entry("flapping", UNREAD, true), entry("steady", UNREAD)], true)?.id).toBe("steady");
    expect(moveDestination([entry("unread", UNREAD)], true)?.id).toBe("unread");
    expect(moveDestination([], true)).toBeUndefined();
});

// The 2026-10-29 sandbox: a Devin account refused for its weekly quota, two connected beside it that nothing had refused.
test("a provider that publishes no allowance moves onto an account nothing has refused", () => {
    expect(moveDestination([entry("spent", SPENT), entry("second", UNREAD), entry("third", UNREAD)], false)?.id).toBe("second");
    expect(moveDestination([entry("flapping", UNREAD, true), entry("steady", UNREAD)], false)?.id).toBe("steady");
});

test("never onto a spent, blocked or at-the-line account, whatever the provider publishes", () => {
    for (const readable of [true, false]) {
        expect(moveDestination([entry("spent", SPENT), entry("seatless", SEATLESS), entry("line", { kind: "ready", room: 0 })], readable)).toBeUndefined();
    }
});
