import { t } from "@intentic/ui/i18n";
import { computed, getCurrentScope, shallowReactive, watch } from "vue";
import { nativePushDriver } from "./nativePush";
import { webPushDriver } from "./webPush";
import { inNativeShell } from "../window/capacitor";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { storedValue, storeValue } from "../../app/storage/browserStorage";
import { operationAt, operationKey, operationsUnder, operationRunning, runOperation, useOperations } from "../operations/operations";

// Push, from the device's side: HOW it is received is the driver's business; this composable owns the enabling chain
// (transport, permission, registration, daemon-stored) and reports which link failed, since `denied` is terminal.
// Per-device and per-sandbox: enabling on a laptop says nothing about a phone.
//
// ONE ANSWER PER WINDOW (2026-12-16): the state is this module's, per sandbox, and turning push on or off (or sending
// the test) is a ledger run under `push/<sandbox>`, so Settings left mid-way and opened again finds the press still
// going, its switch held, rather than an Enable that mints a second subscription; the phone's Menu reads the same answer.

export type PushState =
    // Not confirmed by the daemon yet, with nothing confirmed on an earlier visit: claims neither on nor off.
    | "checking"
    // No push transport here (no Push API / no secure origin in a browser; a shell build without the plugin).
    | "unsupported"
    // The user blocked notifications for this app; nothing here can recover it.
    | "denied"
    // Supported and not blocked, but this device is not registered with the daemon.
    | "off"
    | "on";

// The one driver decision, made once at module load: the environment cannot change under a running page.
const driver = inNativeShell() ? nativePushDriver : webPushDriver;

// What the daemon last confirmed for this device and sandbox, so a page opens on what was true then instead of a
// guess: a phone's Menu said "off" while pushes arrived, until the daemon answered and the row vanished under a finger.
const confirmedKey = (sandboxId: string): string => `intentic.push.confirmed.${sandboxId}`;
const lastConfirmed = (sandboxId: string | undefined): PushState | undefined => {
    const stored = sandboxId === undefined ? undefined : storedValue(confirmedKey(sandboxId));
    return stored === `on` || stored === `off` ? stored : undefined;
};

// allow(module-state): what this device's push is for each sandbox, as last read or set: one answer for every surface
const states = shallowReactive(new Map<string, PushState>());

// Bumped as every action starts and ends, so a slow, in-flight `refresh` can detect it is stale and skip writing.
// allow(module-state): the actions taken in this window, counted for the reads they make stale
let revision = 0;

// Its key in the states and the ledger: an open sandbox's id.
const subjectOf = (sandboxId: string | undefined): string => sandboxId ?? `none`;

/** Turning push on or off for this device in one sandbox; it answers what it left the device at. */
const PUSH = operationKey<PushState>()((sandbox: string) => `push/${sandbox}`);
/** The test notification, answering how many devices the daemon sent it to. */
const PUSH_TEST = operationKey<number>()((sandbox: string) => `push/${sandbox}/test`);

// Kept per sandbox, under the one the answer came from.
const settle = (sandboxId: string | undefined, next: PushState): PushState => {
    states.set(subjectOf(sandboxId), next);
    return next;
};
const confirm = (sandboxId: string | undefined, next: `on` | `off`): PushState => {
    if (sandboxId !== undefined) {
        storeValue(confirmedKey(sandboxId), next);
    }
    return settle(sandboxId, next);
};

const failedWith = (fallback: string) => (cause: unknown) => ({ tone: `danger` as const, title: cause instanceof Error ? cause.message : fallback });

/** Test seam: what was read is module state, and a state left by one test would open the next. */
export const forgetPushStates = (): void => {
    states.clear();
    revision = 0;
};

// Establish what is actually true, from all three sources at once: the permission granted here, the registration this
// device is holding, and whether the daemon has a row for it. A read that lands while an action runs, or after one
// began, says nothing: the action's own answer is the newer one. An action reads again on failure (`ownRead`).
const read = async (at: string | undefined, reachable: () => boolean, ownRead: boolean): Promise<void> => {
    if (!driver.supported()) {
        return;
    }
    if (await driver.denied()) {
        settle(at, `denied`);
        return;
    }
    if (!reachable()) {
        return;
    }
    const started = revision;
    try {
        const id = await driver.localId();
        const config = await sandboxRpc.push.config(id === null ? {} : { id }, { context: { at } });
        if (revision !== started || (!ownRead && operationRunning(`push/${subjectOf(at)}`))) {
            return;
        }
        // All three must agree before reporting on; any single mismatch would silently claim a dead chain works.
        confirm(at, id !== null && config.subscribed && (await driver.bound(config.publicKey)) ? `on` : `off`);
    } catch {
        // An unreadable daemon says nothing new; keep the last known state through a transient blip.
    }
};

