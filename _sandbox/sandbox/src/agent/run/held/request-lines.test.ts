import { setImmediate } from "node:timers/promises";
import { type Logged, JSON_RPC, loggedIn, messagesIn, RequestLines } from "./request-lines.js";

afterEach(() => jest.useRealTimers());

// A client that did not start its agent, and the agent's log: what each of the two hears of the other.

const log = (...messages: readonly object[]): string => messages.map((message) => `${JSON.stringify(message)}\n`).join("");

const isPrompt = (message: { readonly [field: string]: unknown }): boolean => message["method"] === "prompt";

const between = (told: string, said: number, drops?: (message: { readonly [field: string]: unknown }) => boolean) => {
    const toClient: { readonly [field: string]: unknown }[] = [];
    const logged: Logged = loggedIn(JSON_RPC, messagesIn(told), isPrompt);
    const lines = new RequestLines(JSON_RPC, logged, { toClient: (bytes) => toClient.push(JSON.parse(bytes.toString("utf8"))), toAgent: () => undefined, said }, drops);
    let end = 0;
    return {
        lines,
        heard: () => toClient.splice(0).map(({ at: _at, ...message }) => message),
        plays: (...messages: readonly object[]) => {
            for (const message of messages) {
                const text = Buffer.from(JSON.stringify(message));
                end += text.length + 1;
                lines.fromAgent(text, end);
            }
        },
        says: (message: object) => {
            const bytes = lines.fromClient(JSON.stringify(message));
            return bytes === undefined ? undefined : JSON.parse(bytes.toString("utf8"));
        },
    };
};

const PAST = 1_000_000;

const OPENING = log({ method: "open", id: 1 }, { method: "opened" }, { method: "skills", id: 2 }, { method: "prompt", id: 3 });

test("a request made before is answered under its new number, and what followed the answer waits for it", () => {
    const { says, plays, heard } = between(OPENING, PAST);
    plays({ id: 1, result: "open" }, { method: "ready" }, { id: 2, result: [] }, { id: 3, result: "started" }, { method: "word" });
    expect(heard()).toEqual([]);
    expect(says({ method: "open", id: 11 })).toBeUndefined();
    // The client is given its answer, and its word before the next thing the agent said.
    expect(heard()).toEqual([{ id: 11, result: "open" }]);
    expect(says({ method: "opened" })).toBeUndefined();
    expect(heard()).toEqual([{ method: "ready" }]);
    expect(says({ method: "skills", id: 12 })).toBeUndefined();
    expect(heard()).toEqual([{ id: 12, result: [] }]);
    expect(says({ method: "prompt", id: 13 })).toBeUndefined();
    expect(heard()).toEqual([{ id: 13, result: "started" }, { method: "word" }]);
});

test("the agent's word that only tells is not held back for long before the prompt", () => {
    jest.useFakeTimers();
    const { says, plays, heard } = between(OPENING, PAST);
    plays({ id: 1, result: "open" }, { method: "ready" });
    says({ method: "open", id: 11 });
    expect(heard()).toEqual([{ id: 11, result: "open" }]);
    jest.advanceTimersByTime(1_000);
    expect(heard()).toEqual([{ method: "ready" }]);
});

test("a request still open as its daemon went is answered to the client that made it again", () => {
    const { says, plays, heard } = between(log({ method: "prompt", id: 1 }, { method: "steer", id: 2, params: "a" }), 0);
    says({ method: "prompt", id: 5 });
    says({ method: "steer", id: 6, params: "a" });
    plays({ id: 2, result: "taken" }, { id: 1, result: "started" });
    expect(heard()).toEqual([
        { id: 6, result: "taken" },
        { id: 5, result: "started" },
    ]);
});

test("a new request has a number no daemon asked under, and its answer the client's own", () => {
    const { says, plays, heard } = between(log({ method: "prompt", id: 1 }, { method: "steer", id: "t1-4" }), 0);
    says({ method: "prompt", id: 1 });
    says({ method: "steer", id: 2 });
    plays({ id: 1, result: "started" }, { id: "t1-4", result: "taken" });
    heard();
    expect(says({ method: "steer", id: 3 })).toEqual({ method: "steer", id: "t2-3" });
    plays({ id: "t2-3", error: "no" });
    expect(heard()).toEqual([{ id: 3, error: "no" }]);
});

test("what the agent asked and was answered goes nowhere, and what is open is asked in its place", () => {
    const { says, plays, heard } = between(log({ method: "prompt", id: 1 }, { id: 7, result: "yes" }, { id: 8, error: { code: 1 } }), PAST);
    says({ method: "prompt", id: 1 });
    plays({ id: 1, result: "started" }, { method: "may", id: 7 }, { method: "what", id: 8 }, { method: "word" }, { method: "may", id: 9 });
    expect(heard()).toEqual([{ id: 1, result: "started" }, { method: "word" }, { method: "may", id: 9 }]);
    expect(says({ id: 9, result: "no" })).toEqual({ id: 9, result: "no" });
});

test("an answer to a request nobody made is nobody's, and what its engine drops is not played", () => {
    const { says, plays, heard } = between(log({ method: "prompt", id: 1 }), 120, (message) => message["method"] === "retrying");
    says({ method: "prompt", id: 1 });
    plays({ id: 1, result: "started" }, { id: 44, result: "?" }, { method: "retrying" }, { method: "a long word, past what was said before this daemon came" }, { method: "retrying" });
    expect(heard().map((message) => message["method"] ?? message["id"])).toEqual([1, "a long word, past what was said before this daemon came", "retrying"]);
});

test("its end waits for its last word to go on", async () => {
    const { says, plays, lines } = between(log({ method: "prompt", id: 1 }), PAST);
    plays({ id: 1, result: "started" }, { method: "word" });
    let passed = false;
    void lines.passed().then(() => (passed = true));
    // Every promise that could resolve by now has.
    await setImmediate();
    expect(passed).toBe(false);
    says({ method: "prompt", id: 2 });
    await setImmediate();
    expect(passed).toBe(true);
});
