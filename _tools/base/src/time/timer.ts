// What to hand setTimeout to be woken at the instant `at`. A delay past the timer's 32 bits (24.8 days) would fire at once
// instead, so one further out is cut to the longest a timer takes: whoever is woken looks at the clock and arms the rest.
const LONGEST_TIMER_MS = 2 ** 31 - 1;
export const timerDelay = (at: number, now = Date.now()): number => Math.min(LONGEST_TIMER_MS, Math.max(0, at - now));
