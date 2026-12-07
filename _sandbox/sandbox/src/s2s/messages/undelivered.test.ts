import type { StoredMessage } from "./threads-store.js";
import { undeliveredOf } from "./undelivered.js";

// What a thread still owes its reader about delivery: a message let go undelivered counts until something gets through
// after it, a later one delivered or the contact heard from.

const out = (id: string, sentAt: number, state: "queued" | "sent" | "undelivered"): StoredMessage => ({
    id,
    direction: "out",
    kind: "message",
    text: id,
    attachments: [],
    sentAt,
    read: true,
    delivery: state === "undelivered" ? { state, attempts: 1, reason: "this sandbox speaks s2s/2 and no longer takes s2s/1 envelopes (malformed)" } : { state, attempts: 1 },
});

const received = (id: string, at: number): StoredMessage => ({ id, direction: "in", kind: "message", text: id, attachments: [], sentAt: at, receivedAt: at, read: true });

test("a message refused with nothing since still needs a look", () => {
    expect(undeliveredOf([out("a", 100, "undelivered")], undefined)).toBe(1);
    expect(undeliveredOf([out("a", 100, "sent"), out("b", 200, "undelivered"), out("c", 300, "undelivered")], 50)).toBe(2);
});

test("the contact heard from after it, a receipt or a message in any thread, leaves it history", () => {
    // The shape that kept "A message wasn't delivered" on a contact talking fine: refused on 2 December, its own thread
    // never written in again, and the contact's messages arriving in another one since.
    expect(undeliveredOf([out("refused", Date.parse("2026-12-02T11:41:09Z"), "undelivered")], Date.parse("2026-12-07T00:25:46Z"))).toBe(0);
    // Heard from only before it: nothing has got through since.
    expect(undeliveredOf([out("a", 100, "undelivered")], 99)).toBe(1);
});

test("a later message in the thread delivered settles every one before it, never one after it", () => {
    expect(undeliveredOf([out("a", 100, "undelivered"), out("b", 200, "sent")], undefined)).toBe(0);
    expect(undeliveredOf([out("a", 100, "sent"), out("b", 200, "undelivered")], undefined)).toBe(1);
    // Still waiting proves nothing got through, and what the contact sent is no delivery of this side's.
    expect(undeliveredOf([out("a", 100, "undelivered"), out("b", 200, "queued"), received("c", 300)], undefined)).toBe(1);
});
