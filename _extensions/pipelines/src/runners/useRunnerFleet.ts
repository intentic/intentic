import { errorMessage } from "@intentic/base/errors";
import { sandboxScopeGuard, sandboxShallowRef } from "@intentic/extension-api";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, onScopeDispose } from "vue";
import { host } from "../host";
import { t } from "../i18n.js";
import type { CiFleet, CiRunnerOp } from "./fleetTypes";
import { type FleetDevice, type FleetRead, fleetDevices, shownReads } from "./runnerFleet";

// The self-hosted runners on the owner's connected computers, through the daemon's device routes
// (contracts/device-ci-runners.contract.ts): the device list says which computers can answer, then one read per
// computer, together as one entry so a computer that does not answer is one failed row rather than a failed section.

// A runner picks a job up within seconds, so the section reads faster than the board's runs do. Like the board's own
// reads it is a vue-query interval, which pauses while the tab is hidden and stops once the view unmounts. The device
// list is not polled: a computer pairing, connecting or dropping pushes `hosts`, which refreshes `system.devices`.
const RUNNERS_POLL_MS = 15_000;

/** The answer to one press, or its refusal, under the computer it was pressed on. */
export interface RunnerNote {
    readonly tone: `info` | `danger`;
    readonly text: string;
}

/** The key a row's press is busy under. */
const opKey = (device: FleetDevice, name: string, which: CiRunnerOp | `remove`): string => `${device.id}\n${name}\n${which}`;
export const addKey = (device: FleetDevice): string => `${device.id}\nadd`;

// Presses in flight by key, several at once, and the last sentence said under each computer, kept for the sandbox
// rather than for the view. A registration takes minutes, and RunnersSection lives only while Pipelines is the open
// view: held there, a reader who left mid-registration lost its refusal (it landed in a view nobody would draw again)
// and came back to an Add that pressed again while the first runner was still being set up on that machine. Here a
// remounted section reads the press still running, holds its button, and finds the answer that landed while it was
// gone. Neither the device read nor the daemon says a registration is under way, so this is the only place that knows.
const busy = sandboxShallowRef<ReadonlySet<string>>(() => new Set());
const notes = sandboxShallowRef<Readonly<Record<string, RunnerNote>>>(() => ({}));

// What a press runs once it is answered: the view's re-read of the fleet.
type Reread = () => Promise<void>;

const setBusy = (key: string, on: boolean): void => {
    const next = new Set(busy.value);
    if (on) {
        next.add(key);
    } else {
        next.delete(key);
    }
    busy.value = next;
};
const note = (device: FleetDevice, value: RunnerNote): void => {
    notes.value = { ...notes.value, [device.id]: value };
};

/** Whether anything is still in flight on this computer, by the key prefix every press of it is busy under. */
const pressing = (deviceId: string): boolean => [...busy.value].some((key) => key.startsWith(`${deviceId}\n`));

/**
 * One press, answered in the daemon's (or the machine's) own sentence under the computer it was pressed on, then
 * `after` (the view's re-read of the fleet). A key already in flight is refused rather than sent twice: a second
 * registration of the same machine would set up a second runner beside the first. The answer is checked against the
 * sandbox it was asked in, so one that lands after a switch is not said under the other sandbox's computer.
 */
export const pressRunner = async (
    device: FleetDevice,
    key: string,
    call: () => Promise<{ readonly said: string }>,
    after: Reread = () => Promise.resolve(),
): Promise<boolean> => {
    if (busy.value.has(key)) {
        return false;
    }
    const current = sandboxScopeGuard();
    setBusy(key, true);
    try {
        const { said } = await call();
        if (current()) {
            note(device, { tone: `info`, text: said });
        }
        return true;
    } catch (failure) {
        if (current()) {
            note(device, { tone: `danger`, text: errorMessage(failure) });
        }
        return false;
    } finally {
        if (current()) {
            setBusy(key, false);
            void after();
        }
    }
};

/**
 * A registration: one a computer at a time. A view remounted while one runs holds Add, and this refuses a press that
 * slips past it before the "adding" line could claim a second runner is on its way; the daemon would set one up.
 */
