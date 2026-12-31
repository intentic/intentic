import type { BootArea } from "@intentic/sandbox-contract/protocol/boot-areas";
import { computed, effectScope, ref, watch } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { type ConnectionState, initialConnection } from "../connection";
import { areaReady, daemonReady } from "../useDaemonBoot";

// Whether the sandbox this browser points at answers. The connection's own state lives here, moved only by
// `signalConnection` (useSandbox.ts), so a press can ask it without the sandbox list and the wake that module brings.

/** The active sandbox's connection; starts idle, so a sandbox not dialled yet never renders as live. */
export const connection = ref<ConnectionState>(initialConnection);

/** True only once the stream is live and the daemon reports ready; liveness alone precedes convergence. */
export const reachable = computed(() => connection.value.phase === `online` && daemonReady.value);

/**
 * `reachable` for what needs one area of the sandbox only: true as well while the rest of it is still starting. No area is
 * the whole of it.
 */
export const areaReachable = (area: BootArea | undefined): boolean => connection.value.phase === `online` && areaReady(area);

// Dialled and not answering what a conversation asks: busy, restarting, asleep, gone from the network, or still opening its
// conversations. Not simply the opposite of `reachable`: before the first dial nothing is known, and a press then asks the
// sandbox as it always did.
const away = computed(() => connection.value.phase !== `idle` && !areaReachable(`agents`));

/**
 * Whether the sandbox a conversation lives in is known not to answer. Only the active one (`box` undefined) is watched, so
 * another box's is never said to be away: a press there asks it and hears for itself.
 */
export const awayAt = (box: string | undefined): boolean => box === undefined && away.value;

/**
 * Where a call made later still goes to the sandbox it was pressed on: `box` where one is named, else the active one, named
 * from the moment the browser points somewhere else.
 */
export const aimedFromHere = (box: string | undefined): (() => string | undefined) => {
    const pressedIn = activeSandboxId.value;
    return () => box ?? (activeSandboxId.value === pressedIn ? undefined : pressedIn);
};

/**
 * Resolves once the sandbox at `box` answers, at once where it does already. `box` is read as it changes: a switch to
 * another sandbox makes this conversation's one no longer the one watched, and what waited asks it directly. So does it once
 * `isOver`, for a wait that something else may end.
 */
export const whenAnswering = (box: () => string | undefined, isOver: () => boolean = () => false): Promise<void> => {
    const waits = (): boolean => awayAt(box()) && !isOver();
    if (!waits()) {
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        // Detached: what waits outlives the component whose press started it.
        const scope = effectScope(true);
        scope.run(() => {
            watch(
                waits,
                (stillWaits) => {
                    if (!stillWaits) {
                        scope.stop();
                        resolve();
                    }
                },
                { flush: `sync` },
            );
        });
    });
};
