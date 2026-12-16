import { sandboxValue } from "@intentic/extension-api";
import type { Ref } from "vue";

// When an import's card takes itself away. Retiring the card IS restarting the upload queue, which aborts whatever is
// in flight, so the countdown belongs to the queue and nothing else times it. The card's body used to arm it from its
// own watchers, where nothing knew that the next drop had begun: a drop made within those few seconds was aborted by
// the previous drop's countdown, and its card wiped with it. Here there is one countdown, started once a queue has
// settled, and bound to that queue's session: the restart that any next drop begins with (and a dismiss, and a sandbox
// switch, both restarts too) ends the session and the countdown with it.

// A clean finish goes quickly, one that queued an install stays long enough to say so, a "nothing to upload" notice
// sits in between.
const RETIRE_MS = 3000;
const RETIRE_INSTALL_MS = 6000;
const RETIRE_NOTICE_MS = 4000;

/** The queue's card state a settled import's retirement is decided from, as the card reads it. */
export interface SettledImport {
    readonly fileCount: Readonly<Ref<number>>;
    readonly failedCount: Readonly<Ref<number>>;
    readonly unreadableCount: Readonly<Ref<number>>;
    readonly skippedNotice: Readonly<Ref<number | undefined>>;
    readonly startError: Readonly<Ref<string | undefined>>;
    readonly installError: Readonly<Ref<string | undefined>>;
    readonly installQueued: Readonly<Ref<readonly string[]>>;
}

/** How long a settled card stays, or undefined for one that stays until dismissed, so what went wrong can be read. */
const retirementDelay = (settled: SettledImport): number | undefined => {
    if (settled.startError.value !== undefined || settled.installError.value !== undefined) {
        return undefined;
    }
    // The notice is on the card only while no file was counted in; behind a drop that did send files it is not shown,
    // and that drop's own outcome decides.
    if (settled.fileCount.value === 0 && settled.skippedNotice.value !== undefined) {
        return RETIRE_NOTICE_MS;
    }
    if (settled.failedCount.value + settled.unreadableCount.value > 0) {
        return undefined;
    }
    return settled.installQueued.value.length > 0 ? RETIRE_INSTALL_MS : RETIRE_MS;
};

// The one countdown. Scoped to the sandbox as well, so none outlives a switch even if its session were never aborted.
const countdown = sandboxValue<ReturnType<typeof setTimeout> | undefined>(
    () => undefined,
    (timer) => clearTimeout(timer),
);

/**
 * Starts the card's countdown for the queue session `signal` belongs to, once that session has settled (its install
 * included, so a clean finish never vanishes before saying what it kicked off). `retire` runs when it ends, unless the
 * session is aborted first, which clears it.
 */
export const retireWhenSettled = (signal: AbortSignal, retire: () => void, settled: SettledImport): void => {
    // A session restarted while it settled has no card left, and any countdown running now is the next session's.
    if (signal.aborted) {
        return;
    }
    clearTimeout(countdown.value);
    countdown.value = undefined;
    const delay = retirementDelay(settled);
    if (delay === undefined) {
        return;
    }
    const timer = setTimeout(retire, delay);
    countdown.value = timer;
    signal.addEventListener(`abort`, () => clearTimeout(timer), { once: true });
};
