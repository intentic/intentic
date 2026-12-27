import { unstubbed } from "@intentic/testing";
import type { LiveLog } from "@intentic/sandbox-contract/schemas/s2s";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { S2sReceived } from "../messages/kinds.js";
import type { ThreadRecord, ThreadsStore } from "../messages/threads-store.js";
import { createLiveLog, type Ended, logText } from "./live-log.js";

// The line a call leaves: whose thread it goes in, when it says it came, whether it is news, and who is sent word of it.

const NOW = 9_000;
const ROW = unstubbed<ContactRow>("contact", { id: "bob" });
const thread = (id: string, contact: string, sentAt: number): ThreadRecord => unstubbed<ThreadRecord>("thread", { id, contact, createdAt: 0, messages: [{ sentAt }] as never });

const logs = (threads: readonly ThreadRecord[] = []) => {
    const filed: Parameters<ThreadsStore["file"]>[] = [];
    const sent: unknown[] = [];
    const log = createLiveLog({
        threads: unstubbed<ThreadsStore>("threads", {
            list: async () => threads,
            file: async (...asked) => {
                filed.push(asked);
                return unstubbed("filed", { kind: "filed" });
            },
        }),
        outbox: { enqueue: async (given) => void sent.push(given.payload) as never },
        now: () => NOW,
        logger: { warn: () => undefined },
    });
    return { log, filed, sent };
};
const ended = (log: LiveLog, direction: Ended["direction"], unheard = false): Ended => ({ row: ROW, call: "c1", by: "Ada", direction, startedAt: 1_000, log, unheard });

test("a line goes into the contact's newest conversation, and says it came when it rang", async () => {
    const { log, filed, sent } = logs([thread("old", "bob", 10), thread("new", "bob", 20), thread("cyn's", "cyn", 30)]);
    await log.ended(ended({ outcome: "answered", video: false, seconds: 125 }, "in"));
    expect(filed[0]?.[0]).toEqual({ contact: "bob", thread: "new" });
    expect(filed[0]?.[1]).toMatchObject({ kind: "call", direction: "in", text: "Voice call, 2 min", sentAt: 1_000, receivedAt: 1_000, read: true });
    expect(sent).toEqual([]);
});

test("only a call from them that nobody took is news here", async () => {
    const { log, filed } = logs();
    await log.ended(ended({ outcome: "missed", video: true, by: "Bob" }, "in"));
    await log.ended(ended({ outcome: "missed", video: true }, "out"));
    await log.ended(ended({ outcome: "declined", video: true }, "in"));
    expect(filed.map(([where, message]) => [where, message.read, message.receivedAt])).toEqual([
        [{ contact: "bob" }, false, 1_000],
        [{ contact: "bob" }, true, undefined],
        [{ contact: "bob" }, true, 1_000],
    ]);
});

test("a sandbox it never rang at is sent word, which files it there as missed when it comes", async () => {
    const { log, filed, sent } = logs();
    await log.ended(ended({ outcome: "unreachable", video: true }, "out", true));
    expect(sent).toEqual([{ kind: "call", call: "c1", by: "Ada", video: true, at: 1_000 }]);
    await log.received(ROW, unstubbed<S2sReceived<"call">>("received", { header: { id: "m1" } as never, payload: { kind: "call", call: "c1", by: "Ada", video: true, at: NOW + 5_000 }, receivedAt: NOW }));
    // A clock ahead of this one's does not put it in the future.
    expect(filed[1]?.[1]).toMatchObject({ id: "m1", direction: "in", sentAt: NOW, receivedAt: NOW, read: false, call: { outcome: "missed", video: true, by: "Ada" } });
});

test.each([
    [{ outcome: "answered", video: true, seconds: 40 }, "Video call, 40 s"],
    [{ outcome: "declined", video: false }, "Declined voice call"],
    [{ outcome: "unreachable", video: false }, "Voice call, could not be reached"],
    [{ outcome: "missed", video: true }, "Missed video call"],
] satisfies [LiveLog, string][])("%j is %s", (log, text) => {
    expect(logText(log)).toBe(text);
});
