import { useNow } from "@intentic/ui/async";
import { computed, type ComputedRef, shallowRef, watch } from "vue";
import type { SandboxSummary } from "@intentic/api-contract";
import { bootSteps, daemonReady, stuckBoot } from "../../../../client/sandbox/useDaemonBoot";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { sandboxWaking } from "../../../../client/sandbox/wake/sandboxWaking";
import { WAKE_FAST_RETRY_MS } from "../../../../client/sandbox/wake/wakeWindow";
import { onScreen } from "../../../../workbench/window/onScreen";
import { learnWake, type WakeLane, wakePace } from "./wakePace";
import { stuckLine } from "./stuckWords";
import { type WaitReading, waitReading, type WaitWords } from "./waitReading";

// THE WAIT UNDER WAY, held for the window: which sandbox the reader waits for, since when, and whether it is a wake. It
// begins the moment the open sandbox stops being usable (a switch to one asleep, a stream lost) and ends when it is
// usable again, so the gate's scene and the lane's card read one clock whichever of them is up, and a wake that ends
// well teaches the next one its length (wakePace.ts).

export interface SandboxWait {
    readonly sandboxId: string;
    readonly startedAt: number;
    /** Known to have been asleep at any point of it: once a wake, a wake until it ends. */
    readonly wake: boolean;
    /** The window was watched throughout; a wake slept through teaches nothing about how long one takes. */
    readonly watched: boolean;
}

// one wait for the one open sandbox of this window, dropped by the switch that ends it
const current = shallowRef<SandboxWait>();
export const sandboxWait = computed(() => current.value);

/** The open sandbox as the wait reads it: the window's own, or a suite's. */
export type OpenSandbox = Pick<ReturnType<typeof useSandbox>, `active` | `activeSandboxId` | `reachable` | `connection` | `activeWakeRefused`>;

/** Follows the open sandbox from unusable to usable, for as long as the session lasts (shell/editorRunners.ts). */
export const startSandboxWaits = ({ active, activeSandboxId, reachable, connection, activeWakeRefused }: OpenSandbox = useSandbox()): void => {
    // Sync, so the page that a switch draws already finds its wait begun.
    watch(
        [activeSandboxId, reachable] as const,
        ([id, usable]) => {
            const ended = current.value;
            if (id === undefined || usable) {
                if (ended !== undefined && ended.sandboxId === id && ended.wake && ended.watched) {
                    learnWake(ended.sandboxId, Date.now() - ended.startedAt);
                }
                current.value = undefined;
            } else if (ended?.sandboxId !== id) {
                current.value = { sandboxId: id, startedAt: Date.now(), wake: false, watched: onScreen.value };
            }
        },
        { immediate: true, flush: `sync` },
    );
    watch(
        () => current.value !== undefined && !current.value.wake && sandboxWaking(active.value, connection.value, Date.now(), activeWakeRefused.value !== undefined),
        (waking) => {
            if (waking && current.value !== undefined) {
                current.value = { ...current.value, wake: true };
            }
        },
        { immediate: true, flush: `sync` },
    );
    watch(
        onScreen,
        (watched) => {
            if (!watched && current.value !== undefined) {
                current.value = { ...current.value, watched: false };
            }
        },
        { flush: `sync` },
    );
};

const laneOf = (box: SandboxSummary | undefined): WakeLane => {
    const hosted = box?.hosted ?? null;
    return hosted === null ? `own` : hosted.warm === false ? `built` : `hosted`;
};

// The ring moves on this beat, between two of which it glides (SandboxWait.vue).
const TICK_MS = 500;

/**
 * The wait as the reader sees it, given what the surface asking would otherwise say of it. Undefined while the sandbox
 * is usable, and once the wait has become something to act on.
 */
export const useSandboxWait = (
    words: () => WaitWords | undefined,
    { active, connection, reachable, activeWakeRefused }: OpenSandbox = useSandbox(),
): ComputedRef<WaitReading | undefined> => {
    const now = useNow(() => !reachable.value, TICK_MS);
    const mountedAt = Date.now();
    const pace = computed(() => wakePace(active.value?.id ?? ``, laneOf(active.value)));
    const read = computed((): WaitReading | undefined => {
        if (reachable.value) {
            return undefined;
        }
        const box = active.value;
        const wait = current.value;
        const elapsedMs = Math.max(0, now.value - (wait?.startedAt ?? mountedAt));
        return waitReading({
            words: words(),
            name: box?.name ?? ``,
            wake: wait?.wake === true,
            expected: elapsedMs < WAKE_FAST_RETRY_MS && activeWakeRefused.value === undefined,
            booting: connection.value.phase === `online` && !daemonReady.value,
            steps: bootSteps.value,
            stuck: stuckBoot.value === undefined ? undefined : stuckLine(stuckBoot.value),
            elapsedMs,
            pace: pace.value,
        });
    });
    // THE RING NEVER TURNS BACK: a stream that drops halfway through a boot, or a cause found on the way, may read lower
    // than what was already drawn, and a ring running backwards says the wait began again. Held for one wait.
    const furthest = computed((before?: { readonly of: number | undefined; readonly share: number }) => {
        const share = read.value?.share ?? 0;
        const of = current.value?.startedAt;
        return { of, share: before !== undefined && before.of === of ? Math.max(before.share, share) : share };
    });
    return computed(() => {
        const reading = read.value;
        return reading?.share === undefined ? reading : { ...reading, share: furthest.value.share };
    });
};
