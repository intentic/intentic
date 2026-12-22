import { S2S_TYPING_EVERY_MS, S2S_TYPING_SHOWN_MS } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { CallContact, CallResult } from "../calls/call-client.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { createTyping } from "./typing.js";

// Who is writing, by a clock the test holds: what is heard is forgotten by itself, and what is told is told no oftener
// than it is worth, one call at a time, and not to a contact that does not answer.

const START = Date.parse("2026-12-22T09:00:00Z");
const row = (id: string, more: Partial<ContactRow> = {}): ContactRow => unstubbed<ContactRow>("contact", { id, state: "accepted", theirGrants: undefined, ...more });

type Answer = CallResult<"chat.typing">;
const OK: Answer = { ok: true, value: { ok: true } };

const typingWith = (answer: (on: boolean) => Promise<Answer> = async () => OK) => {
    const told: [string, boolean][] = [];
    const changes: string[][] = [];
    const call: CallContact = async (to, _method, input) => {
        const { on } = input as { on: boolean };
        told.push([to.id, on]);
        // SAFETY: the only method this module calls is chat.typing, whose answer this is.
        return (await answer(on)) as never;
    };
    const typing = createTyping({ call, now: Date.now, changed: () => changes.push([...typing.writing()]) });
    return { typing, told, changes };
};

beforeEach(() => {
    jest.useFakeTimers({ now: START });
});
afterEach(() => {
    jest.useRealTimers();
});

test("a contact heard writing is listed until it stops, and each change is said once", () => {
    const { typing, changes } = typingWith();
    typing.heard("ops", true);
    typing.heard("ops", true);
    typing.heard("ada", true);
    expect(typing.writing()).toEqual(["ops", "ada"]);
    typing.heard("ops", false);
    typing.heard("ops", false);
    expect(typing.writing()).toEqual(["ada"]);
    expect(changes).toEqual([["ops"], ["ops", "ada"], ["ada"]]);
});

test("one that never says it stopped is forgotten by itself, counted from the last it said", async () => {
    const { typing, changes } = typingWith();
    typing.heard("ops", true);
    await advanceTimersByTimeAsync(S2S_TYPING_SHOWN_MS - 1000);
    typing.heard("ops", true);
    await advanceTimersByTimeAsync(S2S_TYPING_SHOWN_MS - 1000);
    expect(typing.writing()).toEqual(["ops"]);
    await advanceTimersByTimeAsync(1000);
    expect(typing.writing()).toEqual([]);
    expect(changes).toEqual([["ops"], []]);
});

test("a contact is told once per beat while somebody writes, and once that they stopped", async () => {
    const { typing, told } = typingWith();
    const ops = row("ops");
    typing.tell(ops, false);
    for (let key = 0; key < 20; key += 1) {
        typing.tell(ops, true);
        await advanceTimersByTimeAsync(S2S_TYPING_EVERY_MS / 10);
    }
    typing.tell(ops, false);
    await advanceTimersByTimeAsync(0);
    typing.tell(ops, false);
    await advanceTimersByTimeAsync(0);
    expect(told).toEqual([["ops", true], ["ops", true], ["ops", true], ["ops", false]]);
});

test("one call at a time: what moved while one was out is said once it is back, the last of it alone", async () => {
    const out: ((answer: Answer) => void)[] = [];
    const { typing, told } = typingWith(() => new Promise((resolve) => out.push(resolve)));
    const ops = row("ops");
    typing.tell(ops, true);
    typing.tell(ops, false);
    typing.tell(ops, true);
    typing.tell(ops, false);
    expect(told).toEqual([["ops", true]]);
    out[0]?.(OK);
    await advanceTimersByTimeAsync(0);
    expect(told).toEqual([["ops", true], ["ops", false]]);
});

test("a message sent ends the writing without another word", async () => {
    const { typing, told } = typingWith();
    const ops = row("ops");
    typing.tell(ops, true);
    await advanceTimersByTimeAsync(0);
    typing.sent("ops");
    typing.tell(ops, false);
    typing.tell(ops, true);
    await advanceTimersByTimeAsync(0);
    expect(told).toEqual([["ops", true], ["ops", true]]);
});

test("one that does not answer is left alone for a minute, one too old to know the word for an hour", async () => {
    const refusals: Record<string, Answer> = {
        asleep: { ok: false, status: 0, message: "it did not answer" },
        old: { ok: false, status: 422, message: "no such method", code: "unknown_kind" },
    };
    const minutes = async (id: string): Promise<number> => {
        const { typing, told } = typingWith(async () => refusals[id] ?? OK);
        typing.tell(row(id), true);
        let waited = 0;
        while (told.length < 2 && waited < 90) {
            await advanceTimersByTimeAsync(60_000);
            waited += 1;
            typing.tell(row(id), true);
        }
        return waited;
    };
    expect(await minutes("asleep")).toBe(1);
    expect(await minutes("old")).toBe(60);
});

test("nobody is told who takes no messages from here", async () => {
    const { typing, told } = typingWith();
    typing.tell(row("asking", { state: "pending-out" }), true);
    typing.tell(row("closed", { theirGrants: { message: false, report: false, records: false, operate: false, wake: false } }), true);
    await advanceTimersByTimeAsync(0);
    expect(told).toEqual([]);
});
