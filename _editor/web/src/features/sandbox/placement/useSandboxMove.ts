import type { SandboxMoveLine, SandboxMovePlanAnswer, SandboxMoveStart } from "@intentic/sandbox-contract/schemas/device-move";
import type { NoticeModel } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, type Ref, ref, shallowRef } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { rpcKey } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { acquireStreamSlot } from "../../../lib/streamBudget";
import type { Handover, HandoverEnd } from "../../../models/sandbox/devices/placement/handover";
import { foldMoveLine, MOVE_STARTED, type MoveProgress } from "../../../models/sandbox/devices/placement/moveSteps";
import { type Operation, type OperationReport, type Operations, operationsUnder, runOperation, type RunOptions, useOperations } from "../../../workbench/operations/operations";
import type { ReturnFollow } from "../../../workbench/operations/followReturn";
import { answering } from "../../capabilities/connect/hosts/swapLanding";
import { followMoveReturn, keptHandover, type MoveEnding } from "./moveReturn";

// ONE MOVE BETWEEN TWO OF THE OWNER'S COMPUTERS, FROM PRESS TO LANDING (2026-12-09), apart from any one screen: stage it
// (the placement board's drop, a "Move to…" pick), read its plan (`sandboxMoves.plan`), say it on the strip, and on
// "Move it" run it (`sandboxMoves.start`) in the operations ledger, where it outlives the page that pressed it. Its progress
// is folded from the stream (moveSteps.ts) into the run, which the sandbox's own card reads wherever it is drawn; while
// it runs it works on both computers (`machines`, deviceWork.ts), so their tiles and the rail's Devices tile turn as for any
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

export type PlanRead<Answer = SandboxMovePlanAnswer> =
    | { readonly state: `reading` }
    | { readonly state: `ready`; readonly answer: Answer }
    | { readonly state: `failed`; readonly message: string };

/** How a move that did not fail ended: it landed, or the sandbox serving this page never came back from it in its time. */
export interface MoveOutcome {
    readonly kind: `moved` | `overdue`;
    readonly message: string | undefined;
    /** The computer it was read on once back, for a move of the page's own sandbox. */
    readonly on?: string | undefined;
}

/** Where a running move stands, with the ends its card names. */
export interface MoveRunProgress extends MoveProgress {
    readonly from: string;
    readonly to: string;
    /** Whether it was running when it was pressed: a stopped sandbox has no "still running" or "offline". */
    readonly running: boolean;
    /** Past its handover: the sandbox serving this page, on its way over. The gate draws it in place of the page. */
    readonly away?: Handover | undefined;
}

export type MoveRun = Operation<MoveOutcome, NoticeModel, MoveRunProgress>;

/** Where moves are kept in the operations ledger, one run per sandbox under it. */
const MOVES_SCOPE = `devices/moves`;

// The devices are read from the sandbox whose page asked (useDevices.ts), so the move is asked of it too.
const refreshDevices = (): Promise<void> => queryClient.invalidateQueries({ queryKey: rpcKey(`system.devices`) });

type PlanOk = Extract<SandboxMovePlanAnswer, { ok: true }>;

/** What a move's following needs of its plan: whether it is this page's own sandbox, and what the window shows as it goes. */
export type HandoverPlan = Pick<PlanOk, `self` | `bytes` | `offlineMs`>;

/** A move past its handover that is not on the new computer: said as that, with the move's own word where it gave one. */
class MoveReturned extends Error {
    constructor(
        readonly title: string,
        detail: string,
    ) {
        super(detail);
    }
}

const endedMove = ({ name, from, to }: Pick<Handover, `name` | `from` | `to`>, ending: MoveEnding): MoveOutcome => {
    if (ending.kind === `overdue`) {
        return { kind: `overdue`, message: undefined };
    }
    const on = ending.on ?? to;
    if (on.key === from.key) {
        throw new MoveReturned(t(`sandbox.placement.handover.returned`, { name, from: from.name }), t(`sandbox.placement.handover.returnedDetail`, { to: to.name }));
    }
    return { kind: `moved`, message: undefined, on: on.name };
};

