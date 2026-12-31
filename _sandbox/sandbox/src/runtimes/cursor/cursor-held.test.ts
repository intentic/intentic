import type { HeldLogs, HeldPast } from "../../agent/run/held/held-engine.js";
import { UNKNOWN_OUTCOME } from "../../agent/run/held/asked-again.js";
import { CURSOR_HELD } from "./cursor-held.js";
import { lineOf, lineReader } from "./cursor-lines.js";
import type { HostCall, HostMessage, RuntimeMessage, WireId } from "./cursor-runtime-protocol.js";

// What the logs of a held Cursor runtime say about going on with it, and what its new client and it hear of each other. The real
// process and a daemon killed over it are e2e/held-cursor.e2e.test.ts's.

const call = (seq: WireId, asked: HostCall): HostMessage => ({ kind: "call", seq, call: asked });
const reply = (seq: WireId, value: Extract<RuntimeMessage, { kind: "reply"; ok: true }>["value"]): RuntimeMessage => ({ kind: "reply", seq, ok: true, value });
const OPEN = call(0, { method: "open", resume: undefined, options: {}, tools: [] });
const SEND = call(1, { method: "send", run: 0, prompt: "go", options: {} });
const WAIT = call(2, { method: "wait", run: 0 });
const steer = (seq: WireId, text: string): HostMessage => call(seq, { method: "steer", run: 0, text });
const STARTED = [OPEN, SEND, WAIT];
const HOOKS = { hooks: "the-key" };

const text = (messages: readonly (HostMessage | RuntimeMessage)[]): string => messages.map((message) => `${lineOf(message)}\n`).join("");
const logs = (told: readonly HostMessage[], said: readonly RuntimeMessage[] = [], over: Partial<HeldLogs> = {}): HeldLogs => ({
    input: text(told),
    output: Buffer.from(text(said)),
    notes: [HOOKS],
    ended: false,
    ...over,
});

const taken = (from: HeldLogs): HeldPast => {
    const past = CURSOR_HELD.past(from);
    if ("not" in past) {
        throw new Error(past.not);
    }
    return past;
};

test("a message crosses the pipe whole, however it is cut, and its answer names it by `id`", () => {
    const said: RuntimeMessage[] = [
        { kind: "delta", run: 0, update: { type: "text-delta", text: "two\nlines, and a \u2028 that breaks none \u{1f600}" } },
        { kind: "tool", call: 4, name: "mcp__ui__ask", args: { a: 1 }, toolCallId: "t-1" },
        reply("t1-3", { status: "finished" }),
    ];
    const heard: RuntimeMessage[] = [];
    const read = lineReader<RuntimeMessage>(({ message }) => heard.push(message));
    for (const byte of Buffer.from(text(said))) {
        read(Buffer.of(byte));
    }
    expect(heard).toEqual(said);
    expect(said.map((message) => (JSON.parse(lineOf(message)) as { readonly id?: unknown }).id)).toEqual([undefined, 4, "t1-3"]);
});

test.each([
    ["no prompt yet", logs([OPEN]), "had not been told its prompt"],
    ["a plan's second prompt", logs([...STARTED, call(3, { method: "send", run: 1, prompt: "Go ahead.", options: {} })]), "past its first prompt"],
    ["its run being stopped", logs([...STARTED, call(3, { method: "cancel", run: 0 })]), "being stopped"],
    ["an end in the middle of its turn", logs(STARTED, [], { ended: true }), "gone before its turn was over"],
    ["no word of its hooks", logs(STARTED, [], { notes: [] }), "what its hooks are known by"],
])("an agent with %s is not gone on with, and why is said", (_what, from, why) => {
    expect((CURSOR_HELD.past(from) as { readonly not: string }).not).toContain(why);
});

test("one that was over before it ended is", () => {
    const past = taken(logs(STARTED, [reply(0, { agentId: "agent-1" }), reply(1, { steerable: true }), reply(2, { status: "finished" })], { ended: true }));
    expect([past.steered, past.hookKey]).toEqual([0, "the-key"]);
});