// An action makes every read begun before its end stale, here and in every caller of this window, and a failure is read
// again before it is said, so the switch shows what the chain is left at.
const acting = async <T>(at: string | undefined, reachable: () => boolean, work: () => Promise<T>): Promise<T> => {
    revision += 1;
    try {
        return await work();
    } catch (cause) {
        await read(at, reachable, true);
        throw cause;
    } finally {
        revision += 1;
    }
};

// Each press stays with the sandbox it was made in, its calls and its answer, whichever the reader moves to meanwhile.
const enablePush = async (at: string | undefined, reachable: () => boolean): Promise<void> => {
    await runOperation(PUSH(subjectOf(at)), {
        what: t(`shell.pushNotifications.turningOn`),
        tag: `on`,
        failed: failedWith(t(`shell.pushNotifications.couldntEnable`)),
        done: () => t(`shell.pushNotifications.turnedOn`),
        // A prompt dismissed or blocked is the reader's own answer: nothing to tell them.
        quietWhen: (now) => now !== `on`,
        task: () =>
            acting(at, reachable, async () => {
                const minted = await driver.mint(async () => (await sandboxRpc.push.config({}, { context: { at } })).publicKey);
                if (minted.outcome !== `granted`) {
                    return settle(at, minted.outcome === `denied` ? `denied` : `off`);
                }
                await sandboxRpc.push.subscribe(minted.channel, { context: { at } });
                return confirm(at, `on`);
            }),
    });
};

const disablePush = async (at: string | undefined, reachable: () => boolean): Promise<void> => {
    await runOperation(PUSH(subjectOf(at)), {
        what: t(`shell.pushNotifications.turningOff`),
        tag: `off`,
        failed: failedWith(t(`shell.pushNotifications.couldntDisable`)),
        done: () => t(`shell.pushNotifications.turnedOff`),
        task: () =>
            acting(at, reachable, async () => {
                const id = await driver.localId();
                if (id !== null) {
                    // Daemon first: reversed, a failed daemon call after a successful local drop would still report on.
                    await sandboxRpc.push.unsubscribe({ id }, { context: { at } });
                    await driver.drop();
                }
                return confirm(at, `off`);
            }),
    });
};

// An end-to-end proof of the chain (daemon, push service, device OS) no status text can replace. The daemon's delivered
// count splits 'nothing appeared' into 'sent to nobody' vs 'sent, but the OS did not show it'.
const testPush = async (at: string | undefined, reachable: () => boolean): Promise<void> => {
    await runOperation(PUSH_TEST(subjectOf(at)), {
        what: t(`shell.pushNotifications.testing`),
        failed: failedWith(t(`shell.pushNotifications.couldntTest`)),
        // A refused send makes the daemon drop the registration; re-read rather than leave the toggle on.
        task: () => acting(at, reachable, async () => (await sandboxRpc.push.test(undefined, { context: { at } })).delivered),
        // Where the reader is not, the test's own notification is the answer.
        quiet: true,
    });
};

export function usePushNotifications() {
    const { reachable, activeSandboxId } = useSandbox();
    // This window's sandbox, the one a press here is made in.
    const at = computed(() => activeSandboxId.value);
    const subject = computed(() => subjectOf(at.value));
    // A view that shows the push keeps its outcome; one that ended with none open says so wherever the reader is.
    if (getCurrentScope() !== undefined) {
        useOperations(() => `push/${subject.value}`);
    }
    const state = computed<PushState>(() => (driver.supported() ? (states.get(subject.value) ?? lastConfirmed(at.value) ?? `checking`) : `unsupported`));
    const busy = computed(() => operationRunning(`push/${subject.value}`));
    // The newest press under the sandbox speaks: its refusal, or how many devices its test reached.
    const newest = computed(() => operationsUnder<unknown>(`push/${subject.value}`).at(-1));
    const error = computed(() => newest.value?.failure?.title);
    // How many devices the last test reached; undefined until sent, telling a swallowed push from one never sent.
    const delivered = computed(() => {
        const test = operationAt(PUSH_TEST(subject.value));
        return test !== undefined && test.key === newest.value?.key && test.state === `done` ? test.value : undefined;
    });
    const canToggle = computed(() => ![`checking`, `unsupported`, `denied`].includes(state.value) && !busy.value && reachable.value);
    const isReachable = (): boolean => reachable.value;
    const refresh = (): Promise<void> => read(at.value, isReachable, false);

    // Reconciles on mount and every time the daemon reconnects, not mount alone: the page can mount before the daemon
    // answers, and a `refresh` landing in that gap has nobody to ask, leaving `state` stuck where it started.
    watch(reachable, () => void refresh(), { immediate: true });

    return {
        state,
        busy,
        error,
        delivered,
        canToggle,
        enable: () => enablePush(at.value, isReachable),
        disable: () => disablePush(at.value, isReachable),
        sendTest: () => testPush(at.value, isReachable),
        refresh,
    };
}
