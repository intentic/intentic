import type { HeldLogs, HeldPast } from "../../agent/run/held/held-engine.js";
import { CODEX_HELD } from "./codex-held.js";
import { codexHooksConfig } from "./codex-hooks.js";

// What the logs of a Codex app-server say about going on with it.

const log = (...messages: readonly object[]): string => messages.map((message) => `${JSON.stringify(message)}\n`).join("");

const words = (...texts: readonly string[]): object => ({ threadId: "th", input: texts.map((text) => ({ type: "text", text })) });
const OPENED = [
    { id: 1, method: "initialize", params: {} },
    { method: "initialized" },
    { id: 2, method: "thread/start", params: { config: { model: "m", ...codexHooksConfig("the-key", true) } } },
    { id: 3, method: "turn/start", params: words("go") },
];
const logs = (told: readonly object[], said: readonly object[] = [], ended = false): HeldLogs => ({ input: log(...told), output: Buffer.from(log(...said)), notes: [], ended });

const taken = (from: HeldLogs): HeldPast => {
    const past = CODEX_HELD.past(from);
    if ("not" in past) {
        throw new Error(past.not);
    }
    return past;
};

test.each([
    ["no prompt yet", logs(OPENED.slice(0, 3)), "had not been told its prompt"],
    ["stopped", logs([...OPENED, { id: 4, method: "turn/interrupt", params: {} }]), "being stopped"],
    ["dead mid-turn", logs(OPENED, [{ method: "turn/started", params: {} }], true), "gone before its turn was over"],
])("a Codex with %s is not gone on with, and why is said", (_what, from, why) => {
    expect((CODEX_HELD.past(from) as { readonly not: string }).not).toContain(why);
});

test("the key its hooks show at the gate is read back from how its thread was opened", () => {
    expect(taken(logs(OPENED)).hookKey).toBe("the-key");
});

test("what was said into the turn is counted once, where Codex refused a steer and the next turn carried it", () => {
    const steer = (id: number, text: string): object => ({ id, method: "turn/steer", params: words(text) });
    const past = taken(
        logs([...OPENED, steer(4, "a"), steer(5, "b"), { id: 6, method: "turn/start", params: words("b", "c") }], [
            { id: 4, result: {} },
            { id: 5, error: { code: -32600, message: "no active turn to steer" } },
        ]),
    );
    expect([past.steered, past.again]).toEqual([3, ["a", "b", "c"]]);
    expect(CODEX_HELD.says(JSON.stringify(steer(9, "b")), ["b", "c"])).toBe(1);
    expect(CODEX_HELD.says(JSON.stringify({ id: 9, method: "turn/start", params: words("b", "c") }), ["b", "c", "d"])).toBe(2);
    expect(CODEX_HELD.says(JSON.stringify({ id: 9, method: "skills/list" }), ["b"])).toBeUndefined();
});