type MoveReport = OperationReport<MoveRunProgress>;
/** Follows the move of the sandbox serving this page from its handover on, as its run's progress and its restart. */
const followHome = (
    sandbox: string,
    handover: Handover,
    at: MoveRunProgress,
    report: Pick<MoveReport, `progress` | `facts`>,
): ReturnFollow<MoveEnding> =>
    followMoveReturn(sandbox, handover, (away, endsInRestart) => {
        report.progress((previous) => ({ ...(previous ?? at), away }));
        report.facts({ endsInRestart });
    });

// How far the stream has got: its progress, the return it handed over to, and how it ended.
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
        return true;
    }
    if (line.step === `handover` && !reading.handover) {
        reading.handover = true;
        // Where it stood before the handover line: what the window shows as already behind it.
        onHandover(reading.at);
    }
    const before = reading.at;
    reading.at = { from: before.from, to: before.to, running: before.running, ...foldMoveLine(before, line, to) };
    report.progress((previous) => ({ ...reading.at, away: previous?.away }));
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
    ask: MoveAsk,
    plan: HandoverPlan,
    lines: () => Promise<AsyncIterable<SandboxMoveLine>>,
    report: MoveReport,
): Promise<MoveOutcome> => {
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
    const sandbox = activeSandboxId.value;
    let back: ReturnFollow<MoveEnding> | undefined;
    const handOver = (at: MoveRunProgress): void => {
        if (sandbox === undefined) {
            return;
        }
        const now = Date.now();
        const handover: Handover = {
            slug: ask.slug,
            name: ask.name,
            from: { key: ask.from.key, name: ask.from.name },
            to: { key: ask.to.key, name: ask.to.name },
            progress: at,
            bytes: plan.bytes,
            expectedMs: plan.offlineMs,
            bootedAt,
            quietAt: undefined,
            at: { phase: `leaving`, work: `over`, wentDown: false, startedAt: now, since: now },
        };
        back = followHome(sandbox, handover, at, report);
    };
    try {
        for await (const line of await lines()) {
            if (readLine(reading, line, ask.to.name, report, handOver)) {
                break;
            }
        }
    } catch (error) {
        if (!reading.handover) {
            throw error;
        }
    }
    try {
        if (reading.moved !== undefined) {
            await refreshDevices();
            return { kind: `moved`, message: reading.moved };
        }
        if (reading.refused !== undefined) {
            throw new Error(reading.refused);
        }
        if (back === undefined) {
            throw new Error(t(`sandbox.placement.lost`));
        }
        const ending = await back.ended;
        void refreshDevices();
        return endedMove(ask, ending);
    } finally {
        back?.stop();
    }
};

// A single move: its own stream, holding a stream slot while it reads.
const runMove = async (
    ask: MoveAsk,
    plan: PlanOk,
    whenIdle: boolean,
    report: MoveReport,
): Promise<MoveOutcome> => {
    const slot = await acquireStreamSlot(`attach`);
    try {
        return await followMove(ask, plan, () => sandboxRpc.sandboxMoves.start(moveInput(ask, whenIdle)), report);
    } finally {
        slot?.();
    }
};

/** The moves in the operations ledger, one run per sandbox: where a move's card reads it, whoever started it. */
export const useMoveRuns = (): Operations<MoveOutcome, NoticeModel, MoveRunProgress> => useOperations<MoveOutcome, NoticeModel, MoveRunProgress>(MOVES_SCOPE);

type MoveOptions = RunOptions<MoveOutcome, NoticeModel, MoveRunProgress>;
const moveRun = (ask: { readonly slug: string; readonly name: string; readonly from: HandoverEnd; readonly to: HandoverEnd }, progress: MoveRunProgress, task: MoveOptions[`task`]): MoveOptions => ({
    what: t(`sandbox.placement.what`, { name: ask.name, from: ask.from.name, to: ask.to.name }),
    tag: `move`,
    machines: { on: [ask.from.key, ask.to.key], sandboxes: [ask.slug], doing: t(`sandbox.placement.doing`, { name: ask.name, to: ask.to.name }) },
    progress,
    failed: (error) => ({
        tone: `danger`,
        title: error instanceof MoveReturned ? error.title : t(`sandbox.placement.failed`, { name: ask.name }),
        detail: messageOr(error, ``),
    }),
    done: ({ on }) => (on === undefined ? t(`sandbox.placement.moved`, { name: ask.name, to: ask.to.name }) : t(`sandbox.placement.handover.landed`, { name: ask.name, on })),
    // Never back in its time: the outage reading says what the silence is by then.
    quietWhen: (outcome) => outcome.kind === `overdue`,
    task,
});

