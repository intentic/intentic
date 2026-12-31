import { sandboxRef } from "@intentic/extension-api";
import type { BootProgress } from "@intentic/sandbox-contract/events/system-events";
import { BOOT_AREAS, type BootArea, bootAreaOpen } from "@intentic/sandbox-contract/protocol/boot-areas";
import { computed } from "vue";

// Where the active daemon is in its own boot (from the /events hello + boot frames). It answers /health and
// /events before data routes are ready, so a restart doesn't read as an outage; `reachable` (useSandbox) gates on
// this. Fed only by useSandboxLiveness; undefined means assume ready. Sandbox-scoped, not dropped with a connection,
// so one sandbox's boot isn't attributed to another.
//
// A daemon may open in areas (sandbox-contract boot-areas.ts): files answer while its conversations are still being read.
// What asks for one area waits for that one (`areaReady`); everything else waits for the whole boot (`daemonReady`), as
// it does with a daemon that opens all at once.

const progress = sandboxRef<BootProgress | undefined>(() => undefined);

// Called on every hello and boot frame; a daemon that says nothing leaves the state at assume-ready.
export const setDaemonBoot = (reported: BootProgress | undefined): void => {
    progress.value = reported;
};

// Can the active daemon serve every data route yet; an unknown daemon answers true.
export const daemonReady = computed(() => progress.value?.ready !== false);

/** Can the active daemon serve what waits for `area` yet; no area is the whole boot. */
export const areaReady = (area: BootArea | undefined): boolean => (area === undefined ? daemonReady.value : bootAreaOpen(progress.value, area));

// Steps for the warm-up gate to render; empty when there's nothing to show.
export const bootSteps = computed(() => progress.value?.steps ?? []);

/** A boot stuck on a step that ran out of its time: the step, and which areas it keeps from the reader and which it does not. */
export interface StuckBoot {
    /** The step's key: what a card about it is put away for. */
    readonly step: string;
    readonly label: string;
    readonly closed: readonly BootArea[];
    readonly open: readonly BootArea[];
}

export const stuckBoot = computed((): StuckBoot | undefined => {
    const step = daemonReady.value ? undefined : bootSteps.value.find(({ overdue }) => overdue === true);
    if (step === undefined) {
        return undefined;
    }
    return {
        step: step.key,
        label: step.label,
        closed: BOOT_AREAS.filter((area) => !areaReady(area)),
        open: BOOT_AREAS.filter((area) => areaReady(area)),
    };
});
