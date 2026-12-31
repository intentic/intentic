import type { S2sFollow } from "@intentic/sandbox-contract/schemas/s2s";
import { answeredChat, type HeardIn, hearersOf } from "./hearers.js";

// Who here hears a contact's message: the chat it names, else the one it answers, and every chat following, each once.

const ours = (id: string, chat: string | undefined) => ({
    id,
    direction: "out" as const,
    kind: "message" as const,
    by: chat === undefined ? { kind: "person" as const, email: "ada@acme.dev" } : { kind: "conversation" as const, id: chat },
});
const theirs = (id: string) => ({ id, direction: "in" as const, kind: "message" as const });
const follow = (chat: string, over: Partial<S2sFollow> = {}): S2sFollow => ({ id: `f-${chat}`, contact: "c1", chat, by: { kind: "conversation", id: chat }, createdAt: 1, ...over });

const heardIn = (over: Partial<HeardIn> = {}): HeardIn => ({ thread: { id: "t1", messages: [ours("o1", "alpaca"), theirs("m1")] }, contact: "c1", grant: "replies", follows: [], ...over });

test("a message answers whoever sent the one it replies to, else whoever here wrote last in its thread", () => {
    const thread = [ours("o1", "alpaca"), theirs("i1"), ours("o2", "tulip"), theirs("m1")];
    expect(answeredChat({ replyTo: "o1" }, thread)).toBe("alpaca");
    expect(answeredChat({}, thread)).toBe("tulip");
    // A reply that names a message of its own sender's, as two of three did on 2026-12-30, names nobody here.
    expect(answeredChat({ replyTo: "i1" }, thread)).toBe("tulip");
    expect(answeredChat({}, [theirs("m1")])).toBeUndefined();
});

test("an answer to a person's own words starts no chat", () => {
    expect(answeredChat({ replyTo: "o2" }, [ours("o1", "alpaca"), ours("o2", undefined)])).toBeUndefined();
    expect(answeredChat({}, [ours("o1", "alpaca"), ours("o2", undefined)])).toBeUndefined();
});

test("a chat it names hears it in place of the one it answers", () => {
    expect(hearersOf({ toChat: "moon" }, heardIn())).toEqual([{ chat: "moon", why: "named" }]);
    expect(hearersOf({}, heardIn())).toEqual([{ chat: "alpaca", why: "answers" }]);
});

test("every chat following the contact or this thread hears it too, and each chat once", () => {
    const follows = [follow("tulip"), follow("moon", { thread: "t1", ask: "Answer billing." }), follow("elsewhere", { thread: "t2" }), follow("other", { contact: "c2" }), follow("alpaca", { ask: "Keep the plan." })];
    expect(hearersOf({}, heardIn({ follows }))).toEqual([
        { chat: "alpaca", why: "answers", follow: { ask: "Keep the plan." } },
        { chat: "moon", why: "follows", follow: { ask: "Answer billing.", thread: "t1" } },
        { chat: "tulip", why: "follows", follow: {} },
    ]);
    // One that follows the contact and this thread is asked what was asked of it there.
    expect(hearersOf({}, heardIn({ thread: { id: "t1", messages: [] }, follows: [follow("moon", { ask: "All." }), follow("moon", { thread: "t1", ask: "Here." })] }))).toEqual([
        { chat: "moon", why: "follows", follow: { ask: "Here.", thread: "t1" } },
    ]);
});

test("a task's files go with its report, so only chats that follow hear them", () => {
    expect(hearersOf({ task: "linked-1" }, heardIn({ follows: [follow("tulip")] }))).toEqual([{ chat: "tulip", why: "follows", follow: {} }]);
});

test("a contact whose messages reach no chat reaches none, following or not", () => {
    expect(hearersOf({ toChat: "moon" }, heardIn({ grant: "off", follows: [follow("tulip")] }))).toEqual([]);
});
