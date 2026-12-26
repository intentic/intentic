import type { PeerCallGate } from "../../peers/peer-routes.js";
import { withPhoneLease } from "./phone-lease-gate.js";
import type { PhoneAsk, PhoneBusy } from "./phone-leases.js";

// The gate around the owner's policy: when a call takes a turn at the phone, for whom, and what one is told in vain.

const NOW = 100 * 60_000;
let asked: PhoneAsk[];
let busy: PhoneBusy | undefined;
let policy: Awaited<ReturnType<PeerCallGate>>;
const gate = withPhoneLease(
    {
        phoneLeases: {
            take: async (ask) => {
                asked.push(ask);
                return busy;
            },
        },
        titleOf: (id) => (id === "sub-doll" ? "Testing: the native screens" : undefined),
        now: () => NOW,
    },
    async () => policy,
);
const tap = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "android_act", arguments: { action: "home" } } };

beforeEach(() => {
    asked = [];
    busy = undefined;
    policy = undefined;
});

test("a call the policy lets through takes its turn, on its computer whichever side it goes to", async () => {
    expect(await gate(tap, { id: "rog::wsl:archlinux", conversationId: "one" })).toBeUndefined();
    expect(asked).toEqual([{ machine: "rog", serial: undefined, busyMs: 0, conversationId: "one" }]);
});

test("a refused call, a call for no phone and a person's own call take none", async () => {
    policy = { refusal: "Refused." };
    expect(await gate(tap, { id: "rog", conversationId: "one" })).toEqual({ refusal: "Refused." });
    policy = undefined;
    await gate({ ...tap, params: { name: "describe", arguments: {} } }, { id: "rog", conversationId: "one" });
    await gate(tap, { id: "rog", conversationId: undefined });
    expect(asked).toEqual([]);
});

test("one that waited in vain is told who has the phone, until when, and where it stands in line", async () => {
    busy = { by: "sub-doll", since: NOW - 6 * 60_000, until: NOW + 100_000, ahead: 1, placeUntil: NOW + 120_000 };
    expect(await gate(tap, { id: "rog", conversationId: "one" })).toEqual({
        refusal:
            'Not sent: the phone is in use by conversation sub-doll ("Testing: the native screens"), since 6 min ago. This call waited 2 min in line. ' +
            "The phone comes free when that conversation's turn ends, or in 2 min unless it uses it again. " +
            "1 in line before this conversation. Its place is kept for 2 min; another call goes on waiting in it.",
    });
});

// Sandboxes on one computer can be different people's: another sandbox's conversation is never named.
test("one that waited in vain behind another sandbox is told only that a conversation there has the phone", async () => {
    busy = { by: undefined, since: NOW - 6 * 60_000, until: NOW + 100_000, ahead: 0, placeUntil: NOW + 120_000 };
    expect(await gate(tap, { id: "rog", conversationId: "one" })).toEqual({
        refusal:
            "Not sent: the phone is in use by a conversation in another sandbox, since 6 min ago. This call waited 2 min in line. " +
            "The phone comes free when that conversation's turn ends, or in 2 min unless it uses it again. " +
            "This conversation is next. Its place is kept for 2 min; another call goes on waiting in it.",
    });
});
