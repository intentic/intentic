import { byDay, dayName, newestFirst } from "./beyondDays";

// Local wall-clock times, so the edges hold in whatever timezone the suite runs in.
const at = (year: number, month: number, day: number, hour = 12, minute = 0): number => new Date(year, month - 1, day, hour, minute).getTime();
const NOW = at(2026, 11, 25, 15, 30);

it(`cuts the found list at midnight rather than at a 24-hour count, newest first`, () => {
    const rows = [at(2026, 11, 24, 0, 0), at(2026, 11, 23, 18), at(2026, 11, 25, 0, 0), at(2026, 11, 24, 23, 59)].map((when) => ({ at: when }));
    expect(byDay(newestFirst(rows), NOW).map((day) => day.rows.map((row) => new Date(row.at).getHours()))).toEqual([[0], [23, 0], [18]]);
});

it(`names a time ahead of now as today, where it sorts, and adds the year only to another year's day`, () => {
    expect(dayName(at(2026, 11, 27), NOW).head).toBe(dayName(NOW, NOW).head);
    expect(dayName(at(2025, 12, 30), NOW).date).toContain(`2025`);
    expect(dayName(at(2026, 1, 2), NOW).date).not.toContain(`2026`);
});
