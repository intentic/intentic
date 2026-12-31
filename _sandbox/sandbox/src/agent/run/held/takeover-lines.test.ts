import { endOf, LineCutter, messageIn, stamped, typeOf } from "./said-lines.js";
import { TakeoverLines, toldIn } from "./takeover-lines.js";

// What passes between a CLI an earlier daemon started and the SDK of the daemon that goes on with it. The CLI's lines and
// the SDK's are the stream-json protocol's; the ids are whose request it was.

type Said = Record<string, unknown>;

const request = (id: string, ask: Said): Said => ({ type: "control_request", request_id: id, request: ask });
const answer = (id: string, response: Said = {}): Said => ({ type: "control_response", response: { subtype: "success", request_id: id, response } });
const initialize = (id: string, hooks: unknown = { PreToolUse: [{ hookCallbackIds: ["hook_0"] }] }): Said => request(id, { subtype: "initialize", hooks });
const permission = (id: string): Said => request(id, { subtype: "can_use_tool", tool_name: "Bash", input: {} });
const hook = (id: string, event: string): Said => request(id, { subtype: "hook_callback", callback_id: "hook_0", input: { hook_event_name: event } });
const toolCall = (id: string, server: string, name: string): Said =>
    request(id, { subtype: "mcp_message", server_name: server, message: { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name } } });
const prompt = (text: string): Said => ({ type: "user", message: { role: "user", content: text } });
const prose = (text: string): Said => ({ type: "assistant", message: { content: [{ type: "text", text }] } });

const linesOf = (...said: Said[]): string => said.map((message) => `${JSON.stringify(message)}\n`).join("");

/** A takeover: what the CLI had been told and had said, and then whatever a test has either side say. */
const taking = ({ told, said }: { readonly told: Said[]; readonly said: Said[] }) => {
    const past = Buffer.from(linesOf(...said));
    const toSdk: Said[] = [];
    const toCli: Said[] = [];
    const lines = new TakeoverLines(toldIn(linesOf(...told)), {
        toClient: (bytes) => toSdk.push(JSON.parse(bytes.toString("utf8")) as Said),
        toAgent: (bytes) => toCli.push(JSON.parse(bytes.toString("utf8")) as Said),
        said: past.length,
    });
    const cutter = new LineCutter();
    const cli = (bytes: Buffer): void => {
        for (const { line, end } of cutter.take(bytes)) {
            lines.fromAgent(line, end);
        }
        lines.reached(cutter.taken);
    };
    return {
        lines,
        toSdk,
        toCli,
        play: () => cli(past),
        says: (...more: Said[]) => cli(Buffer.from(linesOf(...more))),
        // What reaches the CLI of what this daemon's SDK says.
        sdk: (message: Said): Said | undefined => {
            const bytes = lines.fromClient(JSON.stringify(message));
            return bytes === undefined ? undefined : (messageIn(bytes) as Said);
        },
        // The turn has drawn every message it was handed.
        drawn: () => lines.done(Math.max(0, ...toSdk.map((message) => endOf(message) ?? 0))),
    };
};

const ids = (said: readonly Said[]): unknown[] => said.map((message) => message["request_id"] ?? (message["response"] as Said | undefined)?.["request_id"] ?? message["type"]);

describe("an SDK that did not start its CLI", () => {
    test("is answered from the first opening, and neither its prompt nor its initialize reaches the CLI", () => {
        const { sdk, play, toSdk, lines, drawn } = taking({ told: [initialize("a1"), prompt("go")], said: [answer("a1", { commands: ["x"] }), prose("Looking.")] });
        expect(sdk(initialize("b1"))).toBeUndefined();
        expect(sdk(prompt("go"))).toBeUndefined();
        play();
        expect(toSdk).toMatchObject([{ type: "control_response", response: { request_id: "b1", response: { commands: ["x"] } } }, prose("Looking.")]);
        expect(lines.settled).toBe(false);
        drawn();
        expect(lines.settled).toBe(true);
        // The next thing said is a message to the agent.
        expect(sdk(prompt("and the README"))).toMatchObject(prompt("and the README"));
    });

    test("opens the CLI again where this daemon names other hooks", () => {
        const { sdk, play, says, toSdk } = taking({ told: [initialize("a1"), prompt("go")], said: [answer("a1")] });
        const other = initialize("b1", { Stop: [{ hookCallbackIds: ["hook_0"] }] });
        expect(sdk(other)).toEqual(other);
        play();
        expect(toSdk).toEqual([]);
        says(answer("b1", { commands: [] }));
        expect(ids(toSdk)).toEqual(["b1"]);
    });

    test("hears nothing of what earlier daemons asked, were answered, or saw tried", () => {
        const { sdk, play, says, toSdk } = taking({
            told: [initialize("a1"), prompt("go"), request("a2", { subtype: "set_model" }), answer("c1"), answer("c2")],
            said: [answer("a1"), permission("c1"), hook("c2", "PreToolUse"), { type: "system", subtype: "api_retry" }, answer("a2"), prose("Done.")],
        });
        sdk(initialize("b1"));
        play();
        expect(ids(toSdk)).toEqual(["b1", "assistant"]);
        // A try of the CLI's that this daemon is there for is news.
        says({ type: "system", subtype: "api_retry" });
        expect(ids(toSdk)).toEqual(["b1", "assistant", "system"]);
    });
});

