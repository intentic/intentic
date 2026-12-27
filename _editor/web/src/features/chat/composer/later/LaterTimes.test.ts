// The exact minutes and the whole hours stand side by side: a reset's row books that reset however it is chosen, and what
// is booked already is marked where its press is, or said by the field where no press names it.
import "@intentic/testing/dom";
import { formatWeekdayDayMonth } from "@intentic/ui/format";
import { h, nextTick } from "vue";
import type { ResetChoice } from "../../../../models/conversations/drafts/resetChoices";
import type { SendLater } from "../../../../models/conversations/drafts/sendLater";
import { mounting } from "../../../../testing/mounting";
import LaterTimes from "./LaterTimes.vue";

const at = (day: number, hour: number, minute = 0, second = 0): number => new Date(2026, 9, day, hour, minute, second).getTime();
const NOW = at(2, 20, 19);
const REOPEN: ResetChoice = { label: `5-hour session`, later: { kind: `at`, at: at(2, 22, 18, 20), reopen: true } };
// A second short of the hour, so its minute later still reads 23:00.
const WEEK: ResetChoice = { label: `Weekly`, later: { kind: `at`, at: at(2, 23, 0, 59) } };

const mount = mounting();
const pick = jest.fn();
let host: HTMLElement;
beforeEach(() => pick.mockClear());
const show = (picked?: number, from?: number): void => {
    host = mount({ render: () => h(LaterTimes, { now: NOW, picked, from, resets: [REOPEN, WEEK], onPick: pick }) });
};
const field = (): HTMLInputElement => host.querySelector(`input`)!;
const marked = (): (string | null)[] => [...host.querySelectorAll(`[aria-pressed="true"]`)].map((press) => press.getAttribute(`aria-label`));
const enter = async (text: string): Promise<void> => {
    field().value = text;
    field().dispatchEvent(new Event(`input`));
    await nextTick();
    field().dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
};

it.each<[string, () => Promise<void> | void, SendLater[][]]>([
    [`a reset's row`, () => host.querySelector<HTMLButtonElement>(`[data-later-reset]`)!.click(), [[REOPEN.later]]],
    [`that reset's minute typed`, () => enter(`2218`), [[REOPEN.later]]],
    [`the reset behind an hour it falls just after`, () => host.querySelector<HTMLButtonElement>(`[aria-label^="23:00"]`)!.click(), [[WEEK.later]]],
    [`any other minute typed`, () => enter(`22:19`), [[{ kind: `at`, at: at(2, 22, 19) }]]],
    [`a minute already past today, tomorrow`, () => enter(`9`), [[{ kind: `at`, at: at(3, 9) }]]],
    [`nothing for words that are no time`, () => enter(`soon`), []],
])(`books %s`, async (_what, choose, booked) => {
    show();
    await choose();
    expect(pick.mock.calls).toEqual(booked);
});

it(`marks what is booked by the minute it reads as, and says one no press names`, () => {
    show(at(2, 22, 18));
    expect(marked()).toEqual([`5-hour session, 22:18 today · 1h 59m`]);
    show(at(2, 22));
    expect(marked()).toEqual([`22:00 today · 1h 41m`]);
    show(at(2, 21, 20));
    expect([marked(), field().placeholder]).toEqual([[], `21:20 today · 1h 1m`]);
});

// A held turn's hours start after its reset, which a spent week puts days ahead.
it(`heads each day of the hours by its name, or by its date past tomorrow`, () => {
    const days = (): (string | null)[] => [...host.querySelectorAll(`[role="group"]`)].map((group) => group.getAttribute(`aria-label`));
    show();
    expect(days()).toEqual([`After reset`, `Today`, `Tomorrow`]);
    show(undefined, at(5, 21, 30));
    expect(days()).toEqual([`After reset`, formatWeekdayDayMonth(at(5, 0)), formatWeekdayDayMonth(at(6, 0))]);
});
