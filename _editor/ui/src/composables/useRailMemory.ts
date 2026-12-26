import { computed, getCurrentScope, onScopeDispose, type Ref, watch, type WritableComputedRef } from "vue";
import { type Keep, memoryScope, recall, remember } from "./remembered.js";

// Remembers a narrowing rail's last choice (remembered.ts: a place, kept per sandbox) and puts it back whenever the view
// stands on its bare address: a link to the view and the second press on its rail tile both land there, so without this
// they would land on "all". The choice still lives in the URL; this only fills the URL when it names nothing.
//
// Bind the picker to the RETURNED ref, not to `choice`: a pick made through it is the only thing that may remember
// "all", which is how a deliberately widened scope stays wide instead of the tile pulling last week's repo back.
// A URL that names a choice (a pick, a shared link, Back) is remembered too; the URL going bare by itself is not.
//
// `options` must not list the unnarrowed choice itself: an empty string is a workspace-root repository's name, so one offered
// is read as a pick, and the bare address would overwrite what was kept.

const isUnnarrowed = (value: string | undefined, values: readonly string[]): boolean =>
    value === undefined || (value === `` && !values.includes(``));

/**
 * Remember a narrowing rail's choice and restore it whenever its view stands without one.
 * `options` arrives reactively after mount; a restore waits for it, and never selects a value it does not offer.
 * `keep` is `look` for a choice that narrows nothing (a layout), kept for good.
 * Returns the ref the rail's controls should write through.
 */
export function useRailMemory<T extends string | undefined>(
    id: string,
    choice: Ref<T>,
    options: () => readonly string[],
    keep: Keep = `place`,
): WritableComputedRef<T> {
    const held = `rail.${id}`;
    // The sandbox the choice on screen was made in: by the time the view is torn down the open one may be another.
    let scope = memoryScope();
    const keepNarrowed = (): void => {
        if (!isUnnarrowed(choice.value, options())) {
            remember(held, keep, choice.value, scope);
        }
    };
    watch(
        choice,
        () => {
            scope = memoryScope();
            keepNarrowed();
        },
        { immediate: true },
    );

    watch(
        [choice, options],
        ([current, values]) => {
            if (!isUnnarrowed(current, values)) {
                return;
            }
            const kept = recall(held, keep);
            if (typeof kept === `string` && values.includes(kept)) {
                // SAFETY: one of the values the rail offers, which is what its choice ranges over.
                choice.value = kept as T;
            }
        },
        { immediate: true },
    );
    if (getCurrentScope() !== undefined) {
        onScopeDispose(keepNarrowed);
    }

    return computed<T>({
        get: () => choice.value,
        set: (value) => {
            scope = memoryScope();
            remember(held, keep, isUnnarrowed(value, options()) ? undefined : value, scope);
            choice.value = value;
        },
    });
}
