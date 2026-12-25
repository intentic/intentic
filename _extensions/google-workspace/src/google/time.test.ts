import { defaultEnd, parseWhen, toInstant } from "./time.js";

/* A fixed instant, mid-summer so the Berlin cases exercise a DST offset, and late enough in the UTC evening that Berlin is ALREADY ON THE NEXT DAY. */
const NOW = new Date("2026-08-09T22:30:00Z");
const BERLIN = "Europe/Berlin";

it.each([
    ["now", BERLIN, { dateTime: "2026-08-09T22:30:00.000Z" }],
    ["+2h", BERLIN, { dateTime: "2026-08-10T00:30:00.000Z" }],
    ["-30m", BERLIN, { dateTime: "2026-08-09T22:00:00.000Z" }],
    ["+1w", BERLIN, { dateTime: "2026-08-16T22:30:00.000Z" }],
    // `today` is the calendar's day, not the container's.
    ["today", BERLIN, { date: "2026-08-10" }],
    ["today", "UTC", { date: "2026-08-09" }],
    // A wall-clock time is paired with the zone it is meant in, never converted.
    ["tomorrow 09:00", BERLIN, { dateTime: "2026-08-11T09:00:00", timeZone: BERLIN }],
    ["2026-08-12 14:00", BERLIN, { dateTime: "2026-08-12T14:00:00", timeZone: BERLIN }],
    ["2026-08-12T14:00:00+02:00", BERLIN, { dateTime: "2026-08-12T14:00:00+02:00" }],
    ["2026-08-12", BERLIN, { date: "2026-08-12" }],
])("parseWhen reads %s in %s", (text, zone, when) => {
    expect(parseWhen(text, NOW, zone)).toEqual(when);
});

it("parseWhen refuses what it cannot read", () => {
    expect(() => parseWhen("next tuesday-ish", NOW, BERLIN)).toThrow(/accepted: `now`/);
});

it.each([
    // Google's end.date is exclusive, so an all-day event that starts and ends on the same date is rejected.
    [{ date: "2026-08-12" }, { date: "2026-08-13" }],
    [{ dateTime: "2026-08-12T14:00:00", timeZone: BERLIN }, { dateTime: "2026-08-12T15:00:00", timeZone: BERLIN }],
    [{ dateTime: "2026-08-12T12:00:00Z" }, { dateTime: "2026-08-12T13:00:00.000Z" }],
])("an event starting at %j ends by default at %j", (start, end) => {
    expect(defaultEnd(start)).toEqual(end);
});

it.each([
    ["2026-08-12 14:00", "2026-08-12T14:00:00+02:00"],
    ["2026-01-12 14:00", "2026-01-12T14:00:00+01:00"],
    ["2026-08-12", "2026-08-12T00:00:00+02:00"],
    ["+2h", "2026-08-10T00:30:00.000Z"],
])("toInstant puts %s on the zone's own offset", (text, instant) => {
    expect(toInstant(text, NOW, BERLIN)).toBe(instant);
});
