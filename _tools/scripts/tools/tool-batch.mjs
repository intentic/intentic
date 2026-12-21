// When the tool bump's ready pins are worth a pull request: the scheduled bump holds them until the pin behind longest
// has been behind upstream for DEFAULT_BATCH_DAYS, then moves them all together. Before 2026-12-21 it proposed whatever
// had soaked, which came to a pull request every two to four days, each a full CI run.
// Nothing is stored: the rule reads what upstream publishes and what the checkout pins. A batch leaves every moved pin on
// a release older than its soak, so what is still ahead of those is younger than that and their next batch is 11 days
// away or more. A pin that could not move with the batch (unreachable, not installable yet, held) can bring one sooner.

export const DEFAULT_BATCH_DAYS = 14;

const DAY_MS = 24 * 60 * 60_000;

// When a pin fell behind (ms): the publish time of the earliest of the releases its move passes or takes. By time and
// not by version, because a backport (29.1.5 after 29.2.0) is the lower version and the later release.
export const behindSinceOf = (releases) => Math.min(...releases.map((release) => release.at));

// `ready` is the bumper's ready verdicts, each carrying that `behindSince`. Answers whether the batch goes now, the
// verdict behind longest, and when it is due (ms). Nothing ready is never due.
export const batchOf = (ready, now, batchDays = DEFAULT_BATCH_DAYS) => {
    if (ready.length === 0) {
        return { due: false, oldest: undefined, dueAt: undefined };
    }
    const oldest = ready.reduce((longest, verdict) => (verdict.behindSince < longest.behindSince ? verdict : longest));
    const dueAt = oldest.behindSince + batchDays * DAY_MS;
    return { due: now >= dueAt, oldest, dueAt };
};

// The one sentence a run that holds its batch says, in the log and the job summary. The date is the UTC day the pin
// behind longest reaches the batch's age; the first scheduled run after that moment is the one that moves the batch.
export const waitingSentence = (count, { oldest, dueAt }, now, batchDays = DEFAULT_BATCH_DAYS) => {
    const behind = Math.floor((now - oldest.behindSince) / DAY_MS);
    const waited = `${behind} day${behind === 1 ? "" : "s"}`;
    const due = `once that is ${batchDays} days, on ${new Date(dueAt).toISOString().slice(0, 10)} (UTC)`;
    return count === 1
        ? `1 bump waits for the batch: ${oldest.id} has been behind upstream ${waited} and goes ${due}.`
        : `${count} bumps wait for the batch: ${oldest.id} has been behind upstream longest, ${waited}, and they all go ${due}.`;
};
