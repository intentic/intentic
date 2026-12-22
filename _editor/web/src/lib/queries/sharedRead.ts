import { effectScope, type EffectScope, getCurrentScope, onScopeDispose } from "vue";

// ONE LIVE READ FOR EVERY COMPONENT DRAWING IT, instead of one per row. A subscription to a query costs a tenth of a
// millisecond to make, and again each time the query answers: small in a panel, and the largest thing a long chat's
// opening did when every message held two (2026-12-22, 270 subscriptions to two answers).
//
// For what a component READS. Not for a read that hands out a mutation, whose pending and failed belong to the one row
// that pressed, nor for one that takes arguments.

/** The composable `read`, made by the first component to ask, handed to the rest, and stopped once the last has gone. */
export const sharedRead = <T>(read: () => T): (() => T) => {
    let live: { readonly scope: EffectScope; readonly value: T } | undefined;
    let readers = 0;
    return () => {
        // Nobody to say when it is done with: its own, as if this were not here.
        if (getCurrentScope() === undefined) {
            return read();
        }
        if (live === undefined) {
            const scope = effectScope(true);
            // SAFETY: a scope made on this line is active, and `run` answers undefined only for a stopped one.
            live = { scope, value: scope.run(read) as T };
        }
        readers += 1;
        const { scope, value } = live;
        onScopeDispose(() => {
            readers -= 1;
            if (readers === 0) {
                live = undefined;
                scope.stop();
            }
        });
        return value;
    };
};
