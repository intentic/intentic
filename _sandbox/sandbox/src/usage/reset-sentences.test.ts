import { localZone, UTC, type Zone } from "@intentic/sandbox-contract/time/zone";
import { latestOf, namedPeriod, namedReset } from "./reset-sentences.js";

/* A loop hands a spent allowance over with its own retry instant, which is when it would ask again, not when the plan
   reopens. These are the vendors' own sentences from turns that were booked at the loop's instant instead (2026-10-17). */

// The afternoon the Codex refusal came, on the container's UTC clock, which the vendor's loop reads too.
const NOW = Date.UTC(2026, 9, 17, 13, 11, 15);
const at = (seconds: number): number => Math.ceil(NOW / 1000 + seconds);

// A wall clock is read on the zone the loop wrote it on, named per case, so no runner's own zone decides these.
const UTC_CLOCK = UTC;
// SAFETY: Europe/Warsaw is an IANA id ICU knows (time/zone.test.ts isZone), which is all a Zone promises.
const WARSAW = "Europe/Warsaw" as Zone;

test("reads Google's countdown, whatever OpenCode's capped retry said", () => {
    const said = `Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 166h40m39s.`;
    expect(namedReset(said, NOW)).toBe(at(166 * 3_600 + 40 * 60 + 39));
});

// Google's Antigravity and Gemini CLI endpoint counts down with "will reset after", which only "resets in" was read for:
// a pool hours from reopening was filed with no reset, and a throttle's seconds were never seen to be seconds.
test("reads Google's countdown written as when the quota will reset after", () => {
    expect(namedReset(`You have exhausted your capacity on this model. Your quota will reset after 3h20m35s.`, NOW)).toBe(at(3 * 3_600 + 20 * 60 + 35));
    expect(namedReset(`You have exhausted your capacity on this model. Your quota will reset after 3s.`, NOW)).toBe(at(3));
});

test("reads a countdown written in words", () => {
    expect(namedReset(`Your limit resets in 2 hours 5 minutes.`, NOW)).toBe(at(2 * 3_600 + 5 * 60));
    expect(namedReset(`Weekly limit reached · resets in 3d`, NOW)).toBe(at(3 * 86_400));
});

// A clock names a minute, its seconds dropped: this "5:46 PM" was the window's 17:46:56. Read as the minute's end, the
// first instant certain to be past the reset.
test("reads a time of day as the end of that minute, the next time the container's UTC clock shows it", () => {
    const codex = `You’ve hit your usage limit. To get more access now, send a request to your admin or try again at 5:46 PM.`;
    expect(namedReset(codex, NOW, UTC_CLOCK)).toBe(Date.UTC(2026, 9, 17, 17, 47) / 1000);
    // Long past today: tomorrow.
    expect(namedReset(`try again at 9:05 AM`, NOW, UTC_CLOCK)).toBe(Date.UTC(2026, 9, 18, 9, 6) / 1000);
    expect(namedReset(`try again at 17:46`, NOW, UTC_CLOCK)).toBe(Date.UTC(2026, 9, 17, 17, 47) / 1000);
});

// 2026-10-19: a held turn re-fired at 13:53:00 for a window reopening at 13:53:35, was refused "try again at 1:53 PM",
// and that minute, begun 35 seconds before, was read as tomorrow's: every Codex account read spent for a day.
test("a clock naming the minute under way is that minute's end, not the same time tomorrow", () => {
    const codex = `You’ve hit your usage limit. To get more access now, send a request to your admin or try again at 1:53 PM.`;
    const said = Date.parse("2026-10-19T13:53:35.875Z");
    expect(namedReset(codex, said, UTC_CLOCK)).toBe(Date.parse("2026-10-19T13:54:00Z") / 1000);
});

test("a clock that ended moments ago names a reset already past, and only a long-gone one means tomorrow", () => {
    const said = Date.parse("2026-10-19T13:53:35Z");
    // Its minute ended a few minutes ago: the reset happened, there is nothing to wait for.
    expect(namedReset(`try again at 1:50 PM`, said, UTC_CLOCK)).toBeUndefined();
    expect(namedReset(`try again at 1:49 PM`, said, UTC_CLOCK)).toBeUndefined();
    // Past by more than a loop's retries and a clock's drift: the same time on the next calendar day.
    expect(namedReset(`try again at 1:40 PM`, said, UTC_CLOCK)).toBe(Date.parse("2026-10-20T13:41:00Z") / 1000);
    // Just after midnight, a minute just before it is yesterday's, not tonight's.
    expect(namedReset(`try again at 11:59 PM`, Date.parse("2026-10-20T00:00:30Z"), UTC_CLOCK)).toBeUndefined();
});

