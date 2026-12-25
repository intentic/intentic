import { computed, type Ref, watch, type WritableComputedRef } from "vue";
import { settingKeys, storedValue, storeValue } from "../lib/browserStorage";

// Remembers a narrowing rail's last choice in localStorage and puts it back whenever the view stands on its bare
// address: a rail tile always links there, so without this every return (and every click on the tile of the view
// already open) lands on "all". The choice still lives in the URL; this only fills the URL when it names nothing.
//
// Bind the picker to the RETURNED ref, not to `choice`: a pick made through it is the only thing that may remember
// "all", which is how a deliberately widened scope stays wide instead of the tile pulling last week's repo back.
// A URL that names a choice (a pick, a shared link, Back) is remembered too; the URL going bare by itself is not.

// The account's setting (browserStorage.ts), like every layout choice: signing out keeps it for the account.
const railKey = settingKeys(`intentic.rail.`);
const keyOf = (id: string): string => railKey(id);

// Stored marker when an empty string is a real offered option (a workspace-root repository) rather than "no filter".
const EMPTY_OPTION = `\u0000empty`;

const isUnnarrowed = (value: string | undefined, values: readonly string[]): boolean =>
    value === undefined || (value === `` && !values.includes(``));

// Storage may be unavailable (private mode): the rail opens on its default, and a choice still holds for this visit.
const read = (id: string): string | undefined => storedValue(keyOf(id));

const write = (id: string, value: string): void => {
    storeValue(keyOf(id), value);
};

/**
 * Remember a narrowing rail's choice and restore it whenever its view stands without one.
 * `options` arrives reactively after mount; a restore waits for it, and never selects a value it does not offer.
 * Returns the ref the rail's controls should write through.
 */
export function useRailMemory<T extends string | undefined>(id: string, choice: Ref<T>, options: () => readonly string[]): WritableComputedRef<T> {
    watch(
        choice,
        (value) => {
            const values = options();
            if (!isUnnarrowed(value, values)) {
                write(id, value === `` ? EMPTY_OPTION : (value as string));
            }
        },
        { immediate: true },
    );

    watch(
        [choice, options],
        ([current, values]) => {
            const held = read(id);
            if (held === undefined || held === `` || !isUnnarrowed(current, values)) {
                return;
            }
            const decoded = held === EMPTY_OPTION ? `` : held;
            if (values.includes(decoded)) {
                choice.value = decoded as T;
            }
        },
        { immediate: true },
    );

    return computed<T>({
        get: () => choice.value,
        set: (value) => {
            const values = options();
            write(id, isUnnarrowed(value, values) ? `` : value === `` ? EMPTY_OPTION : (value as string));
            choice.value = value;
        },
    });
}
