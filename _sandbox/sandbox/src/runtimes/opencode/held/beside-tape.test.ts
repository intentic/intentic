import type { OpenCodeEvent } from "@opencode/client";
import { BesideTape } from "./beside-tape.js";

// What a held turn's tape and the server's own stream have between them, and where a card goes in it.

const called = (id: string, sessionID = "ses_own"): OpenCodeEvent => ({ id, type: "session.tool.called", data: { sessionID } }) as unknown as OpenCodeEvent;

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

test("a card waits for the tape to have the call it is about, and the frames behind it wait with it", () => {
    const beside = new BesideTape();
    const drawn: string[] = [];
    beside.after(() => drawn.push("before anything"));
    beside.heard(called("evt_1"), true);
    beside.after(() => drawn.push("card"));
    beside.heard(called("evt_2"), true);
    beside.after(() => drawn.push("settled"));
    expect(drawn).toEqual(["before anything"]);
    beside.taped("evt_1");
    expect(drawn).toEqual(["before anything", "card"]);
    beside.taped("evt_2");
    expect(drawn).toEqual(["before anything", "card", "settled"]);
});

test("nothing waits for another turn's session, for an event no tape has, or for one the tape held already", () => {
    const beside = new BesideTape(["evt_0"]);
    beside.heard(called("evt_0"), true);
    beside.heard(called("evt_1", "ses_other"), false);
    beside.heard({ id: "evt_2", type: "permission.asked", data: { sessionID: "ses_own" } } as unknown as OpenCodeEvent, true);
    const drawn: string[] = [];
    beside.after(() => drawn.push("card"));
    expect(drawn).toEqual(["card"]);
});

test("a card of a call the stream does not have either waits for the call", () => {
    const beside = new BesideTape();
    const calls: string[] = [];
    const drawn: string[] = [];
    beside.after(() => drawn.push("card"), () => calls.length > 0);
    beside.taped("evt_1");
    expect(drawn).toEqual([]);
    calls.push("call_1");
    beside.taped("evt_2");
    expect(drawn).toEqual(["card"]);
});

test("a card is not kept for good by an event the tape never has", () => {
    const beside = new BesideTape();
    beside.heard(called("evt_1"), true);
    const drawn: string[] = [];
    beside.after(() => drawn.push("card"));
    jest.advanceTimersByTime(2_000);
    expect(drawn).toEqual(["card"]);
});

test("a tape that ends hands over what it missed, and the stream speaks from there on", () => {
    const beside = new BesideTape();
    expect([called("evt_1"), called("evt_2"), called("evt_3")].map((event) => beside.heard(event, true))).toEqual([false, false, false]);
    beside.taped("evt_1");
    expect(beside.end().map(({ id }) => id)).toEqual(["evt_2", "evt_3"]);
    beside.taped("evt_2");
    expect([called("evt_2"), called("evt_4")].map((event) => beside.heard(event, true))).toEqual([false, true]);
});