describe("what was said into the turn", () => {
    test("is told apart in the order it was said, and counted where it goes to the agent", () => {
        const past = taken(logs([...STARTED, steer(3, "a"), steer(4, "b")]));
        expect([past.steered, past.again]).toEqual([2, ["a", "b"]]);
        // The privacy shield may have masked it, so it is the next in the queue whatever it reads as.
        expect(CURSOR_HELD.says(lineOf(steer(3, "a")), ["a", "b"])).toBe(1);
        expect(CURSOR_HELD.says(lineOf(steer(3, "a")), [])).toBe(0);
        expect(CURSOR_HELD.says(lineOf(SEND), ["b"])).toBe(0);
        expect(CURSOR_HELD.says(lineOf(WAIT), ["b"])).toBeUndefined();
    });

    // What a run did not take is sent once it is over, as one prompt.
    test("and handed back is gone on with as the prompt that followed, and only as that", () => {
        const handedBack = [reply(3, "revert_to_followup"), reply(4, null)];
        const followed = (prompt: string): HeldLogs => logs([...STARTED, steer(3, "a"), steer(4, "b"), call(5, { method: "send", run: 1, prompt, options: {} })], handedBack);
        expect(taken(followed("a\n\nb")).steered).toBe(2);
        expect(CURSOR_HELD.past(followed("The checks failed."))).toEqual({ not: "it was past its first prompt" });
        const steered = logs([...STARTED, steer(3, "a"), call(4, { method: "send", run: 1, prompt: "a", options: {} })], [reply(3, "complete_delivered")]);
        expect(CURSOR_HELD.past(steered)).toEqual({ not: "it was past its first prompt" });
        expect(CURSOR_HELD.says(lineOf(call(5, { method: "send", run: 1, prompt: "a\n\nb", options: {} })), ["a", "b", "c"])).toBe(2);
    });
});

describe("a custom tool's call the daemon before had not answered", () => {
    const tool = (id: number, name: string): RuntimeMessage => ({ kind: "tool", call: id, name, args: {} });
    const said = [reply(0, { agentId: "agent-1" }), tool(0, "mcp__images__draw"), tool(1, "mcp__images__draw"), tool(2, "mcp__ui__ask"), tool(3, "mcp__images__draw")];
    const told = [...STARTED, { kind: "tool-reply", call: 3, ok: true, value: "drawn" } satisfies HostMessage];

    // What reaches the new client and the agent of all that was said.
    const played = (from: HeldLogs): { readonly client: readonly RuntimeMessage[]; readonly agent: readonly unknown[] } => {
        const client: RuntimeMessage[] = [];
        const agent: unknown[] = [];
        const lines = taken(from).lines({
            toClient: lineReader<RuntimeMessage>(({ message }) => client.push(message)),
            toAgent: (bytes) => agent.push(JSON.parse(bytes.toString("utf8"))),
            said: from.output.length,
        });
        let end = 0;
        for (const line of from.output.toString("utf8").trimEnd().split("\n")) {
            end += Buffer.byteLength(line) + 1;
            lines.fromAgent(Buffer.from(line), end);
        }
        for (const message of STARTED) {
            expect(lines.fromClient(lineOf(message))).toBeUndefined();
        }
        return { client, agent };
    };

    test("is made again where its work had not begun or only asks, and is of unknown outcome where it had", () => {
        const { client, agent } = played(logs(told, said, { notes: [HOOKS, { begun: 1 }, { begun: 2 }, { begun: 3 }] }));
        expect(client.flatMap((message) => (message.kind === "tool" ? [message.call] : []))).toEqual([0, 2]);
        expect(agent).toEqual([{ id: 1, kind: "tool-reply", ok: true, value: { content: [{ type: "text", text: UNKNOWN_OUTCOME }], isError: true } }]);
    });

    test("is let be where the agent has ended", () => {
        const { client, agent } = played(logs(told, [...said, reply(1, { steerable: true }), reply(2, { status: "finished" })], { ended: true, notes: [HOOKS, { begun: 1 }] }));
        expect(client.map(({ kind }) => kind)).toEqual(["reply", "reply", "reply"]);
        expect(agent).toEqual([]);
    });
});

test("what is held is named by the SDK's version and by this build's own end of the wire", async () => {
    expect(await CURSOR_HELD.now()).toMatch(/^@cursor\/sdk@\d+\.\d+\.\d+ runtime [0-9a-f]{8}$/u);
});
