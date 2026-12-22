import { sandboxRef } from "@intentic/extension-api";
import { computed, type ComputedRef, watch } from "vue";
import { sameScope, workspaceView, type ViewScope } from "../../../app/workspaceScope";
import type { LandingAgent } from "../../../models/changes/landing";

// A CHIP PRESSED WHILE ITS WORK IS STILL LANDING (2026-12-22). A session's chip is on screen from the moment its land
// starts, but its files are only listed once the land has ended and the review has read the tree again, so the chip used
// to be a picture of a chip until then. The press is taken now and held: the chip is lit, which stages its files, as soon
// as they are all listed. A chip that already has files while more of its session's work lands waits the same way, since
// lighting it mid-land would stage the part that was there and leave the rest behind.
//
// One at a time, as one chip is lit at a time, and whatever is lit meanwhile stays lit: Commit goes on recording that
// chip until this one takes over. Kept at module scope, as the lit chip's ask is (commit/commitMessage.ts), so a trip to
// another view does not lose it: a panel opened again lights the chip if its files came in meanwhile. A reload does.

interface ScheduledChip {
    readonly origin: string;
    /** The copy it was pressed in, the only one it stages in. */
    readonly view: ViewScope;
}
const standing = sandboxRef<ScheduledChip | undefined>(() => undefined);

/** The session whose chip is scheduled in the copy on screen. */
export const scheduledChip = computed(() =>
    standing.value !== undefined && sameScope(standing.value.view, workspaceView.value) ? standing.value.origin : undefined,
);

/**
 * Whose landing work a Commit pressed now would take: the chip waiting for it, or in a `clean` tree the only session on its
 * way in, which needs no choosing.
 */
export const landingPick = (arriving: readonly LandingAgent[], clean: boolean): string | undefined =>
    scheduledChip.value ?? (clean && arriving.length === 1 ? arriving[0]?.id : undefined);

interface ScheduleFacts {
    readonly origin: string | undefined;
    /** Its land is under way, or ended and not yet read back: the review is not read while any land is going. */
    readonly landing: boolean;
    /** The review lists files of its. */
    readonly listed: boolean;
    /** The review has an answer that can say its files are not there: none yet, or a failed read, says nothing. */
    readonly answered: boolean;
    /**
     * Something runs that a staging would be turned away by, or would pull the lit chip out from under: another chip's
     * commit clears the box and the naming ask as it ends, which this chip would have set by then.
     */
    readonly busy: boolean;
}

/** What a scheduled chip does now: `drop` when its land ended and brought nothing; undefined when none is scheduled. */
const scheduleStep = ({ origin, landing, listed, answered, busy }: ScheduleFacts): "wait" | "light" | "drop" | undefined => {
    if (origin === undefined) {
        return undefined;
    }
    if (landing || !answered) {
        return `wait`;
    }
    if (!listed) {
        return `drop`;
    }
    return busy ? `wait` : `light`;
};

export interface ScheduleInputs {
    /** Sessions whose work is on its way in (useChanges `arriving`). */
    readonly arriving: () => readonly LandingAgent[];
    /** Sessions with files listed. */
    readonly listed: () => readonly { readonly id: string }[];
    readonly lit: () => string | undefined;
    readonly answered: () => boolean;
    readonly busy: () => boolean;
    /** The reader let go of a scheduled chip, by pressing it again or choosing another. */
    readonly released: (origin: string) => void;
    /** Lights a chip that is not lit, or clears the one that is. */
    readonly toggle: (origin: string) => void;
}

export interface ChipSchedule {
    /** Whether more of this session's work is on its way in: its chip spins. */
    readonly lands: (origin: string) => boolean;
    /** Those on their way in with nothing listed yet, which get a chip of their own (ArrivingChip.vue). */
    readonly incoming: ComputedRef<readonly LandingAgent[]>;
    /** Whether a press on this chip now is held rather than acted on. */
    readonly holds: (origin: string) => boolean;
    /** A press on a chip: schedules it, takes that back, or lights or clears it at once. */
    readonly press: (origin: string) => void;
    /** Schedules a chip still landing; one already scheduled stays so. */
    readonly hold: (origin: string) => void;
}

export const useScheduledChip = (inputs: ScheduleInputs): ChipSchedule => {
    const lands = (origin: string): boolean => inputs.arriving().some((agent) => agent.id === origin);
    const incoming = computed(() => inputs.arriving().filter((agent) => !inputs.listed().some((entry) => entry.id === agent.id)));
    const holds = (origin: string): boolean => scheduledChip.value === origin || (lands(origin) && inputs.lit() !== origin);
    const step = computed(() => {
        const origin = scheduledChip.value;
        return scheduleStep({
            origin,
            landing: origin !== undefined && lands(origin),
            listed: inputs.listed().some((entry) => entry.id === origin),
            answered: inputs.answered(),
            busy: inputs.busy(),
        });
    });
    watch(
        step,
        (now) => {
            const origin = scheduledChip.value;
            if (origin === undefined || (now !== `light` && now !== `drop`)) {
                return;
            }
            standing.value = undefined;
            if (now === `light` && inputs.lit() !== origin) {
                inputs.toggle(origin);
            }
        },
        { immediate: true },
    );
    const schedule = (origin: string | undefined): void => {
        const before = scheduledChip.value;
        standing.value = origin === undefined ? undefined : { origin, view: workspaceView.value };
        if (before !== undefined && before !== origin) {
            inputs.released(before);
        }
    };
    const press = (origin: string): void => {
        if (holds(origin)) {
            schedule(scheduledChip.value === origin ? undefined : origin);
            return;
        }
        // Lighting another chip is the newer choice; clearing the lit one leaves what comes next standing.
        if (inputs.lit() !== origin) {
            schedule(undefined);
        }
        inputs.toggle(origin);
    };
    const hold = (origin: string): void => {
        if (scheduledChip.value !== origin) {
            press(origin);
        }
    };
    return { lands, incoming, holds, press, hold };
};