// Codex prints in its own process's zone, which is this one's: a container started with TZ set reads 5:46 PM local.
test("reads a time of day on the loop's own wall clock, which is this process's unless named", () => {
    const codex = `You’ve hit your usage limit. To get more access now, send a request to your admin or try again at 5:46 PM.`;
    // 13:11 UTC is 15:11 in Warsaw (CEST, two hours ahead): 5:46 PM there is 15:46 UTC, a minute that ends at 15:47.
    expect(namedReset(codex, NOW, WARSAW)).toBe(Date.UTC(2026, 9, 17, 15, 47) / 1000);
    expect(namedReset(codex, NOW)).toBe(namedReset(codex, NOW, localZone()));
});

// 2026-10-15: Codex's wording for a reset on another day was read by nothing, so a team credit back at 00:54 stood a week.
test("reads a dated wall clock, Codex's wording for a reset on another day", () => {
    const said = Date.parse("2026-10-15T21:29:39.582Z");
    const codex = `You’ve hit your usage limit. To get more access now, send a request to your admin or try again at Oct 16th, 2026 12:54 AM.`;
    // The window behind this one reopened at 00:54:50: the minute's end is the first instant certain to be past it.
    expect(namedReset(codex, said, UTC_CLOCK)).toBe(Date.parse("2026-10-16T00:55:00Z") / 1000);
    expect(namedReset(codex, said, WARSAW)).toBe(Date.parse("2026-10-15T22:55:00Z") / 1000);
    expect(namedReset(`try again at Oct 10th, 2026 2:28 AM.`, Date.parse("2026-10-09T23:26:31Z"), UTC_CLOCK)).toBe(Date.parse("2026-10-10T02:29:00Z") / 1000);
    // No year: this one's.
    expect(namedReset(`try again at Oct 18 9:00 AM`, NOW, UTC_CLOCK)).toBe(Date.parse("2026-10-18T09:01:00Z") / 1000);
    // No year, and its minute ended moments ago: that reset has happened, not next year's.
    expect(namedReset(`try again at Oct 17 1:09 PM`, NOW, UTC_CLOCK)).toBeUndefined();
    // A day no calendar holds is a misread, not the 1st of November.
    expect(namedReset(`try again at Oct 32nd, 2026 9:00 AM`, NOW, UTC_CLOCK)).toBeUndefined();
});

test("reads an instant written out whole, and a body's own seconds", () => {
    expect(namedReset(`Quota resets at 2026-10-17T20:00:00Z.`, NOW)).toBe(Date.parse(`2026-10-17T20:00:00Z`) / 1000);
    // Z.ai writes China's clock and names no zone; one that names its zone is not read as that.
    expect(namedReset(`Usage limit reached for 5 hour. Your limit will reset at 2026-10-18 04:00:00`, NOW)).toBe(Date.parse(`2026-10-17T20:00:00Z`) / 1000);
    expect(namedReset(`Usage limit reached for the past 5 hours. Resets at 2026-10-18 04:00:00.`, NOW)).toBe(Date.parse(`2026-10-17T20:00:00Z`) / 1000);
    expect(namedReset(`您已达到每周/每月使用上限，您的限额将在 2026-10-18 04:00:00 重置`, NOW)).toBe(Date.parse(`2026-10-17T20:00:00Z`) / 1000);
    expect(namedReset(`Your limit will reset at 2026-10-17 20:00:00 UTC`, NOW)).toBeUndefined();
    expect(namedReset(`{"error":{"type":"model_cooldown","reset_seconds":1800}}`, NOW)).toBe(at(1_800));
});

test("names nothing where the sentence names no instant, or one that cannot be meant", () => {
    expect(namedReset(`You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.`, NOW)).toBeUndefined();
    // Kimi's parenthetical countdown is not its window's reset, which its own sentence says is the window's end: this one
    // said 52 s while the reading had the window reopening two and a half hours later (this sandbox's daemon log,
    // 2026-11-28), so the window is booked by its length and the reading, not 52 s out.
    expect(
        namedReset(
            `You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends. To continue now, purchase extra usage or upgrade your plan: https://www.kimi.com/settings/subscription?tab=quota (reset after 52s)`,
            NOW,
        ),
    ).toBeUndefined();
    expect(namedReset(`Please try again at 9.`, NOW)).toBeUndefined();
    expect(namedReset(`Resets in 900h.`, NOW)).toBeUndefined();
    expect(namedReset(`Quota resets at 2020-01-01T00:00:00Z.`, NOW)).toBeUndefined();
    // A unit is a whole word: "month" is no "m", which read it as a minute and booked a re-run sixty seconds out.
    expect(namedReset(`Your plan resets in 1 month.`, NOW)).toBeUndefined();
    expect(namedReset(`Resets in 2 mos.`, NOW)).toBeUndefined();
});

test("names the pool a sentence says ran out by its length", () => {
    expect(namedPeriod(`You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.`)).toBe(5 * 3_600);
    expect(namedPeriod(`You have hit your weekly limit.`)).toBe(7 * 86_400);
    expect(namedPeriod(`You're out of usage.`)).toBeUndefined();
});

test("the latest instant wins, and nothing named is nothing", () => {
    expect(latestOf(5, undefined, 9, 7)).toBe(9);
    expect(latestOf(undefined, undefined)).toBeUndefined();
});
