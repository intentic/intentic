import { utcDayOf } from "@intentic/sandbox-contract/time/zone";

/* HOW LONG A NOTE NOBODY OPENS STAYS (2026-12-23). Notes agents write are only worth keeping while agents open them, and
   nothing else about a note says whether it is worth keeping: not its age, not its size. So one rule decides it: a note
   stays while some conversation opens it, and leaves after enough days of work without one.

   Days of WORK, not of the calendar: a day counts only when an agent turn ran on it, so a sandbox left alone over a
   holiday comes back with every note it had. And the fuller the folder, the sooner an unopened note leaves, so the folder
   cannot outgrow what is really opened: past its room the days shrink in proportion, down to a floor that still gives a
   note two weeks of work to prove itself. Nothing about it is a judgement of the note's words. */

export const NOTE_DAYS = 60;
const NOTE_DAYS_FLOOR = 14;
// About fifty notes of the length agents write them (2.9 KB on average here, 2026-12-22).
export const NOTES_ROOM_BYTES = 150_000;

/** How many days of work a note stays unopened in a folder holding this many bytes. */
export const keepDaysFor = (bytes: number): number =>
    bytes <= NOTES_ROOM_BYTES ? NOTE_DAYS : Math.max(NOTE_DAYS_FLOOR, Math.floor((NOTE_DAYS * NOTES_ROOM_BYTES) / bytes));

/** The days of work since an instant, the day it fell on not counted. `days` are UTC days, in any order. */
const workedSince = (days: readonly string[], since: number): number => {
    const from = utcDayOf(since);
    return days.filter((day) => day > from).length;
};

/** How many more days of work until an unopened note leaves; 0 once it is due. */
export const daysLeft = (days: readonly string[], since: number, keepDays: number): number => Math.max(0, keepDays - workedSince(days, since));

// A note whose name starts with `_` describes the folder (its vocabulary) rather than being looked up in it.
export const describesFolder = (path: string): boolean => path.slice(path.lastIndexOf("/") + 1).startsWith("_");
