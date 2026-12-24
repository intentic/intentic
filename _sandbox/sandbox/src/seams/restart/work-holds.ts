// WORK HELD IN FLIGHT (2026-11-26), counted by the one answer to "is the sandbox busy" (bootstrap/working-now.ts) beside
// turns, lands and workflows, so the machine stays awake and an update or a restart waits while an extension's probe run
// or deploy, or an app's install (native-apps/debian/jobs.ts), is under way, as for an agent's turn. An extension's
// (`api.work.hold(label)`) lives exactly as long as the request that made it stays open (own-doors.ts, POST
// /extension/work/hold): the extension letting go, its backend host dying, or its process exiting all close the
// connection, which releases the hold, so there is no lease to renew and nothing a dead backend can leave behind. A
// daemon restart ends every hold with the connections, and the runtime holds again on the new daemon while its holder
// still wants it.
// (2026-12-23) Work an extension promised for a moment (`api.work.at`) comes through the same door naming that moment, and
// is no work in flight until then: it is one of the sandbox's promised wakes (bootstrap/promised-wakes.ts), which a sandbox
// may sleep ahead of and is started again for.

export interface WorkHold {
    // Whose work it is: an extension, as publisher.name, or the part of the sandbox at work, as a person knows it.
    readonly holder: string;
    readonly label: string;
    readonly since: number;
    // When it is due (ms); absent for work in flight now.
    readonly at?: number | undefined;
}

// allow(module-state): the holds of this daemon's own work and open connections, which end with the process
const holds = new Map<symbol, WorkHold>();
// allow(module-state): who hears a hold taken or let go (the work signal's count), so nobody reads the holds on a timer
const changeListeners = new Set<() => void>();

const changed = (): void => {
    for (const listener of changeListeners) {
        try {
            listener();
        } catch {
            // allow(silent-catch): a listener's own throw is its problem; the hold or release it heard stands.
        }
    }
};

/** Holds work for `holder`, in flight now or promised for `at`; answers the release, which is safe to call twice. */
export const holdWork = (holder: string, label: string, at?: number): (() => void) => {
    const key = Symbol(label);
    holds.set(key, { holder, label, since: Date.now(), at });
    changed();
    return () => {
        if (holds.delete(key)) {
            changed();
        }
    };
};

/** Calls `listener` after every hold taken and every hold let go; answers the unsubscribe. */
export const onWorkHoldsChange = (listener: () => void): (() => void) => {
    changeListeners.add(listener);
    return () => void changeListeners.delete(listener);
};

/** Every hold on work in flight now, oldest first. */
export const workHolds = (): readonly WorkHold[] => [...holds.values()].filter(({ at }) => at === undefined);

/** The soonest moment work was promised for (ms), or undefined for none. */
export const nextPromisedWorkAt = (): number | undefined => {
    const moments = [...holds.values()].flatMap(({ at }) => (at === undefined ? [] : [at]));
    return moments.length === 0 ? undefined : Math.min(...moments);
};

/** How a hold is named to whoever waits on it: the card asking to restart, the update's countdown. */
export const holdName = (hold: Pick<WorkHold, "holder" | "label">): string => `${hold.holder}: ${hold.label}`;
