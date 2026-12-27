/**
 * How long after an allowance's reset a send booked for it goes. A reset is the provider's own clock, and a request sent
 * the instant it names can land before the provider has turned the window over: at 2026-10-26 00:00:00 two Codex turns
 * booked for that reset were refused within three seconds ("try again at 11:59 PM"), and one lost its summary hand-off on
 * that refusal; the same allowance served both a minute or two later. The daemon waits it out before every send of its
 * own, and the editor's Send later names the minute after it. A person's own press still goes the moment they press it.
 */
export const RESET_GRACE_MS = 60_000;

/** The instant (ms) a booked send may go into an allowance that reopens at `reopensAt` (epoch seconds). */
export const sendableAt = (reopensAt: number): number => reopensAt * 1000 + RESET_GRACE_MS;
