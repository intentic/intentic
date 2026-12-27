import { bookable, hourChoices, LATEST_SEND_MS, laterOfQueue, SOONEST_SEND_MS, timeChoices } from "./sendLater";

// When the next message goes, when not now: the quick times the panel offers against the reader's own clock, how a
// picked time is said, the bounds the sandbox keeps a booking within, and the wire's spelling of a pick. Every instant
// is built on the reader's own clock, so the suite reads the same in any zone.

const at = (day: number, hour: number, minute = 0): number => new Date(2026, 9, day, hour, minute).getTime();
const HOUR = 60 * 60 * 1_000;

// 2026-10-02 is a Friday.
const FRIDAY = 2;

describe(`the quick times`, () => {
    it(`offers an hour and three out, tonight, tomorrow morning, and from a Friday Monday morning`, () => {
        const choices = timeChoices(at(FRIDAY, 14, 0));
        expect(choices.map((choice) => choice.key)).toEqual([`hour`, `hours`, `tonight`, `morning`, `monday`]);
        expect(choices.map((choice) => choice.label)).toEqual([`In an hour`, `In 3 hours`, `Tonight`, `Tomorrow morning`, `Monday morning`]);
        expect(choices.map((choice) => choice.at)).toEqual([at(FRIDAY, 15), at(FRIDAY, 17), at(FRIDAY, 22), at(3, 9), at(5, 9)]);
    });

    // Tonight earns its row only while it is further than the three hours the row above already reaches.
    it(`leaves tonight out once it is no further than three hours away`, () => {
        expect(timeChoices(at(FRIDAY, 19, 0)).map((choice) => choice.key)).toEqual([`hour`, `hours`, `morning`, `monday`]);
        expect(timeChoices(at(FRIDAY, 18, 59)).map((choice) => choice.key)).toContain(`tonight`);
    });

    // A Saturday's Monday is two days out; a Sunday's tomorrow already is Monday; a weekday has no weekend to skip.
    it(`offers Monday morning only from a Friday or a Saturday`, () => {
        expect(timeChoices(at(3, 10)).find((choice) => choice.key === `monday`)?.at).toBe(at(5, 9));
        expect(timeChoices(at(4, 10)).map((choice) => choice.key)).not.toContain(`monday`);
        expect(timeChoices(at(7, 10)).map((choice) => choice.key)).not.toContain(`monday`);
    });
});

// The send menu's whole hours: half a day of them, the night ones too.
describe(`the hours`, () => {
    // Closer than the soonest a booking may be, the next hour is "now" with extra steps: the grid starts one later.
    it(`skips an hour less than a minute away`, () => {
        expect(hourChoices(at(FRIDAY, 13, 59) + 30_000)[0]).toBe(at(FRIDAY, 15));
        expect(hourChoices(at(FRIDAY, 13, 58))[0]).toBe(at(FRIDAY, 14));
    });

    // An evening's twelve hours stopped at 07:00, short of the morning most of them are booked for.
    it(`fills tomorrow's last row, so an evening reaches the morning`, () => {
        const span = (now: number) => {
            const hours = hourChoices(now);
            return [hours[0], hours.at(-1), hours.length];
        };
        expect(span(at(FRIDAY, 20, 19))).toEqual([at(FRIDAY, 21), at(3, 11), 15]);
        expect(span(at(FRIDAY, 8, 30))).toEqual([at(FRIDAY, 9), at(FRIDAY, 20), 12]);
    });

    // An hour before the reset would only be refused again, and a week's reset stands days ahead.
    it(`starts after the reset a held turn waits for`, () => {
        expect(hourChoices(at(FRIDAY, 19, 38), at(FRIDAY, 20)).slice(0, 4)).toEqual([at(FRIDAY, 21), at(FRIDAY, 22), at(FRIDAY, 23), at(3, 0)]);
        const far = hourChoices(at(FRIDAY, 19), at(5, 14, 20));
        expect([far[0], far.at(-1), far.length]).toEqual([at(5, 15), at(6, 5), 15]);
    });
});

describe(`what can be booked`, () => {
    it(`keeps a time between a minute and thirty days ahead, the edges included`, () => {
        const now = at(FRIDAY, 14);
        expect(bookable(now + SOONEST_SEND_MS, now)).toBe(true);
        expect(bookable(now + SOONEST_SEND_MS - 1, now)).toBe(false);
        expect(bookable(now + LATEST_SEND_MS, now)).toBe(true);
        expect(bookable(now + LATEST_SEND_MS + 1, now)).toBe(false);
        expect(LATEST_SEND_MS).toBe(30 * 24 * HOUR);
    });
});

describe(`a pick on the wire, and back`, () => {
    // The queue's own fields: every message's booking from a sandbox that books the whole queue, the soonest message's
    // from one that books each (bookings.test.ts has the messages' own).
    it(`reads a scheduled queue's hold back as the pick that re-times it, and nothing from any other hold`, () => {
        expect(laterOfQueue({ paused: `scheduled`, until: 5_000 })).toEqual({ kind: `at`, at: 5_000 });
        expect(laterOfQueue({ paused: `scheduled`, after: `brave-otter` })).toEqual({ kind: `after`, conversationId: `brave-otter` });
        expect(laterOfQueue({ paused: `stopped` })).toBeUndefined();
        expect(laterOfQueue({ paused: `scheduled` })).toBeUndefined();
        expect(laterOfQueue(undefined)).toBeUndefined();
    });
});
