import { type DevRebuildRun, idleRun } from "./devRebuildRun";

// HOW LONG AN ENDING THAT ASKS NOTHING OF THE READER STAYS ON THE CARD. A rebuild that worked, or one the reader stopped
// themselves, is news for the minutes after it lands and noise an hour later: the owner came back to the settings long
// after a rebuild and still had a "Dismiss" to press before the card stopped drawing a finished run. Ten minutes covers
// the reader who watched it finish and the one who comes back once the swap has reconnected them; past it the group's
// badge ("up to date") carries the outcome. A failure or a lost build is not on this clock: it has something to act on
// (the log, a fix, the way back to an earlier image), so it stays until dismissed or replaced by the next rebuild.
export const SETTLED_FRESH_MS = 10 * 60_000;

// Kept per slug beside the run, outside the follow's own timers: `stop` ends the polls at the very moment this clock
// starts, so the two cannot share a map.
const retirements = new Map<string, ReturnType<typeof setTimeout>>();

export const forgetRetirement = (slug: string): void => {
    const timer = retirements.get(slug);
    if (timer !== undefined) {
        clearTimeout(timer);
        retirements.delete(slug);
    }
};

// Clears the card once a quiet ending has had its minutes, unless a newer run has taken the card since: a rebuild
// started inside the window replaces this one, and its own ending gets a clock of its own.
export const retireLater = (run: DevRebuildRun, slug: string): void => {
    forgetRetirement(slug);
    const endedAt = run.endedAt;
    retirements.set(
        slug,
        setTimeout(() => {
            retirements.delete(slug);
            if ((run.phase === `done` || run.phase === `cancelled`) && run.endedAt === endedAt) {
                Object.assign(run, idleRun());
            }
        }, SETTLED_FRESH_MS),
    );
};
