import { type ChatMessage, openedBeforeToday } from "./transcript";

// The day a chat began is said at its top only while it is not today (ChatTabs.vue, ChatPaneTurns.vue).
const at = (day: number, hour: number): number => new Date(2026, 11, day, hour).getTime();
const said = (id: number, sentAt?: number): ChatMessage => ({ id, role: `user`, text: `words`, ...(sentAt === undefined ? {} : { sentAt }) });

it(`tells when a chat from another day began, and nothing of one begun today`, () => {
    // By the calendar, not by the hours between: an evening's chat is yesterday's by the next breakfast.
    expect(openedBeforeToday([said(1, at(26, 23)), said(2, at(27, 8))], at(27, 8))).toBe(at(26, 23));
    expect(openedBeforeToday([said(1, at(27, 0)), said(2, at(27, 8))], at(27, 23))).toBeUndefined();
});

it(`reads it off the first message that carries a moment`, () => {
    expect(openedBeforeToday([said(1), said(2, at(24, 12))], at(27, 12))).toBe(at(24, 12));
    expect(openedBeforeToday([said(1)], at(27, 12))).toBeUndefined();
    expect(openedBeforeToday([], at(27, 12))).toBeUndefined();
});
