import type { SandboxMoveLine, SandboxMovePlanAnswer, SandboxMoveStart } from "@intentic/sandbox-contract/schemas/device-move";
import type { NoticeModel } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { type ComputedRef, type Ref, ref, shallowRef } from "vue";
import { type SandboxScope, useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";
import { queryClient } from "../../../lib/queryPersistence";
import { acquireStreamSlot } from "../../../lib/streamBudget";
import { foldMoveLine, MOVE_STARTED, type MoveProgress } from "../../../models/sandbox/devices/placement/moveSteps";
import { type Operation, type OperationReport, type Operations, useOperations } from "../../../workbench/operations/operations";
import { answering } from "../../capabilities/connect/hosts/swapLanding";
import { beginDeviceWork } from "../../../models/sandbox/devices/deviceWork";
import { armHandover, tellHandover } from "./handoverWatch";

// ONE MOVE BETWEEN TWO OF THE OWNER'S COMPUTERS, FROM PRESS TO LANDING (2026-12-09), apart from any one screen: stage it
// (the placement board's drop, a "Move to…" pick), read its plan (`sandboxMoves.plan`), say it on the strip, and on
// "Move it" run it (`sandboxMoves.start`) in the operations ledger, where it outlives the page that pressed it. Its progress
// is folded from the stream (moveSteps.ts) into the run, which the sandbox's own card reads wherever it is drawn; while
// it runs it is device work on both computers (deviceWork.ts), so their tiles and the rail's Devices tile turn as for any
// other. A move that landed re-reads the devices, which is what puts the card in its new column.
//
// What is staged is the caller's own, one at a time: the board stages one drop, the Overview one pick. What runs is the
// ledger's, keyed by the sandbox, so two surfaces can never start the same sandbox's move twice.

/** One end of a move: the machine its card is drawn on, the connection the daemon names, and its name. */
export interface MoveEnd {
    readonly key: string;
    readonly hostId: string;
    readonly name: string;
}

/** A move as staged: which sandbox, from where, to where. */
export interface MoveAsk {
    readonly slug: string;
    readonly name: string;
    readonly running: boolean;
    readonly from: MoveEnd;
    readonly to: MoveEnd;
}

export type PlanRead =
    | { readonly state: `reading` }
    | { readonly state: `ready`; readonly answer: SandboxMovePlanAnswer }
    | { readonly state: `failed`; readonly message: string };

/** How a move that did not fail ended: it landed, or it stopped the sandbox serving this page on its way over. */
export interface MoveOutcome {
    readonly kind: `moved` | `handover`;
    readonly message: string | undefined;
}

/** Where a running move stands, with the ends its card names. */
export interface MoveRunProgress extends MoveProgress {
    readonly from: string;
    readonly to: string;
    /** Whether it was running when it was pressed: a stopped sandbox has no "still running" or "offline". */
    readonly running: boolean;
}

export type MoveRun = Operation<MoveOutcome, NoticeModel, MoveRunProgress>;

/** Where moves are kept in the operations ledger, one run per sandbox under it. */
const MOVES_SCOPE = `devices/moves`;

// The devices are read from the sandbox whose page asked (useDevices.ts), so the move is asked of it too.
const refreshDevices = (scope: SandboxScope): Promise<void> => queryClient.invalidateQueries({ queryKey: scope.key(`system.devices`) });

type PlanOk = Extract<SandboxMovePlanAnswer, { ok: true }>;

/** What a move's following needs of its plan: whether it is this page's own sandbox, and what the window shows as it goes. */
export type HandoverPlan = Pick<PlanOk, `self` | `bytes` | `offlineMs`>;

// The move of the sandbox serving this page, handed to the window's own watch at `handover` (handoverWatch.ts): the gate
// draws it in place of the page from here, and reads where it runs once the sandbox answers again.
const handOver = (scope: SandboxScope, ask: MoveAsk, plan: HandoverPlan, at: MoveRunProgress, bootedAt: number | undefined, putAway: () => void): void => {
    const sandbox = scope.id.value;
    if (sandbox === undefined) {
        return;
    }
    armHandover(
        {
            sandbox,
            slug: ask.slug,
            name: ask.name,
            from: { key: ask.from.key, name: ask.from.name },
            to: { key: ask.to.key, name: ask.to.name },
            progress: at,
            bytes: plan.bytes,
            expectedMs: plan.offlineMs,
            at: Date.now(),
            bootedAt,
        },
        putAway,
    );
};

// How far the stream has got: its progress, whether it handed over, and how it ended.
interface MoveReading {
    handover: boolean;
    moved: string | undefined;
    refused: string | undefined;
    at: MoveRunProgress;
}

// One line of the stream folded into the reading; true for the line that ends it.
const readLine = (reading: MoveReading, line: SandboxMoveLine, to: string, report: OperationReport<MoveRunProgress>, onHandover: (at: MoveRunProgress) => void): boolean => {
    if (line.kind === `result`) {
        reading.moved = line.message;
        return true;
    }
    if (line.kind === `error`) {
        reading.refused = line.message;
        if (reading.handover) {
            tellHandover({ kind: `refused`, message: line.message });
        }
        return true;
    }
    if (line.step === `handover` && !reading.handover) {
        reading.handover = true;
        // Where it stood before the handover line: what the window shows as already behind it.
        onHandover(reading.at);
    }
    const before = reading.at;
    reading.at = { from: before.from, to: before.to, running: before.running, ...foldMoveLine(before, line, to) };
    report.progress(reading.at);
    if (line.text !== undefined) {
        report.line(line.text);
    }
    return false;
};

const moveInput = (ask: MoveAsk, whenIdle: boolean): SandboxMoveStart => (whenIdle ? { slug: ask.slug, to: ask.to.hostId, whenIdle } : { slug: ask.slug, to: ask.to.hostId });

/**
 * One move's lines read to their end, wherever they come from: its own stream (a single move), or its share of emptying
 * a computer (useEvacuation.ts). The sandbox serving the page ends them after `handover` with neither a result nor an
 * error, and the connection carrying them may break as it stops: both are that move going ahead, not a failure.
 */
export const followMove = async (
    scope: SandboxScope,
    ask: MoveAsk,
    plan: HandoverPlan,
    lines: () => Promise<AsyncIterable<SandboxMoveLine>>,
    report: OperationReport<MoveRunProgress>,
    putAway: () => void,
): Promise<MoveOutcome> => {
    const end = beginDeviceWork({
        machine: ask.from.key,
        alsoOn: [ask.to.key],
        sandboxes: [ask.slug],
        doing: t(`sandbox.placement.doing`, { name: ask.name, to: ask.to.name }),
        what: t(`sandbox.placement.what`, { name: ask.name, from: ask.from.name, to: ask.to.name }),
    });
    // Moving the sandbox serving this page: which boot answers before it goes, so the window can tell the return by
    // another one answering, even across a gap too short for the connection to hear.
    // allow(silent-catch): an unread boot only leaves the window telling the return by the silence and the devices
    const bootedAt = plan.self ? (await answering().catch(() => undefined))?.bootedAt : undefined;
    const reading: MoveReading = {
        handover: false,
        moved: undefined,
        refused: undefined,
        at: { ...MOVE_STARTED, from: ask.from.name, to: ask.to.name, running: ask.running },
    };
    try {
        for await (const line of await lines()) {
            if (readLine(reading, line, ask.to.name, report, (at) => handOver(scope, ask, plan, at, bootedAt, putAway))) {
                break;
            }
        }
    } catch (error) {
        if (!reading.handover) {
            throw error;
        }
    } finally {
        end();
    }
    if (reading.moved !== undefined) {
        await refreshDevices(scope);
        return { kind: `moved`, message: reading.moved };
    }
    if (reading.refused !== undefined) {
        throw new Error(reading.refused);
    }
    if (reading.handover) {
        void refreshDevices(scope);
        return { kind: `handover`, message: undefined };
    }
    throw new Error(t(`sandbox.placement.lost`));
};

// A single move: its own stream, holding a stream slot while it reads.
const runMove = async (
    scope: SandboxScope,
    ask: MoveAsk,
    plan: PlanOk,
    whenIdle: boolean,
    report: OperationReport<MoveRunProgress>,
    putAway: () => void,
): Promise<MoveOutcome> => {
    const slot = await acquireStreamSlot(`attach`);
    try {
        return await followMove(scope, ask, plan, () => scope.rpc.sandboxMoves.start(moveInput(ask, whenIdle)), report, putAway);
    } finally {
        slot?.();
    }
};

/** The moves in the operations ledger, one run per sandbox: where a move's card reads it, whoever started it. */
export const useMoveRuns = (): Operations<MoveOutcome, NoticeModel, MoveRunProgress> => useOperations<MoveOutcome, NoticeModel, MoveRunProgress>(MOVES_SCOPE);

/** A sandbox's move filed under it in the ledger, its card's line and receipt the same whichever surface started it. */
export const startMoveRun = (
    runs: Operations<MoveOutcome, NoticeModel, MoveRunProgress>,
    ask: MoveAsk,
    task: (report: OperationReport<MoveRunProgress>) => Promise<MoveOutcome>,
): void => {
    void runs.run(ask.slug, {
        what: t(`sandbox.placement.what`, { name: ask.name, from: ask.from.name, to: ask.to.name }),
        tag: `move`,
        progress: { ...MOVE_STARTED, from: ask.from.name, to: ask.to.name, running: ask.running },
        failed: (error) => ({ tone: `danger`, title: t(`sandbox.placement.failed`, { name: ask.name }), detail: messageOr(error, ``) }),
        done: (outcome) => (outcome.kind === `moved` ? t(`sandbox.placement.moved`, { name: ask.name, to: ask.to.name }) : undefined),
        // Handed over, the move is not over: the window's own watch says where it landed (handoverWatch.ts).
        quietWhen: (outcome) => outcome.kind === `handover`,
        task,
    });
};

export interface SandboxMove {
    /** The move waiting for its "Move it", if any. */
    readonly staged: Ref<MoveAsk | undefined>;
    /** Its plan, read as it is staged. */
    readonly plan: Ref<PlanRead | undefined>;
    /** Hold the stop until no turn is running; only a warm move of a running sandbox offers it (moveSteps `idleChoice`). */
    readonly whenIdle: Ref<boolean>;
    readonly stage: (ask: MoveAsk) => void;
    readonly cancel: () => void;
    /** Runs the staged move as planned; nothing when the plan refused or has not answered. */
    readonly confirm: () => void;
    /** The sandbox's move, running or ended and not yet put away. */
    readonly runOf: (slug: string) => MoveRun | undefined;
    readonly dismiss: (slug: string) => void;
    readonly busy: ComputedRef<boolean>;
}

export function useSandboxMove(): SandboxMove {
    const scope = useSandboxScope();
    const runs = useMoveRuns();
    const staged = shallowRef<MoveAsk | undefined>(undefined);
    const plan = shallowRef<PlanRead | undefined>(undefined);
    const whenIdle = ref(true);
    // A newer stage or a cancel outdates the plan an older one asked for.
    let asked = 0;

    const readPlan = async (ask: MoveAsk, mine: number): Promise<void> => {
        try {
            const answer = await scope.rpc.sandboxMoves.plan({ slug: ask.slug, to: ask.to.hostId });
            if (mine === asked) {
                plan.value = { state: `ready`, answer };
            }
        } catch (error) {
            if (mine === asked) {
                plan.value = { state: `failed`, message: messageOr(error, t(`sandbox.placement.planFailed`)) };
            }
        }
    };

    const stage = (ask: MoveAsk): void => {
        asked += 1;
        staged.value = ask;
        whenIdle.value = true;
        plan.value = { state: `reading` };
        void readPlan(ask, asked);
    };

    const cancel = (): void => {
        asked += 1;
        staged.value = undefined;
        plan.value = undefined;
    };

    const start = (ask: MoveAsk, planned: PlanOk, idle: boolean): void =>
        startMoveRun(runs, ask, (report) => runMove(scope, ask, planned, idle, report, () => runs.dismiss(ask.slug)));

    const confirm = (): void => {
        const ask = staged.value;
        const read = plan.value;
        if (ask === undefined || read?.state !== `ready` || !read.answer.ok) {
            return;
        }
        const idle = whenIdle.value && read.answer.warm && read.answer.running;
        cancel();
        start(ask, read.answer, idle);
    };

    return { staged, plan, whenIdle, stage, cancel, confirm, runOf: (slug) => runs.at(slug), dismiss: (slug) => runs.dismiss(slug), busy: runs.busy };
}