/** A sandbox's move filed under it in the ledger, its card's line and receipt the same whichever surface started it. */
export const startMoveRun = (
    runs: Operations<MoveOutcome, NoticeModel, MoveRunProgress>,
    ask: MoveAsk,
    task: (report: MoveReport) => Promise<MoveOutcome>,
): void => {
    void runs.run(ask.slug, moveRun(ask, { ...MOVE_STARTED, from: ask.from.name, to: ask.to.name, running: ask.running }, task));
};

/** The move of the sandbox on screen, past its handover, while the window draws it in place of the page. */
export const useHandover = (): ComputedRef<Handover | undefined> =>
    computed(
        () => operationsUnder<MoveOutcome, NoticeModel, MoveRunProgress>(MOVES_SCOPE).find((run) => run.state === `running` && run.progress?.away !== undefined)?.progress?.away,
    );

/** Goes on following the move of the sandbox on screen that a page before this one handed over: a runner's (shell/editorRunners.ts). */
export const resumeMove = (): void => {
    const sandbox = activeSandboxId.value;
    const handover = sandbox === undefined ? undefined : keptHandover(sandbox, MOVES_SCOPE);
    if (sandbox === undefined || handover === undefined) {
        return;
    }
    const at: MoveRunProgress = { ...(handover.progress ?? MOVE_STARTED), from: handover.from.name, to: handover.to.name, running: true, away: handover };
    void runOperation(
        `${MOVES_SCOPE}/${handover.slug}`,
        moveRun(handover, at, async (report) => {
            const ending = await followHome(sandbox, handover, at, report).ended;
            void refreshDevices();
            return endedMove(handover, ending);
        }),
    );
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

/** One ask waiting for its press, and its plan, read as it is staged. */
export const useStaged = <Ask, Answer>(read: (ask: Ask) => Promise<Answer>) => {
    const staged = shallowRef<Ask | undefined>(undefined);
    const plan = shallowRef<PlanRead<Answer> | undefined>(undefined);
    // A newer stage or a cancel outdates the plan an older one asked for.
    let asked = 0;

    const stage = async (ask: Ask): Promise<void> => {
        asked += 1;
        const mine = asked;
        staged.value = ask;
        plan.value = { state: `reading` };
        let now: PlanRead<Answer>;
        try {
            now = { state: `ready`, answer: await read(ask) };
        } catch (error) {
            now = { state: `failed`, message: messageOr(error, t(`sandbox.placement.planFailed`)) };
        }
        if (mine === asked) {
            plan.value = now;
        }
    };
    const cancel = (): void => {
        asked += 1;
        staged.value = undefined;
        plan.value = undefined;
    };
    return { staged, plan, stage, cancel };
};

export function useSandboxMove(): SandboxMove {
    const runs = useMoveRuns();
    const whenIdle = ref(true);
    const { staged, plan, stage: stagePlan, cancel } = useStaged((ask: MoveAsk) => sandboxRpc.sandboxMoves.plan({ slug: ask.slug, to: ask.to.hostId }));

    const stage = (ask: MoveAsk): void => {
        whenIdle.value = true;
        void stagePlan(ask);
    };

    const confirm = (): void => {
        const ask = staged.value;
        const read = plan.value;
        if (ask === undefined || read?.state !== `ready` || !read.answer.ok) {
            return;
        }
        const planned = read.answer;
        const idle = whenIdle.value && planned.warm && planned.running;
        cancel();
        startMoveRun(runs, ask, (report) => runMove(ask, planned, idle, report));
    };

    return { staged, plan, whenIdle, stage, cancel, confirm, runOf: (slug) => runs.at(slug), dismiss: (slug) => runs.dismiss(slug), busy: runs.busy };
}
