import { heardOf } from "./take-up.js";
import { type Taped, TapePast, TapeReader } from "./session-tape.js";
import type { SentMessage } from "./turn-file.js";

// A held turn's recording of the server's events: what of it is the turn's, where each event ends, and what it says of the
// turn's own messages.

const line = (type: string, data: object): string => `data: ${JSON.stringify({ id: `evt_${type}`, type, data })}\n\n`;
const text = (sessionID: string, delta: string): string => line("session.text.delta", { sessionID, assistantMessageID: "msg_a", ordinal: 0, delta });
const said = (sessionID: string, inboxID: string): string => line("session.inbox.enqueued", { sessionID, inboxID, item: { type: "user" } });

const read = (stream: string, session: string, cut = stream.length): { readonly taped: Taped[]; readonly reader: TapeReader } => {
    const reader = new TapeReader();
    reader.follow(session);
    const bytes = Buffer.from(stream);
    return { taped: [...reader.take(bytes.subarray(0, cut)), ...reader.take(bytes.subarray(cut))], reader };
};

test("a session's events and those of the sessions opened beneath it, each by the byte it ends at", () => {
    const parts = [
        text("ses_1", "zażółć"),
        text("ses_other", "not mine"),
        ": keep-alive\n\n",
        line("session.created", { sessionID: "ses_below", parentID: "ses_1" }),
        text("ses_below", "beneath"),
        line("form.created", { form: { id: "frm_1", sessionID: "ses_other" } }),
    ];
    const stream = parts.join("");
    // Cut in the middle of a character, as a chunk of the recording may be.
    const { taped, reader } = read(stream, "ses_1", 100);
    expect(taped.map(({ event }) => event.type)).toEqual(["session.text.delta", "session.created", "session.text.delta", "form.created"]);
    // Past its own line; the empty one that ends an event says nothing.
    const upTo = (count: number): number => Buffer.byteLength(parts.slice(0, count).join("")) - 1;
    expect(taped.map(({ end }) => end)).toEqual([upTo(1), upTo(4), upTo(5), upTo(6)]);
    expect(reader.taken).toBe(Buffer.byteLength(stream));
});

const pastOf = (stream: string): TapePast => {
    const past = new TapePast("ses_1");
    for (const taped of read(stream, "ses_1").taped) {
        past.note(taped);
    }
    return past;
};
const message = (over: Partial<SentMessage>): SentMessage => ({ from: 0, sessionId: "ses_1", created: true, sent: [], ...over });

test("words the session never heard are not of the turn, and what else was said into it are its steers", () => {
    const stream = said("ses_1", "msg_prompt") + text("ses_1", "a") + said("ses_1", "msg_steer");
    const from = Buffer.byteLength(stream);
    const past = pastOf(stream + said("ses_1", "msg_plan"));
    const turn = { v: 1 as const, plans: [], messages: [message({ sent: ["msg_prompt", "msg_again"], until: from }), message({ from, sent: ["msg_plan"] }), message({ from: from + 10_000, sent: ["msg_never"] })] };
    const heard = heardOf(turn, past);
    expect(heard.turn.messages.map(({ sent }) => sent)).toEqual([["msg_prompt"], ["msg_plan"]]);
    expect([...heard.steers]).toEqual(["msg_steer"]);
});

test("a slash command is known by the first words of its stretch, which OpenCode names itself", () => {
    const heard = heardOf({ v: 1, plans: [], messages: [message({ sent: ["msg_mine"], command: true })] }, pastOf(said("ses_1", "msg_theirs") + said("ses_1", "msg_steer")));
    expect(heard.turn.messages.map(({ sent }) => sent)).toEqual([["msg_theirs"]]);
    expect([...heard.steers]).toEqual(["msg_steer"]);
});

test("a session that gave up on its model with nobody there is told from one a daemon saw give up", () => {
    const failed = line("session.execution.failed", { sessionID: "ses_1", error: { type: "provider.transport", message: "refused" } });
    const stream = text("ses_1", "a") + failed;
    const end = Buffer.byteLength(stream) - 1;
    expect([pastOf(stream).gaveUpUnheard(0), pastOf(stream).gaveUpUnheard(end), pastOf(stream + text("ses_1", "b")).gaveUpUnheard(0)]).toEqual([true, false, false]);
    expect(pastOf(stream.replace("provider.transport", "provider.auth")).gaveUpUnheard(0)).toBe(false);
});
