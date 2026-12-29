import type { ListenerDispatchFrame, ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { waitFor } from "@intentic/testing/bun";
import { unsentReplies } from "./durable/unsent-replies.js";
import { GatewayRefusal } from "./post-failure.js";
import { deliverChunked, paintReply, type ReplyOptions } from "./reply.js";

const none = (): Error => new GatewayRefusal("nothing is connected");

test("a delivery is cut at the ceiling and sent in order through the first target that takes it", async () => {
    const sent: string[] = [];
    const results = await deliverChunked(["a"], async (target, chunk) => sent.push(`${target}:${chunk}`), "abcdefg", 3, none);
    expect(sent).toEqual(["a:abc", "a:def", "a:g"]);
    expect(results).toEqual([1, 2, 3]);
});

test("a target that fails before its first chunk is passed over for the next", async () => {
    const sent: string[] = [];
    await deliverChunked(
        ["down", "up"],
        async (target, chunk) => {
            if (target === "down") {
                throw new Error("cannot see the channel");
            }
            sent.push(chunk);
        },
        "hello",
        10,
        none,
    );
    expect(sent).toEqual(["hello"]);
});

test("a failure after a chunk landed is thrown rather than posting the spill twice through another target", async () => {
    const sent: string[] = [];
    const delivery = deliverChunked(
        ["first", "second"],
        async (target, chunk) => {
            if (target === "first" && sent.length === 1) {
                throw new Error("rate limited mid-spill");
            }
            sent.push(`${target}:${chunk}`);
        },
        "aabb",
        2,
        none,
    );
    await expect(delivery).rejects.toThrow("rate limited mid-spill");
    expect(sent).toEqual(["first:aa"]);
});

test("with no target the refusal is the answer, and with every target failing the last failure is", async () => {
    await expect(deliverChunked([], async () => undefined, "x", 10, none)).rejects.toThrow("nothing is connected");
    const failing = deliverChunked(
        ["a", "b"],
        async (target) => {
            throw new Error(`${target} refused`);
        },
        "x",
        10,
        none,
    );
    await expect(failing).rejects.toThrow("b refused");
});

test("a target that may have posted is not followed by the next one, which could post it twice", async () => {
    const asked: string[] = [];
    const delivery = deliverChunked(
        ["slow", "up"],
        async (target) => {
            asked.push(target);
            throw new GatewayRefusal("no answer in time", "unconfirmed");
        },
        "hello",
        10,
        none,
    );
    await expect(delivery).rejects.toThrow("no answer in time");
    expect(asked).toEqual(["slow"]);
});

const PAYLOAD: ListenerMessage = {
    provider: "test",
    type: "message",
    id: "1",
    channelId: "c",
    author: { id: "u", name: "U" },
    content: "hi",
    timestamp: "2026-01-01T00:00:00.000Z",
};

// A daemon whose streaming dispatch plays back the given frames, then ends.
const daemonPlaying = (frames: readonly ListenerDispatchFrame[]) => ({
    dispatchStreaming: async (_payload: ListenerMessage, onFrame: (frame: ListenerDispatchFrame) => void): Promise<void> => {
        for (const frame of frames) {
            onFrame(frame);
        }
    },
});

// A chat whose posts answer from a script (an error throws, anything else posts), and a daemon that keeps what it is handed.
const chat = (script: Array<Error | "ok"> = [], refuses = false) => {
    const sent: string[] = [];
    const errors: unknown[] = [];
    const kept: string[] = [];
    const unsent = unsentReplies({
        owe: async ({ replies }) => {
            if (refuses) {
                throw new Error("/listeners/test/owe returned 404");
            }
            kept.push(...replies.map(({ text }) => text));
        },
    });
    const options: ReplyOptions = {
        surface: {
            send: async (text) => {
                const next = script.shift() ?? "ok";
                if (next !== "ok") {
                    throw next;
                }
                sent.push(text);
            },
        },
        place: { channelId: "c" },
        unsent,
        maxChars: 4,
        onError: (error) => errors.push(error),
    };
    return { sent, errors, kept, unsent, options };
};
const answered = (text: string) => daemonPlaying([{ automationId: "a", delta: text }, { automationId: "a", end: true }]);
const down = new GatewayRefusal("WhatsApp is not connected", "unsent");

test("what a chat could not take for now is handed to the daemon's outbox, from the message that failed on", async () => {
    const h = chat(["ok", down]);
    await paintReply(answered("aaaabbbbcccc"), PAYLOAD, h.options);
    expect(h.sent).toEqual(["aaaa"]);
    expect(h.kept).toEqual(["bbbb", "cccc"]);
    expect(h.errors).toEqual([down]);
});

test("while the outbox still holds a chat's text, a later answer there goes behind it, and is posted live once that arrived", async () => {
    const h = chat([down]);
    const ids: string[] = [];
    const unsent = unsentReplies({ owe: async ({ replies }) => void (h.kept.push(...replies.map(({ text }) => text)), ids.push(...replies.map(({ id }) => id))) });
    const options = { ...h.options, unsent };
    await paintReply(answered("one"), PAYLOAD, options);
    await paintReply(answered("two"), PAYLOAD, options);
    await paintReply(answered("else"), PAYLOAD, { ...options, place: { channelId: "c2" } });
    expect(h.kept).toEqual(["one", "two"]);
    expect(h.sent).toEqual(["else"]);
    unsent.delivered(ids[0]);
    expect(unsent.waiting({ channelId: "c" })).toBe(true);
    unsent.delivered(ids[1]);
    await paintReply(answered("live"), PAYLOAD, options);
    expect(h.sent).toEqual(["else", "live"]);
});

test("a post that may have arrived is not tried again; only what comes after it is kept", async () => {
    for (const unsure of [new GatewayRefusal("no confirmation within 60s", "unconfirmed"), new Error("anything else")]) {
        const h = chat([unsure]);
        await paintReply(answered("aaaabbbb"), PAYLOAD, h.options);
        expect(h.sent).toEqual([]);
        expect(h.kept).toEqual(["bbbb"]);
        expect(h.errors).toEqual([unsure]);
    }
});

test("a post the chat will never take is not kept, and a daemon that keeps nothing is said", async () => {
    const forbidden = Object.assign(new Error("blocked by the user"), { status: 403 });
    const refused = chat([forbidden]);
    await paintReply(answered("aaaabbbb"), PAYLOAD, refused.options);
    expect([refused.sent, refused.kept, refused.errors]).toEqual([[], [], [forbidden]]);

    const old = chat([down], true);
    await paintReply(answered("aaaabbbb"), PAYLOAD, old.options);
    expect(old.errors).toHaveLength(2);
    expect(String(old.errors[1])).toContain("could not be kept");
    // Nothing is held, so the next answer is tried live again.
    expect(old.unsent.waiting({ channelId: "c" })).toBe(false);
});

test("each automation's reply is sent whole at its end, cut at the ceiling, and the indicator is retired once the stream is over", async () => {
    const sent: string[] = [];
    const settled: string[] = [];
    await paintReply(daemonPlaying([
            { automationId: "a", delta: "Hel" },
            { automationId: "b", delta: "Yes" },
            { automationId: "a", delta: "lo" },
            { automationId: "a", end: true },
            { automationId: "b", end: true },
            { automationId: "c", end: true },
        ]), PAYLOAD, {
        ...chat().options,
        surface: { send: async (text) => void sent.push(text) },
        settle: () => void settled.push("typing stopped"),
    });
    await waitFor(() => expect(sent.toSorted()).toEqual(["Hell", "Yes", "o"]));
    expect(settled).toEqual(["typing stopped"]);
});

test("a failed turn says so in the chat, marked and clamped to the ceiling, posted outside the painter", async () => {
    const posted: string[] = [];
    await paintReply(daemonPlaying([{ automationId: "a", failed: "the model is out of credit" }]), PAYLOAD, {
        ...chat().options,
        surface: { send: async (text) => void posted.push(text) },
        maxChars: 12,
    });
    expect(posted).toEqual(["⚠️ the model"]);
});

test("the indicator is retired even when the stream breaks", async () => {
    const settled: string[] = [];
    const broken = {
        dispatchStreaming: async (): Promise<void> => {
            throw new Error("daemon went away");
        },
    };
    await expect(
        paintReply(broken, PAYLOAD, { ...chat().options, settle: () => void settled.push("done") }),
    ).rejects.toThrow("daemon went away");
    expect(settled).toEqual(["done"]);
});