describe("a request of the CLI's still waiting for its answer", () => {
    test("is asked again once the messages before it are drawn", () => {
        const { sdk, play, toSdk, drawn } = taking({ told: [initialize("a1"), prompt("go")], said: [answer("a1"), prose("May I?"), permission("c1")] });
        sdk(initialize("b1"));
        play();
        expect(ids(toSdk)).toEqual(["b1", "assistant"]);
        drawn();
        expect(ids(toSdk)).toEqual(["b1", "assistant", "c1"]);
    });

    // The SDK keeps those to itself, so nobody would ever draw them (a permission card never came back up, 2026-12-31).
    test("does not wait for a message the SDK hands to nobody, nor for one that was handed and goes no further", () => {
        const kept = [{ type: "keep_alive" }, { type: "system", subtype: "session_state_changed", sdk_host_only: true }];
        const one = taking({ told: [initialize("a1"), prompt("go")], said: [answer("a1"), ...kept, permission("c1")] });
        one.sdk(initialize("b1"));
        one.play();
        expect(ids(one.toSdk)).toContain("c1");
        const two = taking({ told: [initialize("a1"), prompt("go")], said: [answer("a1"), { type: "system", subtype: "made_up" }, permission("c1")] });
        two.sdk(initialize("b1"));
        two.play();
        expect(ids(two.toSdk)).not.toContain("c1");
        two.lines.starved();
        expect(ids(two.toSdk)).toContain("c1");
    });

    test("is not asked where the CLI took it back", () => {
        const { sdk, play, toSdk, drawn } = taking({
            told: [initialize("a1"), prompt("go")],
            said: [answer("a1"), prose("May I?"), permission("c1"), { type: "control_cancel_request", request_id: "c1" }],
        });
        sdk(initialize("b1"));
        play();
        drawn();
        expect(toSdk.filter(({ type }) => type === "control_request")).toEqual([]);
    });

    test("made while no daemon was there, or since, is put as it is", () => {
        const { sdk, play, says, toSdk, toCli } = taking({ told: [initialize("a1"), prompt("go")], said: [answer("a1")] });
        sdk(initialize("b1"));
        play();
        says(toolCall("c1", "browser", "click"), permission("c2"));
        expect(ids(toSdk)).toEqual(["b1", "c1", "c2"]);
        expect(toCli).toEqual([]);
    });
});

describe("a call to an in-process tool that was running", () => {
    test.each([
        ["ui", "ask", "asked again"],
        ["subagents", "wait", "asked again"],
        ["subagents", "spawn", "unknown"],
        ["browser", "click", "unknown"],
    ])("%s %s: %s", (server, tool, outcome) => {
        const { sdk, play, toSdk, toCli } = taking({ told: [initialize("a1"), prompt("go")], said: [answer("a1"), toolCall("c1", server, tool)] });
        sdk(initialize("b1"));
        play();
        if (outcome === "asked again") {
            expect(ids(toSdk)).toEqual(["b1", "c1"]);
            expect(toCli).toEqual([]);
            return;
        }
        expect(ids(toSdk)).toEqual(["b1"]);
        expect(toCli).toMatchObject([answer("c1", { mcp_response: { id: 7, result: { isError: true, content: [{ type: "text" }] } } })]);
    });

    test("a server's other questions are asked again whoever it is", () => {
        const list = request("c1", { subtype: "mcp_message", server_name: "browser", message: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
        const { sdk, play, toSdk } = taking({ told: [initialize("a1"), prompt("go")], said: [answer("a1"), list] });
        sdk(initialize("b1"));
        play();
        expect(ids(toSdk)).toEqual(["b1", "c1"]);
    });
});

test("a hook named by the old list is answered here where the list changed: a tool is not run unchecked", () => {
    const { sdk, play, says, toSdk, toCli } = taking({ told: [initialize("a1"), prompt("go")], said: [answer("a1"), hook("c1", "PreToolUse"), hook("c2", "Stop")] });
    sdk(initialize("b1", null));
    play();
    says(answer("b1"), hook("c3", "PreToolUse"));
    expect(toCli).toMatchObject([answer("c1", { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" } }), answer("c2", {})]);
    expect(ids(toSdk)).toEqual(["b1", "c3"]);
});

test("what a daemon told its agent is read from the log, whatever a crash cut off its end", () => {
    const log = linesOf(
        initialize("a1"),
        prompt("go"),
        request("a2", { subtype: "mcp_set_servers", servers: { ui: { type: "sdk" }, laptop: { type: "http" } } }),
        answer("c1"),
        prompt("and the README"),
    );
    const told = toldIn(`${log}{"type":"control_response","resp`);
    expect(told).toMatchObject({ messages: 2, added: ["laptop"], initialize: { id: "a1" } });
    expect([...told.answered]).toEqual(["c1"]);
    expect([...told.asked]).toEqual(["a1", "a2"]);
});

describe("lines", () => {
    test("are cut wherever the bytes break, each with where it ends", () => {
        const text = Buffer.from(linesOf(prose("née"), prose("two")));
        for (let at = 0; at <= text.length; at += 1) {
            const cutter = new LineCutter();
            const cut = [...cutter.take(text.subarray(0, at)), ...cutter.take(text.subarray(at))];
            expect(cut.map(({ line }) => JSON.parse(line.toString("utf8")) as Said)).toEqual([prose("née"), prose("two")]);
            expect(cut.at(-1)?.end).toBe(text.length);
            expect(cutter.taken).toBe(text.length);
        }
    });

    test("carry where they end through a parse, and their type is their own and not one nested in them", () => {
        const line = Buffer.from(JSON.stringify(prose("x")));
        expect(endOf(JSON.parse(stamped(line, 12).toString("utf8")) as object)).toBe(12);
        expect(endOf({ type: "assistant" })).toBeUndefined();
        expect(typeOf(line)).toBe("assistant");
        expect(typeOf("not json")).toBeUndefined();
    });
});
