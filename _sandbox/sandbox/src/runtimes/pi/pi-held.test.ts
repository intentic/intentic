import type { HeldLogs, HeldPast } from "../../agent/run/held/held-engine.js";
import { PI_HELD } from "./pi-held.js";

// What the logs of a Pi say about going on with it, and what its new client and it hear of each other.

const log = (...messages: readonly object[]): string => messages.map((message) => `${JSON.stringify(message)}\n`).join("");

const OPENED = [{ type: "get_state", id: "req-1" }, { type: "prompt", message: "go", id: "req-2" }];
const logs = (told: readonly object[], said: readonly object[] = [], over: Partial<HeldLogs> = {}): HeldLogs => ({
    input: log(...told),
    output: Buffer.from(log(...said)),
    notes: [{ dir: "/tmp/intentic-pi-a" }],
    ended: false,
    ...over,
});

const taken = (from: HeldLogs): HeldPast => {
    const past = PI_HELD.past(from);
    if ("not" in past) {
        throw new Error(past.not);
    }
    return past;
};

test.each([
    ["no prompt yet", logs([{ type: "get_state", id: "req-1" }]), "had not been told its prompt"],
    ["a second prompt", logs([...OPENED, { type: "prompt", message: "Go ahead.", id: "req-3" }]), "past its first prompt"],
    ["stopped", logs([...OPENED, { type: "abort", id: "req-3" }]), "being stopped"],
    ["dead mid-turn", logs(OPENED, [{ type: "agent_start" }], { ended: true }), "gone before its turn was over"],
    ["no word of its folder", logs(OPENED, [], { notes: [] }), "where its hooks ask"],
])("a Pi with %s is not gone on with, and why is said", (_what, from, why) => {
    expect((PI_HELD.past(from) as { readonly not: string }).not).toContain(why);
});

test("one that was over before it ended is", () => {
    expect(taken(logs(OPENED, [{ type: "agent_start" }, { type: "agent_settled" }], { ended: true })).steered).toBe(0);
});

test("what was said into the turn is counted once, however Pi took it", () => {
    const past = taken(logs([...OPENED, { type: "steer", message: "a", id: "req-3" }, { type: "follow_up", message: "a", id: "req-4" }, { type: "steer", message: "b", id: "req-5" }]));
    expect([past.steered, past.again]).toEqual([2, ["a", "b"]]);
    expect(PI_HELD.says(JSON.stringify({ type: "steer", message: "a" }), ["a", "b"])).toBe(1);
    expect(PI_HELD.says(JSON.stringify({ type: "steer", message: "a" }), ["b"])).toBe(0);
    expect(PI_HELD.says(JSON.stringify({ type: "prompt", message: "go" }), ["b"])).toBe(0);
    expect(PI_HELD.says(JSON.stringify({ type: "get_state" }), ["b"])).toBeUndefined();
});

test("an open question of its is put again, and one that was answered or ran out by itself is not", () => {
    const toClient: { readonly id?: string }[] = [];
    const said = [
        { type: "response", id: "req-1", success: true },
        { type: "response", id: "req-2", success: true },
        { type: "extension_ui_request", id: "ui-1", method: "select" },
        { type: "extension_ui_request", id: "ui-2", method: "confirm", timeout: 1000 },
        { type: "extension_ui_request", id: "ui-3", method: "input" },
    ];
    const from = logs([...OPENED, { type: "extension_ui_response", id: "ui-1", value: "Blue" }], said);
    const lines = taken(from).lines({ toClient: (bytes) => toClient.push(JSON.parse(bytes.toString("utf8"))), toAgent: () => undefined, said: from.output.length });
    let end = 0;
    for (const line of from.output.toString("utf8").trimEnd().split("\n")) {
        end += line.length + 1;
        lines.fromAgent(Buffer.from(line), end);
    }
    expect(lines.fromClient(JSON.stringify({ type: "get_state", id: "req-1" }))).toBeUndefined();
    expect(lines.fromClient(JSON.stringify({ type: "prompt", message: "go", id: "req-2" }))).toBeUndefined();
    expect(toClient.map(({ id }) => id)).toEqual(["req-1", "req-2", "ui-3"]);
    // A command the last daemon never sent goes to Pi under an id of this one's.
    expect(JSON.parse(lines.fromClient(JSON.stringify({ type: "get_session_stats", id: "req-3" }))!.toString("utf8"))).toEqual({ type: "get_session_stats", id: "t1-req-3" });
    expect(lines.fromClient(JSON.stringify({ type: "extension_ui_response", id: "ui-3", value: "x" }))).toBeDefined();
});

// The boot's sweep spares that terminal, with the command under way in it.
test("its commands' terminal is named after its session's own id, not the file the conversation keeps", () => {
    expect(PI_HELD.terminalKey?.("/history/pi/sessions/2026-12-31T11-26-42-973Z_0197a3c2-1111-7222-8333-944455556666.jsonl")).toBe("0197a3c2-1111-7222-8333-944455556666");
});
