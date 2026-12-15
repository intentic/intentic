import type { SandboxEvacuateAsk, SandboxEvacuatePlan, SandboxMoveLine } from "@intentic/sandbox-contract/schemas/device-move";
import type { NoticeModel } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { type ComputedRef, type Ref, shallowRef } from "vue";
import { type SandboxScope, useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";
import { queryClient } from "../../../lib/queryPersistence";
import { acquireStreamSlot } from "../../../lib/streamBudget";
import type { PlacedSandbox } from "../../../models/sandbox/devices/placement/devicePlacement";
import { type EvacuationProgress, evacuationStarted, foldEvacuationLine, goingSlugs } from "../../../models/sandbox/devices/placement/evacuation";
import { type Operation, type OperationReport, useOperations } from "../../../workbench/operations/operations";
import { followMove, type HandoverPlan, type MoveAsk, type MoveEnd, type MoveRunProgress, startMoveRun, useMoveRuns } from "./useSandboxMove";

// "MOVE ALL TO…" (2026-12-15): every sandbox on one computer carried to another, before an OS reinstall, a disk swap or
// retiring it. Staged from a column of the placement board, its plan read (`sandboxMoves.evacuatePlan`: each one's own
// move plan, what they hold together, the target's room), said on its strip, and on "Move all" run in the operations
// ledger (`sandboxMoves.evacuate`), where it outlives the board. The daemon moves them one at a time, each exactly as a
// single move; here each one's share of the stream is handed to that sandbox's own move run (useSandboxMove.ts
// `followMove`), so its card says it as for any other move. The page's own sandbox goes last, and its move ends the
// stream at its handover, which the window follows from there as it does a single move's.

/** Emptying a computer as staged: from which column, to which, and its cards as they stood. */
export interface EvacuationAsk {
    readonly from: MoveEnd;
    readonly to: MoveEnd;
    readonly sandboxes: readonly PlacedSandbox[];
}

export type EvacuationPlanRead =
    | { readonly state: `reading` }
    | { readonly state: `ready`; readonly plan: SandboxEvacuatePlan }
    | { readonly state: `failed`; readonly message: string };

/** How emptying a computer ended: its summary, or the page's own sandbox handed over on its way. */
export type EvacuationOutcome =
    | { readonly kind: `done`; readonly moved: readonly string[]; readonly failed: readonly { readonly slug: string; readonly message: string }[] }
    | { readonly kind: `handover` };

export type EvacuationRun = Operation<EvacuationOutcome, NoticeModel, EvacuationProgress>;

/** Where emptying runs are kept in the operations ledger, one per computer emptied. */
const EVACUATIONS_SCOPE = `devices/evacuations`;

// ONE SANDBOX'S SHARE OF THE STREAM, handed to its move run as the lines its own stream would have carried.
interface LineQueue extends AsyncIterable<SandboxMoveLine> {
    readonly push: (line: SandboxMoveLine) => void;
    readonly end: (failure?: Error) => void;
}

const lineQueue = (): LineQueue => {
    const waiting: SandboxMoveLine[] = [];
    let ended: { readonly failure: Error | undefined } | undefined;
    let wake: (() => void) | undefined;
    const nudge = (): void => {
        wake?.();
        wake = undefined;
    };
    return {
        push: (line) => {
            if (ended === undefined) {
                waiting.push(line);
                nudge();
            }
        },
        end: (failure) => {
            ended ??= { failure };
            nudge();
        },
        async *[Symbol.asyncIterator]() {
            for (;;) {
                const next = waiting.shift();
                if (next !== undefined) {
                    yield next;
                    continue;
                }
                if (ended !== undefined) {
                    if (ended.failure !== undefined) {
                        throw ended.failure;
                    }
                    return;
                }
                await new Promise<void>((resolve) => {
                    wake = resolve;
                });
            }
        },
    };
};

const askOf = (ask: EvacuationAsk): SandboxEvacuateAsk => ({ from: ask.from.hostId, to: ask.to.hostId });

// The daemon labels each sandbox by the name its computer lists, which is often none (the slug); the board's cards carry
// the account's names, so the strip and the run say the names the cards above them do.
const namedAsOnBoard = (plan: SandboxEvacuatePlan, ask: EvacuationAsk): SandboxEvacuatePlan => ({
    ...plan,
    sandboxes: plan.sandboxes.map((sandbox) => ({ ...sandbox, label: ask.sandboxes.find((card) => card.slug === sandbox.slug)?.name ?? sandbox.label })),
});

// What the window needs of a sandbox's plan, should it be the page's own: a refused one carries no figures and is never handed over.
const handoverPlanOf = (plan: SandboxEvacuatePlan, slug: string): HandoverPlan => {
    const own = plan.sandboxes.find((sandbox) => sandbox.slug === slug)?.plan;
    return own?.ok === true ? own : { self: false, bytes: 0, offlineMs: undefined };
};

const runEvacuation = async (
    scope: SandboxScope,
    ask: EvacuationAsk,
    plan: SandboxEvacuatePlan,
    report: OperationReport<EvacuationProgress>,
    moves: ReturnType<typeof useMoveRuns>,
): Promise<EvacuationOutcome> => {
    const slot = await acquireStreamSlot(`attach`);
    let leg: LineQueue | undefined;
    let handover = false;
    let summary: Extract<EvacuationOutcome, { kind: `done` }> | undefined;
    const closeLeg = (failure?: Error): void => {
        leg?.end(failure);
        leg = undefined;
    };
    const openLeg = (slug: string, label: string): LineQueue => {
        const queue = lineQueue();
        const card = ask.sandboxes.find((sandbox) => sandbox.slug === slug);
        const move: MoveAsk = { slug, name: card?.name ?? label, running: card?.running ?? false, from: ask.from, to: ask.to };
        startMoveRun(moves, move, (legReport: OperationReport<MoveRunProgress>) =>
            followMove(scope, move, handoverPlanOf(plan, slug), () => Promise.resolve(queue), legReport, () => moves.dismiss(slug)),
        );
        return queue;
    };
    try {
        const frames = await scope.rpc.sandboxMoves.evacuate({ ...askOf(ask), slugs: goingSlugs(plan) });
        for await (const line of frames) {
            report.progress((previous) => foldEvacuationLine(previous ?? evacuationStarted(ask.from.key, plan), line));
            if (line.kind === `sandbox`) {
                closeLeg();
                leg = openLeg(line.slug, line.label);
            } else if (line.kind === `move`) {
                handover ||= line.line.kind === `progress` && line.line.step === `handover`;
                leg?.push(line.line);
            } else if (line.kind === `done`) {
                summary = { kind: `done`, moved: line.moved, failed: line.failed };
                break;
            } else {
                throw new Error(line.message);
            }
        }
    } catch (error) {
        closeLeg(error instanceof Error ? error : new Error(messageOr(error, t(`sandbox.placement.lost`))));
        if (!handover) {
            throw error;
        }
    } finally {
        closeLeg();
        slot?.();
    }
    if (summary !== undefined) {
        await queryClient.invalidateQueries({ queryKey: scope.key(`system.devices`) });
        return summary;
    }
    if (handover) {
        return { kind: `handover` };
    }
    throw new Error(t(`sandbox.placement.lost`));
};

export interface Evacuation {
    readonly staged: Ref<EvacuationAsk | undefined>;
    readonly plan: Ref<EvacuationPlanRead | undefined>;
    readonly stage: (ask: EvacuationAsk) => void;
    readonly cancel: () => void;
    /** Runs it as planned; nothing when the plan refused, did not fit, or has not answered. */
    readonly confirm: () => void;
    /** Every emptying run not yet put away, oldest first. */
    readonly runs: ComputedRef<readonly EvacuationRun[]>;
    /** The emptying of this computer, running or ended. */
    readonly runFrom: (key: string) => EvacuationRun | undefined;
    readonly dismiss: (key: string) => void;
    readonly busy: ComputedRef<boolean>;
}

export function useEvacuation(): Evacuation {
    const scope = useSandboxScope();
    const runs = useOperations<EvacuationOutcome, NoticeModel, EvacuationProgress>(EVACUATIONS_SCOPE);
    const moves = useMoveRuns();
    const staged = shallowRef<EvacuationAsk | undefined>(undefined);
    const plan = shallowRef<EvacuationPlanRead | undefined>(undefined);
    // A newer stage or a cancel outdates the plan an older one asked for.
    let asked = 0;

    const readPlan = async (ask: EvacuationAsk, mine: number): Promise<void> => {
        try {
            const answer = await scope.rpc.sandboxMoves.evacuatePlan(askOf(ask));
            if (mine === asked) {
                plan.value = { state: `ready`, plan: namedAsOnBoard(answer, ask) };
            }
        } catch (error) {
            if (mine === asked) {
                plan.value = { state: `failed`, message: messageOr(error, t(`sandbox.placement.planFailed`)) };
            }
        }
    };

    const stage = (ask: EvacuationAsk): void => {
        asked += 1;
        staged.value = ask;
        plan.value = { state: `reading` };
        void readPlan(ask, asked);
    };

    const cancel = (): void => {
        asked += 1;
        staged.value = undefined;
        plan.value = undefined;
    };

    const confirm = (): void => {
        const ask = staged.value;
        const read = plan.value;
        if (ask === undefined || read?.state !== `ready` || !read.plan.fits || !read.plan.sandboxes.some((sandbox) => sandbox.plan.ok)) {
            return;
        }
        const planned = read.plan;
        cancel();
        void runs.run(ask.from.key, {
            what: t(`sandbox.placement.evacuate.what`, { from: ask.from.name, to: ask.to.name }),
            tag: `evacuate`,
            progress: evacuationStarted(ask.from.key, planned),
            failed: (error) => ({ tone: `danger`, title: t(`sandbox.placement.evacuate.failed`, { from: ask.from.name }), detail: messageOr(error, ``) }),
            done: (outcome) =>
                outcome.kind === `done` ? t(`sandbox.placement.evacuate.ended`, { moved: outcome.moved.length, to: ask.to.name }, outcome.moved.length) : undefined,
            quietWhen: (outcome) => outcome.kind === `handover`,
            task: (report) => runEvacuation(scope, ask, planned, report, moves),
        });
    };

    return {
        staged,
        plan,
        stage,
        cancel,
        confirm,
        runs: runs.all,
        runFrom: (key) => runs.at(key),
        dismiss: (key) => runs.dismiss(key),
        busy: runs.busy,
    };
}

