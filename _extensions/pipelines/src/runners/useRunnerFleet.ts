import { errorMessage } from "@intentic/base/errors";
import { type Disposable, type OperationKey, type OperationRecord, type OperationRun, operationKey, recordedCall, sandboxScopeGuard } from "@intentic/extension-api";
import { useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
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

/** The key a row's press is busy under, which a pressed run carries as its tag. */
const opKey = (device: FleetDevice, name: string, which: CiRunnerOp | `remove`): string => `${device.id}\n${name}\n${which}`;
export const addKey = (device: FleetDevice): string => `${device.id}\nadd`;

// Every press on a computer's runners is a run of the editor's operations ledger (`api.operations`), filed per sandbox
// under the computer it was pressed on. A registration takes minutes, and RunnersSection lives only while Pipelines is
// the open view: held there, a reader who left mid-registration lost its refusal (it landed in a view nobody would draw
// again) and came back to an Add that pressed again while the first runner was still being set up on that machine. As a
// run, a remounted section reads the press still running, holds its button, and finds the answer that landed while it
// was gone, which also reaches the reader as a receipt wherever they are; a second window holds the same button. Neither
// the device read nor the machine says a registration is under way, so a registration also asks the sandbox to keep a
// record of it (`record`): a reload, another browser or another computer reads it still running with its "adding" line,
// holds Add, and reads how it ended. The registration request names the record (`recordedCall`), so the sandbox holds it
// while it serves the request and settles it with the machine's answer itself: a page reloaded mid-registration reads
// "added" or the refusal, as the page that pressed would have.
const RUNNERS = `runners`;
type Said = { readonly said: string };
const PRESS = operationKey<Said>()((device: string, act: string) => `${RUNNERS}/${encodeURIComponent(device)}/${act}`);

// What a press runs once it is answered: the view's re-read of the fleet.
type Reread = () => Promise<void>;
const nothing: Reread = () => Promise.resolve();

// One press as the ledger files it: its key, the busy key it carries (`tag`) and its words.
interface Press {
    readonly key: OperationKey<Said>;
    readonly tag: string;
    readonly name: string;
    readonly what: string;
    // Said under the computer from the moment it is pressed.
    readonly progress?: string | undefined;
    // Kept by the sandbox as well, for a press whose work outlasts the page.
    readonly record?: OperationRecord | undefined;
}

// What a run says under its computer: where it is while it runs (a registration's "adding" line), then its answer.
const noteOf = (run: OperationRun<Said>): RunnerNote | undefined => {
    if (run.state === `running`) {
        return run.progress === undefined ? undefined : { tone: `info`, text: run.progress };
    }
    if (run.state === `failed`) {
        return { tone: `danger`, text: run.failure?.detail ?? run.failure?.title ?? `` };
    }
    return { tone: `info`, text: run.value?.said ?? `` };
};

// The presses as they stand: which are in flight, and the last sentence said under each computer (the newest start or
// answer). What a section that went had already drawn is gone with it; a press still running, and an answer that landed
// while no section was open, stay for the next one (the ledger's own rule for what a view has seen).
interface PressState {
    // The busy keys (`opKey`, `addKey`) of the presses in flight.
    readonly busy: ReadonlySet<string>;
    // By computer id.
    readonly notes: Readonly<Record<string, RunnerNote>>;
}
const pressState = (): PressState => {
    const runs = host()
        .operations.under<Said>(RUNNERS)
        .toSorted((a, b) => (a.endedAt ?? a.startedAt) - (b.endedAt ?? b.startedAt));
    const busy = new Set(runs.flatMap((run) => (run.state === `running` && run.tag !== undefined ? [run.tag] : [])));
    const notes: Record<string, RunnerNote> = {};
    for (const run of runs) {
        const note = noteOf(run);
        if (note !== undefined && run.tag !== undefined) {
            notes[run.tag.slice(0, run.tag.indexOf(`\n`))] = note;
        }
    }
    return { busy, notes };
};

/**
 * One press, answered in the daemon's (or the machine's) own sentence under the computer it was pressed on, then
 * `after` (the view's re-read of the fleet). A press already in flight is refused rather than sent twice: a second
 * registration of the same machine would set up a second runner beside the first. The re-read runs only while the
 * sandbox it was asked in is still the one open; the answer itself is filed under that sandbox.
 */
const press = async (device: FleetDevice, pressed: Press, call: (undertaking: string | undefined) => Promise<Said>, after: Reread): Promise<boolean> => {
    const current = sandboxScopeGuard();
    const failed = t(`runners.press.failed`, { name: pressed.name, device: device.label });
    const started = await host().operations.start(pressed.key, {
        what: pressed.what,
        tag: pressed.tag,
        progress: pressed.progress,
        // A refusal the sandbox settles the record with reads as this page's own would.
        record: pressed.record === undefined ? undefined : { ...pressed.record, failed },
        failed: (error) => ({ title: failed, detail: errorMessage(error) }),
        done: ({ said }) => (said === `` ? undefined : said),
        task: async (report) => {
            try {
                return await call(report.undertaking);
            } finally {
                if (current()) {
                    void after();
                }
            }
        },
    });
    return started.kind === `ran` && started.run.state === `done`;
};

/** A press on one runner: Start, Stop, Drain, Restart or Remove. */
export const pressRunner = (device: FleetDevice, name: string, which: CiRunnerOp | `remove`, call: () => Promise<Said>, after: Reread = nothing): Promise<boolean> =>
    press(
        device,
        {
            key: PRESS(device.id, `runner/${encodeURIComponent(name)}/${which}`),
            tag: opKey(device, name, which),
            name,
            what: t(`runners.press.what`, { action: t(`runners.action.${which}`), name, device: device.label }),
        },
        call,
        after,
    );

/**
 * A registration: one a computer at a time, in every window of every computer. A view remounted while one runs holds
 * Add, and the ledger refuses a press that slips past it, as the sandbox's record of it does on a reload or another
 * computer; the machine would set up a second runner. Its "adding" line is said at once: the machine downloads and
 * configures the runner before it answers, which takes minutes. `call` names the record on the registration request
 * (`recordedCall(undertaking)`), which holds it for as long as the sandbox serves it, so the lease stays the default.
 */
export const registerRunner = (device: FleetDevice, name: string, call: (undertaking: string | undefined) => Promise<Said>, after: Reread = nothing): Promise<boolean> => {
    const adding = t(`runners.add.adding`, { name });
    return press(device, { key: PRESS(device.id, `add`), tag: addKey(device), name, what: adding, progress: adding, record: {} }, call, after);
};

/** A section's watch over every computer's presses, for as long as it is open: what ends meanwhile is seen there. */
export const watchRunnerPresses = (): Disposable => host().operations.watch(RUNNERS);

/** The presses and sentences as they stand, for a test to read without mounting the section. */
export const runnerPressState = pressState;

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

    // The presses are the ledger's (above), so they outlive this view, which watches them while it is open; only the
    // re-read after a press is the view's, aimed at the fleet key it read when the press was made.
    const reread = (): Reread => {
        const fleets = fleetsKey.value;
        return () => queryClient.invalidateQueries({ queryKey: fleets });
    };
    watchRunnerPresses();
    const state = computed(pressState);

    const op = (device: FleetDevice, name: string, which: CiRunnerOp): Promise<boolean> =>
        pressRunner(device, name, which, () => api.sandbox.rpc.system.deviceCiRunnerOp({ id: device.id, name, op: which }), reread());
    const remove = (device: FleetDevice, name: string): Promise<boolean> =>
        pressRunner(device, name, `remove`, () => api.sandbox.rpc.system.removeDeviceCiRunner({ id: device.id, name }), reread());
    const register = (device: FleetDevice, input: { readonly repo: string; readonly name: string; readonly labels: string[] }): Promise<boolean> =>
        registerRunner(device, input.name, (undertaking) => api.sandbox.rpc.system.registerDeviceCiRunner({ id: device.id, ...input }, recordedCall(undertaking)), reread());
    const logs = async (device: FleetDevice, name: string): Promise<string> =>
        (await api.sandbox.rpc.system.deviceCiRunnerLogs({ id: device.id, name })).text;

    return {
        reads,
        loaded: fleetsRead.loaded,
        busy: computed(() => state.value.busy),
        notes: computed(() => state.value.notes),
        op,
        remove,
        register,
        logs,
    };
}
