import { formatClock, formatDate, formatDayMonth, formatWeekdayTime } from "@intentic/ui/format";
import { dateGroupOf, dateLine } from "./homeDates";

// Local wall-clock times, so the edges hold in whatever timezone the suite runs in.
const at = (year: number, month: number, day: number, hour = 12, minute = 0): number => new Date(year, month - 1, day, hour, minute).getTime();
const NOW = at(2026, 10, 7, 15, 30);

it.each([
    // The last days split at midnight, not at a 24-hour count.
    [at(2026, 10, 7, 0, 0), `today`],
    [at(2026, 10, 6, 23, 59), `yesterday`],
    [at(2026, 10, 6, 0, 0), `yesterday`],
    [at(2026, 10, 5, 23, 59), `week`],
    [at(2026, 9, 30, 0, 0), `week`],
    [at(2026, 9, 29, 23, 59), `month`],
    [at(2026, 9, 7, 0, 0), `month`],
    [at(2026, 9, 6, 23, 59), `m-2026-09`],
    [at(2025, 12, 31), `y-2025`],
    // A clock that disagrees: the newest thing there.
    [at(2026, 10, 9), `today`],
    [undefined, `undated`],
])(`seats a file changed at %p under %s`, (mtime, key) => {
    expect<string>(dateGroupOf(mtime, NOW).key).toBe(key);
});

it.each([
    [at(2026, 10, 6, 0, 0), formatClock],
    [at(2026, 9, 30, 0, 0), formatWeekdayTime],
    [at(2026, 3, 14), formatDayMonth],
    [at(2024, 3, 14), formatDate],
])(`says under a file changed at %p what its heading leaves out`, (mtime, format) => {
    expect(dateLine(mtime, NOW)).toBe(format(mtime));
});
