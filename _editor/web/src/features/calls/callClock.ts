import { formatDuration } from "@intentic/ui/format";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import type { CurrentCall } from "../../models/calls/useCalls";
import { callStanding, namesOf, seatName } from "./callPeople";

export interface CallHead {
    /** Who is in it, in a line. */
    readonly names: ComputedRef<string>;
    /** How long it has gone on, once somebody could be heard. */
    readonly clock: ComputedRef<string | undefined>;
    /** The same, or what it still waits for. */
    readonly line: ComputedRef<string>;
}

/** What a call says of itself wherever it is drawn: who is in it, and how long it has gone on or what it still waits for. */
export const useCallHead = (call: () => CurrentCall): CallHead => {
    const t = useT();
    const since = computed(() => call().session.connectedAt.value);
    const now = useNow(computed(() => since.value !== undefined));
    const clock = computed(() => (since.value === undefined ? undefined : formatDuration((now.value - since.value) / 1_000)));
    return {
        clock,
        names: computed(() => namesOf(call().session.people.value.map((person) => seatName(person.seat)), t)),
        line: computed(() => {
            const standing = callStanding(call().session.people.value);
            return standing !== undefined ? t(standing) : (clock.value ?? t(`calls.connecting`));
        }),
    };
};
