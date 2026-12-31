import type { OpenCodeEvent } from "@opencode/client";
import { type CaughtUp, HeldMessage } from "./held-message.js";
import type { Taped } from "./session-tape.js";
import type { SentMessage } from "./turn-file.js";

// One message of a turn that outlives its daemon: what it reads of the tape, what it knows of a call or a message said
// before this daemon came, and where the rows stand once its loop is done with an event.

const event = (type: string, data: object = {}): OpenCodeEvent => ({ id: `evt_${type}`, type, data }) as unknown as OpenCodeEvent;
const taped = (end: number, type: string, data?: object): Taped => ({ event: event(type, data), end });

const turnOf = (left: Taped[]) => {
    const kept: SentMessage[] = [];
    const marks: (number | undefined)[] = [];
    let sink: ((one: Taped) => void) | undefined;
    const turn: ConstructorParameters<typeof HeldMessage>[0] = {
        follow: (messages, endOf) => ({
            next: async () => {
                const item = await messages.next();
                marks.push(endOf(item.value).at);
                return item;
            },
        }),
        listen: (to) => {
            sink = to;
            return left.splice(0);
        },
        unread: (back) => void left.unshift(...back),
        family: () => undefined,
        taken: () => 70,
        sent: async (message) => void kept.push(message),
        heardBeside: () => undefined,
        aside: (_frame, push) => push(),
        written: async () => undefined,
        steering: (send) => send(),
    };
    return { turn, kept, marks, left, say: (one: Taped) => sink?.(one) };
};
const SENT: SentMessage = { from: 10, sessionId: "ses_1", created: false, sent: ["msg_1"] };

test("a new message is on file before its session hears it, with the words it is about to be told by their id", async () => {
    const { turn, kept } = turnOf([]);
    const message = new HeldMessage(turn, undefined, undefined);
    expect([message.behind, message.over]).toEqual([false, false]);
    await message.begin({ sessionId: "ses_1", created: true, spent: undefined }, () => undefined);
    const id = await message.sending(false);
    expect(id).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/u);
    expect(await message.sending(false)).not.toBe(id);
    expect(kept.slice(0, 2)).toEqual([
        { from: 70, sessionId: "ses_1", created: true, sent: [] },
        { from: 70, sessionId: "ses_1", created: true, sent: [id] },
    ]);
});

test("one an earlier daemon sent reads what was said since, knows what is already done, and then goes on live", async () => {
    const past = [taped(10, "session.text.delta"), taped(20, "session.tool.called", { id: "call_1" }), taped(30, "session.tool.called", { id: "call_2" }), taped(40, "session.tool.success", { id: "call_1" })];
    const { turn, say, marks } = turnOf(past);
    const message = new HeldMessage(turn, SENT, { last: 40, steers: new Set(["msg_said"]) });
    const heard: (OpenCodeEvent | CaughtUp)[] = [];
    const deliver = (one: OpenCodeEvent | CaughtUp): object => {
        heard.push(one);
        return one;
    };
    await message.begin({ sessionId: "ses_1", created: false, spent: undefined }, deliver);
    // What the message before it was told is not its own.
    expect(heard.map(({ type }) => type)).toEqual(["session.tool.called", "session.tool.called", "session.tool.success", "intentic.caught-up"]);
    const [first, , last] = heard as OpenCodeEvent[];
    expect([message.superseded(first!), message.superseded(last!)]).toEqual([true, false]);
    expect([message.steer("msg_said"), message.steer("msg_new")]).toEqual([true, false]);
    // The one still running may ask again at the daemon's door.
    expect(message.calling).toBe(true);

    message.caughtUp();
    expect([message.behind, message.superseded(first!), message.steer("msg_said")]).toEqual([false, false, false]);
    say(taped(50, "session.tool.success", { id: "call_2" }));
    expect(message.calling).toBe(false);

    for (const item of [first!, heard.at(-1)!]) {
        await message.next(async () => item);
    }
    await message.passed();
    // Twice the byte an event ends at, and one more for what is drawn once the session is done.
    expect(marks).toEqual([40, 100, 101]);
});

// The turn's own servers answer from the moment it is attached to them, which is just before it begins (opencode-agent.ts).
test("the card of a call that waited at the door is queued behind everything said while no daemon was there", () => {
    const { turn } = turnOf([taped(20, "session.tool.called", { id: "call_1" }), taped(30, "session.text.delta")]);
    const message = new HeldMessage(turn, SENT, { last: 30, steers: new Set() });
    const queue: string[] = [];
    void message.begin({ sessionId: "ses_1", created: false, spent: undefined }, (one) => {
        queue.push(one.type);
        return one;
    });
    // At once, with nothing of `begin` waited for.
    message.aside({ kind: "resolved", requestId: "card_1" }, () => queue.push("card"));
    expect(queue).toEqual(["session.tool.called", "session.text.delta", "intentic.caught-up", "card"]);
});

test("one an earlier daemon was done with is read again whole, and what is after it is left for the next", async () => {
    const { turn, left } = turnOf([taped(10, "before"), taped(20, "mine"), taped(30, "mine too"), taped(40, "after")]);
    const message = new HeldMessage(turn, { ...SENT, until: 30 }, { last: 40, steers: new Set() });
    expect(message.over).toBe(true);
    const read: string[] = [];
    for await (const { type } of message.again()) {
        read.push(type);
    }
    expect(read).toEqual(["mine", "mine too"]);
    expect(left.map(({ end }) => end)).toEqual([40]);
});
