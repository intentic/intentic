import type { DeviceBatch, DeviceBatchLine, DeviceBatchOp } from "@intentic/sandbox-contract/schemas/device-batches";
import type { DeviceSandboxGroup } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { nextRuntimeChange, pushesDomain } from "../../../../client/sandbox/daemon/runtimePushes";
import type { SandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { type SandboxScope, sandboxScopeOf } from "../../../../client/sandbox/scope/useSandboxScope";
import { machineRows, type MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import { beginDeviceWork } from "../../../../models/sandbox/devices/deviceWork";
import { manageDeviceSandbox } from "../../../../models/sandbox/devices/useDevices";
import { operationKey, type OperationReport, type ReattachContext, type RunOptions } from "../../../../workbench/operations/operations";
import { LIST, listKeyOf, opsScope } from "../runners/deviceOpKeys";
import type { DeviceProgress, OpFailure } from "../runners/deviceOps";
import type { OpOutcome } from "../runners/opSaid";

// ONE VERB OVER SEVERAL SANDBOXES ON ONE MACHINE, RUN BY THE SANDBOX. The batch bar's Start, Stop, Restart and Update over
// the ticked rows (deviceRows.ts `batchActions`) used to be a loop in this page, one sandbox's op after another, so a
// closed tab stopped it after the sandbox under way and nothing anywhere said so. The daemon runs it now (the
// `deviceBatches` routes): one request, which goes on to its end whatever the page does, and which a reload, another
// window or the page that started it after its stream dropped follows again from its start. This module is the batch's
// run in the operations ledger, under the machine's list key (deviceOpKeys.ts), where the page's other runs are: the
// press, and the family's `reattach`, which asks the sandbox for the batches still running and follows each.
// compat(daemon<1.454.0): a daemon without the batch routes still has the page's own loop (`pageLoop`).

type BatchRun = RunOptions<OpOutcome | undefined, OpFailure, DeviceProgress>;
type BatchReport = OperationReport<DeviceProgress>;

// Follows in a row that bring no sandbox's answer not heard before, after which the run says it lost the batch.
const FOLLOW_AGAIN = 3;

// "Stopping 3 sandboxes".
const batchWorking = (verb: DeviceBatchOp, count: number): string =>
    ({
        start: t(`sandbox.deviceOps.batchWorkingStart`, { count }, count),
        stop: t(`sandbox.deviceOps.batchWorkingStop`, { count }, count),
        restart: t(`sandbox.deviceOps.batchWorkingRestart`, { count }, count),
        update: t(`sandbox.deviceOps.batchWorkingUpdate`, { count }, count),
    })[verb];

// A batch's one answer, in the verb's own tense: "3 sandboxes stopped", "1 sandbox didn't stop".
const batchDone = (verb: DeviceBatchOp, count: number): string =>
    ({
        start: t(`sandbox.deviceOps.batchStarted`, { count }, count),
        stop: t(`sandbox.deviceOps.batchStopped`, { count }, count),
        restart: t(`sandbox.deviceOps.batchRestarted`, { count }, count),
        update: t(`sandbox.deviceOps.batchUpdated`, { count }, count),
    })[verb];

const batchRefused = (verb: DeviceBatchOp, count: number, machine: string): string =>
    ({
        start: t(`sandbox.deviceOps.batchDidntStart`, { count, machine }, count),
        stop: t(`sandbox.deviceOps.batchDidntStop`, { count, machine }, count),
        restart: t(`sandbox.deviceOps.batchDidntRestart`, { count, machine }, count),
        update: t(`sandbox.deviceOps.batchDidntUpdate`, { count, machine }, count),
    })[verb];

/** A batch that half worked, or not at all: filed as the run's failure, in the page's own shape. */
class BatchRefused extends Error {
    constructor(readonly failure: OpFailure) {
        super(failure.notice.title);
    }
}

/** What a batch's run reads of its machine: the row a slug is, for its name and for the row that turns. */
const groupOf = (machine: MachineRow, slug: string): DeviceSandboxGroup | undefined => machine.groups.find((group) => group.sandbox?.slug === slug);
const nameOf = (machine: MachineRow, slug: string): string => groupOf(machine, slug)?.title ?? slug;

/** One batch as its run follows it: the machine and its verb, the sandboxes asked for, and when it ends, what to read again. */
interface Followed {
    readonly machine: MachineRow;
    readonly verb: DeviceBatchOp;
    readonly slugs: readonly string[];
    /** The rows pressed that had no container to act on, already said as refusals: never sent, still named. */
    readonly unsent: readonly string[];
    readonly settled: () => void;
}

/** How it ended, under the list: how many went, and each that did not, by name and in the machine's words. */
const batchEnd = (followed: Followed, settled: number, refused: readonly { slug: string; message: string }[]): OpOutcome => {
    const { machine, verb, unsent } = followed;
    const key = listKeyOf(machine.key);
    const named = [...unsent, ...refused.map(({ slug, message }) => `${nameOf(machine, slug)}: ${message}`)];
    if (named.length === 0) {
        return { key, message: `${machine.label}: ${batchDone(verb, settled)}.` };
    }
    throw new BatchRefused({
        key,
        notice: {
            tone: `warning`,
            title: batchRefused(verb, named.length, machine.label),
            detail: [...named, ...(settled === 0 ? [] : [`${batchDone(verb, settled)}.`])].join(` · `),
        },
    });
};

const options = (followed: Followed, task: (report: BatchReport) => Promise<OpOutcome>): BatchRun => {
    const { machine, verb, slugs } = followed;
    const working = batchWorking(verb, slugs.length);
    const what = t(`sandbox.deviceOps.doingOn`, { doing: working, machine: machine.label });
    return {
        what,
        tag: verb,
        progress: { batch: { verb, done: 0, total: slugs.length } },
        failed: (error) =>
            error instanceof BatchRefused
                ? error.failure
                : { key: listKeyOf(machine.key), notice: noticeFrom(error, t(`sandbox.deviceOps.didntWorkOnDevice`)) },
        done: (answer) => answer?.message,
        task: async (report) => {
            // The board's card, the hub's Devices row and the rail's tile turn for it, wherever the reader is.
            const sandboxes = slugs.flatMap((slug) => groupOf(machine, slug)?.sandboxId ?? []);
            const endMark = beginDeviceWork({ machine: machine.key, sandboxes, doing: working, what });
            try {
                return await task(report);
            } finally {
                endMark();
                // Always, including after a refusal: a batch that stopped halfway still changed the machine.
                followed.settled();
            }
        },
    };
};

/** Where the streams got to: the batch they named, how many of its sandboxes answered, and how it ended, if it said. */
interface Heard {
    batchId: string | undefined;
    answered: number;
    ended: Extract<DeviceBatchLine, { kind: `done` | `error` }> | undefined;
}

// Folds a batch's lines into the run's progress: the sandbox under way and how many are behind it. A follower's replay
// starts from the batch's first line, so the same folding brings a page that came back to where the batch is.
const hear = async (lines: AsyncIterable<DeviceBatchLine>, verb: DeviceBatchOp, report: BatchReport, heard: Heard): Promise<void> => {
    let at = 0;
    let total = 0;
    for await (const line of lines) {
        switch (line.kind) {
            case `begun`:
                heard.batchId = line.batch.batchId;
                break;
            case `started`:
                at = line.index;
                total = line.count;
                report.progress((previous) => ({ ...previous, slug: line.slug, batch: { verb, done: at, total } }));
                break;
            case `settled`:
            case `refused`:
                heard.answered = Math.max(heard.answered, at + 1);
                report.progress((previous) => ({ ...previous, slug: undefined, batch: { verb, done: at + 1, total } }));
                break;
            case `done`:
            case `error`:
                heard.ended = line;
                return;
        }
    }
};

/** Who a batch is followed through: the sandbox's doors, and its word that it can be asked again. */
interface Follower {
    readonly rpc: Pick<SandboxRpc, `deviceBatches`>;
    /** Resolves true once the daemon is worth asking again; false where nothing will say so. */
    readonly back: (signal: AbortSignal) => Promise<boolean>;
}

// The sandbox on screen has a feed that says when its daemon is back (a reconnect names every domain), and a machine's
// reading moving is a batch moving too. Another sandbox has no such feed, so its follow ends at the first unanswered ask.
const followerOf = (scope: Pick<SandboxScope, `rpc` | `at`>): Follower => ({
    rpc: scope.rpc,
    back: async (signal) => {
        if (scope.at() !== undefined || !pushesDomain(`devices`)) {
            return false;
        }
        await nextRuntimeChange(`devices`, signal);
        return !signal.aborted;
    },
});

// Follows a batch to its `done`: the stream `first` opens, then, each time it drops, the batch again from its start. A
// stream that broke is followed again at once, since the replay loses nothing; a follow the daemon did not answer, once
// it is back. A batch that says it never began (another running on that machine) or broke is the run's failure in its words.
const followToEnd = async (
    follower: Follower,
    followed: Followed,
    report: BatchReport,
    first: () => Promise<AsyncIterable<DeviceBatchLine>>,
    batchId?: string,
): Promise<OpOutcome> => {
    const heard: Heard = { batchId, answered: 0, ended: undefined };
    let open = first;
    for (let misses = 0; ;) {
        const before = heard.answered;
        let opened = false;
        try {
            const lines = await open();
            opened = true;
            await hear(lines, followed.verb, report, heard);
        } catch (cause) {
            // The stream broke, not the batch: it goes on in the sandbox, so it is followed again below.
            console.warn(`devices: lost the stream of a batch on ${followed.machine.label}`, cause);
        }
        const ended = heard.ended;
        if (ended?.kind === `done`) {
            return batchEnd(followed, ended.settled.length, ended.refused);
        }
        if (ended?.kind === `error`) {
            throw new Error(ended.message);
        }
        misses = heard.answered > before ? 0 : misses + 1;
        const id = heard.batchId;
        if (id === undefined || misses > FOLLOW_AGAIN || report.signal.aborted || (!opened && !(await follower.back(report.signal)))) {
            throw new Error(t(`sandbox.useDevices.lostContact`));
        }
        open = () => follower.rpc.deviceBatches.follow({ batchId: id });
    }
};

/** The machine's own sentence, whatever shape it arrived in. */
const refusalText = (cause: unknown): string => (cause instanceof Error ? cause.message : t(`sandbox.deviceOps.didntSayWhy`));

// compat(daemon<1.454.0): the batch as the page's own loop, one sandbox's op after another through the one door, for a
// daemon without `deviceBatches.start`. A closed tab stops it after the sandbox under way, as it always did.
const pageLoop = async (scope: Pick<SandboxScope, `at`>, hostId: string, followed: Followed, report: BatchReport): Promise<OpOutcome> => {
    const settled: string[] = [];
    const refused: { slug: string; message: string }[] = [];
    for (const [index, slug] of followed.slugs.entries()) {
        report.progress((previous) => ({ ...previous, slug, batch: { verb: followed.verb, done: index, total: followed.slugs.length } }));
        const at = scope.at();
        // one sandbox at a time: every op goes through the same door
        const refusal = await manageDeviceSandbox(hostId, slug, followed.verb, at === undefined ? {} : { at }).then(
            () => undefined,
            (cause: unknown) => refusalText(cause),
        );
        if (refusal === undefined) {
            settled.push(slug);
        } else {
            refused.push({ slug, message: refusal });
        }
        report.progress((previous) => ({
            ...previous,
            slug: undefined,
            batch: { verb: followed.verb, done: index + 1, total: followed.slugs.length },
        }));
    }
    return batchEnd(followed, settled.length, refused);
};

/** One press of the batch bar: the machine, the door its ops go through, the verb and the rows it acts on. */
export interface BatchPress {
    readonly scope: Pick<SandboxScope, `rpc` | `supportsRoute` | `at`>;
    readonly machine: MachineRow;
    readonly hostId: string;
    readonly verb: DeviceBatchOp;
    readonly groups: readonly DeviceSandboxGroup[];
    /** Reads the machine back once the batch has ended. */
    readonly refetch: () => void;
}

/**
 * The run of one press, for the page to start under its list key: the daemon's batch, followed to its end, or the page's
 * own loop on a daemon without one. A row with no container is named as refused and never sent.
 */
export const batchPressed = (press: BatchPress): BatchRun => {
    const slugs = press.groups.flatMap((group) => group.sandbox?.slug ?? []);
    const unsent = press.groups
        .filter((group) => group.sandbox?.slug === undefined)
        .map((group) => `${group.title}: ${t(`sandbox.deviceOps.noContainerHere`)}`);
    const followed: Followed = { machine: press.machine, verb: press.verb, slugs, unsent, settled: press.refetch };
    return options(followed, async (report) => {
        if (slugs.length === 0) {
            return batchEnd(followed, 0, []);
        }
        // compat(daemon<1.454.0): deviceBatches.start, the daemon's own batch
        if (!press.scope.supportsRoute(`deviceBatches.start`)) {
            return await pageLoop(press.scope, press.hostId, followed, report);
        }
        return await followToEnd(followerOf(press.scope), followed, report, () =>
            press.scope.rpc.deviceBatches.start({ id: press.hostId, op: press.verb, slugs }),
        );
    });
};

/** A batch the sandbox says is running, followed from its start, on the machine whose door it went through. */
// Nothing to read back when it ends: the machine's own reading moving is pushed (the `devices` domain).
const batchFollowed = (follower: Follower, batch: DeviceBatch, machine: MachineRow): BatchRun => {
    const followed: Followed = { machine, verb: batch.op, slugs: batch.slugs, unsent: [], settled: () => undefined };
    return options(followed, (report) =>
        followToEnd(follower, followed, report, () => follower.rpc.deviceBatches.follow({ batchId: batch.batchId }), batch.batchId),
    );
};

/** Asks a sandbox for the batches running on its machines, and follows each under its machine's list key. */
export const findDeviceBatches =
    (scopeOf: (sandboxId: string) => Pick<SandboxScope, `rpc` | `supportsRoute` | `at`>) =>
    async ({ sandboxId, signal, follow }: ReattachContext<OpOutcome | undefined, OpFailure, DeviceProgress, [machineKey: string]>): Promise<void> => {
        const scope = scopeOf(sandboxId);
        // compat(daemon<1.454.0): deviceBatches.running; a daemon without it runs no batches of its own to find
        if (!scope.supportsRoute(`deviceBatches.running`)) {
            return;
        }
        const { batches } = await scope.rpc.deviceBatches.running();
        if (batches.length === 0 || signal.aborted) {
            return;
        }
        // The machine each batch's door belongs to, by the rows the page draws, so the run lands where the page reads it.
        const { devices } = await scope.rpc.system.devices();
        const machines = machineRows(devices, undefined, Date.now());
        for (const batch of batches) {
            const machine = machines.find((each) => each.environments.some((side) => side.device.hostId === batch.id));
            if (machine !== undefined && !signal.aborted) {
                follow([machine.key], batchFollowed(followerOf(scope), batch, machine));
            }
        }
    };

/** A machine's batch, under its list key, found again wherever the reader lands on the sandbox after a reload. */
export const DEVICE_BATCH = operationKey<OpOutcome | undefined, OpFailure, DeviceProgress>()(
    (machineKey: string) => `${opsScope(machineKey)}/${LIST}`,
    {
        reattach: findDeviceBatches(sandboxScopeOf),
    },
);

/**
 * For the session's runner list (shell/editorRunners.ts), which names it so this module loads with the session rather
 * than with the device page: the family above is then declared before the ledger's first look for work going, and a
 * reload on any screen follows a batch still running. Nothing else starts here; the ledger asks the family itself.
 */
export const declareDeviceBatches = (): typeof DEVICE_BATCH => DEVICE_BATCH;
