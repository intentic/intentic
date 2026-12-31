import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { saidAtOf, stepsSpanOf, timeMarksOf, turnEndOf } from "./rowTimes";
import { type ChatMessage, turnsOf } from "./transcript";

// When a transcript's rows happened, off the stamps the sandbox left on them, and which bands of steps say it at rest.

const MINUTE = 60_000;
const START = new Date(2026, 11, 30, 18, 4).getTime();
const at = (minutes: number): number => START + minutes * MINUTE;
const call = (from: number, to?: number): TranscriptTool => ({
    id: `call-${from}`, name: `Bash`, category: `execute`, status: `completed`, startedAt: at(from), ...(to === undefined ? {} : { endedAt: at(to) }),
});
const asked = (id: number, sent: number): ChatMessage => ({ id, role: `user`, text: `go`, sentAt: at(sent) });
// A reply its steps led to: opened on the first of them, its words `said` once they were done.
const reply = (id: number, opened: number, said: number, rest: Partial<ChatMessage> = {}): ChatMessage => ({
    id, role: `assistant`, text: `words`, openedAt: at(opened), saidAt: at(said), tools: [call(opened, said)], ...rest,
});

describe(`saidAtOf`, () => {
    it(`is when a prompt was sent and when the agent's words began, not when their row opened on a step`, () => {
        expect(saidAtOf(asked(1, 0))).toBe(at(0));
        expect(saidAtOf(reply(2, 1, 21))).toBe(at(21));
        expect(saidAtOf({ id: 3, role: `assistant`, text: `words`, openedAt: at(2) })).toBe(at(2));
    });

    it(`takes the end of the steps for a row recorded before its words were stamped`, () => {
        const { saidAt: _none, ...older } = reply(1, 1, 21);
        expect(saidAtOf(older)).toBe(at(21));
        // A call made after the words says nothing of when they came.
        expect(saidAtOf({ ...older, tools: [call(5, 9)] })).toBe(at(1));
        expect(saidAtOf({ id: 2, role: `assistant`, text: `words` })).toBeUndefined();
    });
});

it(`spans a stretch of steps from its first row opening to what it led to`, () => {
    expect(stepsSpanOf([{ id: 1, role: `assistant`, text: ``, openedAt: at(1), tools: [call(1, 6)] }, reply(2, 7, 12)])).toEqual({ from: at(1), to: at(12) });
    expect(stepsSpanOf([{ id: 1, role: `assistant`, text: ``, tools: [] }])).toBeUndefined();
});

describe(`timeMarksOf`, () => {
    it(`marks the first band, then each that comes five minutes or more after the last time said`, () => {
        expect([...timeMarksOf([reply(2, 0, 1), reply(3, 2, 5), reply(4, 5, 6), reply(5, 6, 10), reply(7, 900, 901)])]).toEqual([2, 4, 7]);
    });

    it(`passes over a band with no moment to say`, () => {
        const { openedAt: _opened, saidAt: _said, tools: _calls, ...bare } = reply(3, 40, 41);
        expect([...timeMarksOf([reply(2, 0, 1), { ...bare, thinking: `hm` }, reply(4, 50, 51)])]).toEqual([2, 4]);
    });
});

it(`ends a turn at the latest its record says`, () => {
    const [turn] = turnsOf([asked(1, 0), reply(2, 1, 21)]);
    expect(turnEndOf(turn!, undefined)).toBe(at(21));
    // The last answer took two minutes to write after its first word.
    expect(turnEndOf(turn!, 23 * MINUTE)).toBe(at(23));
    const [settled] = turnsOf([asked(1, 0), reply(2, 1, 21), { id: 3, role: `notice`, text: `Time`, noticeCode: { code: `timeSpent`, params: {} }, openedAt: at(24) }, { id: 4, role: `notice`, text: `later`, openedAt: at(90) }]);
    expect(turnEndOf(settled!, 23 * MINUTE)).toBe(at(24));
    expect(turnEndOf(turnsOf([{ id: 1, role: `user`, text: `go` }])[0]!, 5)).toBeUndefined();
});