export const registerRunner = (
    device: FleetDevice,
    name: string,
    call: () => Promise<{ readonly said: string }>,
    after?: Reread,
): Promise<boolean> => {
    if (busy.value.has(addKey(device))) {
        return Promise.resolve(false);
    }
    // Said at once: the machine downloads and configures the runner before it answers, which takes minutes.
    note(device, { tone: `info`, text: t(`runners.add.adding`, { name }) });
    return pressRunner(device, addKey(device), call, after);
};

/**
 * The view is going: what it drew has been seen, so a computer's sentence is dropped unless a press on that computer is
 * still running. That keeps a registration's "adding" line, and the answer it lands with, for the next view; a quick
 * press's answer goes with the view that drew it, as it always did.
 */
export const leaveRunnerNotes = (): void => {
    notes.value = Object.fromEntries(Object.entries(notes.value).filter(([deviceId]) => pressing(deviceId)));
};

/** The module's presses and sentences as they stand, for a test to read without mounting the section. */
export const runnerPressState = () => ({
    busy: busy.value,
    notes: notes.value,
});

export function useRunnerFleet() {
    const api = host();
    const queryClient = useQueryClient();
    // The runner routes floor at maintainer; below it there is nothing to read, so nothing is asked.
    const allowed = computed(() => api.sandbox.tier() === `owner` || api.sandbox.tier() === `maintainer`);

    const devicesRead = api.sandbox.query({
        queryKey: api.sandbox.readKey(`system.devices`),
        queryFn: () => api.sandbox.rpc.system.devices(),
        select: (answer): FleetDevice[] => fleetDevices(answer.devices),
        enabled: allowed,
    });
    const devices = computed(() => devicesRead.query.data.value ?? []);

    const readOne = (device: FleetDevice): Promise<FleetRead> =>
        api.sandbox.rpc.system.deviceCiFleet({ id: device.id }).then(
            (fleet: CiFleet): FleetRead => ({ device, fleet }),
            (error: Error): FleetRead => ({ device, error: errorMessage(error) }),
        );
    const fleetsKey = computed(() => api.sandbox.key(`pipelines.ci-fleets`, ...devices.value.map((device) => device.id)));
    const fleetsRead = api.sandbox.query({
        queryKey: fleetsKey,
        queryFn: () => Promise.all(devices.value.map(readOne)),
        enabled: computed(() => allowed.value && devices.value.length > 0),
        // allow(product-polling): a runner on the owner's computer tells the daemon nothing when it takes a job; read only
        // while the section is open and the tab is seen, and at once after a press (`press`).
        refetchInterval: RUNNERS_POLL_MS,
    });
    const reads = computed(() => shownReads(fleetsRead.query.data.value ?? []));

    // The press state is the module's (above), so it outlives this view; only the re-read after a press is the view's,
    // aimed at the fleet key it read when the press was made.
    const reread = (): Reread => {
        const fleets = fleetsKey.value;
        return () => queryClient.invalidateQueries({ queryKey: fleets });
    };
    onScopeDispose(leaveRunnerNotes);

    const op = (device: FleetDevice, name: string, which: CiRunnerOp): Promise<boolean> =>
        pressRunner(device, opKey(device, name, which), () => api.sandbox.rpc.system.deviceCiRunnerOp({ id: device.id, name, op: which }), reread());
    const remove = (device: FleetDevice, name: string): Promise<boolean> =>
        pressRunner(device, opKey(device, name, `remove`), () => api.sandbox.rpc.system.removeDeviceCiRunner({ id: device.id, name }), reread());
    const register = (device: FleetDevice, input: { readonly repo: string; readonly name: string; readonly labels: string[] }): Promise<boolean> =>
        registerRunner(device, input.name, () => api.sandbox.rpc.system.registerDeviceCiRunner({ id: device.id, ...input }), reread());
    const logs = async (device: FleetDevice, name: string): Promise<string> =>
        (await api.sandbox.rpc.system.deviceCiRunnerLogs({ id: device.id, name })).text;

    return {
        reads,
        loaded: fleetsRead.loaded,
        busy,
        notes,
        op,
        remove,
        register,
        logs,
    };
}
