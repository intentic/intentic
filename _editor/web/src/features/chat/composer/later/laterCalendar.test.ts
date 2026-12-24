import { calendarWeeks, clockText, defaultClock, draftInstant, moveDay, parseClock, stepClock, typedInstant } from "./laterCalendar";

// The send-later picker as values. Every instant is built on the reader's own clock, so it reads the same in any zone.
const at = (month: number, day: number, hour = 0, minute = 0): number => new Date(2026, month - 1, day, hour, minute).getTime();
const clock = (hour: number, minute = 0): number => hour * 60 + minute;

// 2026-10-11 is a Sunday: the last day of a Monday week, so the window's thirty days reach into a sixth week.
it(`lays the booking window out in whole weeks from the reader's first weekday`, () => {
    const weeks = calendarWeeks(at(10, 11, 1, 25), 1);
    expect(weeks.map((week) => week.length)).toEqual([7, 7, 7, 7, 7, 7]);
    const days = weeks.flat();
    expect([days[0]?.day, days.at(-1)?.day]).toEqual([at(10, 5), at(11, 15)]);
    expect(days.filter((day) => day.today).map((day) => day.day)).toEqual([at(10, 11)]);
    const bookable = days.filter((day) => day.bookable);
    expect([bookable.length, bookable[0]?.day, bookable.at(-1)?.day]).toEqual([31, at(10, 11), at(11, 10)]);

    const fromSunday = calendarWeeks(at(10, 11, 1, 25), 0);
    expect([fromSunday.length, fromSunday[0]?.[0]?.day]).toEqual([5, at(10, 11)]);
});

// A minute before midnight, the soonest bookable minute is already tomorrow's.
it(`leaves today out once no minute of it can be booked`, () => {
    const days = calendarWeeks(at(10, 11, 23, 59) + 30_000, 1).flat();
    expect(days.find((day) => day.today)?.bookable).toBe(false);
    expect(days.find((day) => day.bookable)?.day).toBe(at(10, 12));
});

it(`moves the keyboard's day by days and weeks, never off the window`, () => {
    const now = at(10, 11, 9);
    expect([moveDay(at(10, 12), 7, now), moveDay(at(10, 12), -7, now), moveDay(at(11, 8), 7, now)]).toEqual([at(10, 19), at(10, 11), at(11, 10)]);
});

it.each<[string, number | undefined]>([
    ...([[`9`, 9], [`09`, 9], [`930`, 9, 30], [`0930`, 9, 30], [`9:30`, 9, 30], [`9.30`, 9, 30], [`9h30`, 9, 30], [` 21:05 `, 21, 5]] as const)
        .map(([text, hour, minute]): [string, number] => [text, clock(hour, minute)]),
    ...([[`9pm`, 21], [`9:30 am`, 9, 30], [`12am`, 0], [`12 PM`, 12], [`0:00`, 0], [`23:59`, 23, 59]] as const)
        .map(([text, hour, minute]): [string, number] => [text, clock(hour, minute)]),
    ...[``, `24:00`, `9:60`, `13pm`, `0am`, `noon`, `9:3`, `12345`].map((text): [string, undefined] => [text, undefined]),
    // Refused by length before any pattern runs over it.
    [`9${` `.repeat(31)}`, clock(9)],
    [`9${` `.repeat(32)}`, undefined],
    [`9${`\t`.repeat(8192)}!`, undefined],
])(`reads a typed time: %j`, (text, minutes) => {
    expect(parseClock(text)).toBe(minutes);
});

it(`writes a time on the 24-hour clock, and steps it by quarter hours round the clock`, () => {
    expect(clockText(clock(9, 5))).toBe(`09:05`);
    const steps = [[clock(9, 5), 1], [clock(9, 15), 1], [clock(9, 5), -1], [clock(9), -1], [clock(23, 50), 1], [0, -1]] as const;
    expect(steps.map(([from, by]) => clockText(stepClock(from, by)))).toEqual([`09:15`, `09:30`, `09:00`, `08:45`, `00:00`, `23:45`]);
});

it(`gives a later day nine in the morning, and today the next step still ahead`, () => {
    const today = at(10, 11);
    expect(defaultClock(at(10, 14), at(10, 11, 1, 25))).toBe(clock(9));
    // 01:59:15 is a minute from 02:00:15, which is past two: the next whole hour still ahead is three.
    const nows = [at(10, 11, 1, 25), at(10, 11, 1, 59) + 15_000, at(10, 11, 23, 20), at(10, 11, 23, 50)];
    expect(nows.map((now) => clockText(defaultClock(today, now)))).toEqual([`02:00`, `03:00`, `23:30`, `23:51`]);
});

it(`books a day at its time or its default, and a time alone at its next one`, () => {
    const now = at(10, 11, 14, 20);
    expect(draftInstant({ day: at(10, 14), clock: clock(15) }, now)).toBe(at(10, 14, 15));
    expect(draftInstant({ day: at(10, 14) }, now)).toBe(at(10, 14, 9));
    expect(draftInstant({}, now)).toBeUndefined();
    const typed = [`1830`, `6pm`, `9`, `14:20`, ``, `25:00`, `soon`].map((text) => typedInstant(text, now));
    expect(typed).toEqual([at(10, 11, 18, 30), at(10, 11, 18), at(10, 12, 9), at(10, 12, 14, 20), undefined, undefined, undefined]);
});
