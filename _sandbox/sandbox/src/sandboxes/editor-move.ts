import { errorMessage } from "@intentic/base/errors";
import type { SandboxMoveAsk, SandboxMoveLine, SandboxMovePlanAnswer, SandboxMoveStart } from "@intentic/sandbox-contract/schemas/devices";
import { z } from "zod";
import { opt } from "../opt.js";
import {
    busyRefusal,
    isRefusal,
    keepsCopy,
    type MoveGateDeps,
    type MoveRefusal,
    movesWarm,
    newMoveId,
    planMove,
    type ResolvedMove,
    resolveMove,
    selfRelayRefusal,
    warmBetween,
} from "./move-gate.js";
import { type MoveProgress, movedSentence, runMove } from "./move-run.js";

/* THE EDITOR'S MOVE (2026-12-09, sandboxMoves.plan / sandboxMoves.start): a person pressing "Move it" on the Devices
placement board or a sandbox's "Move to…". Their press is the consent, so no card is raised; everything else is the
CLI's gate (move-gate.ts) and run (move-run.ts), refused in the same sentences. Two things are its own:

- It may move the sandbox serving the page. The move then goes direct or not at all (the relay runs in this daemon,
  which stops with the sandbox), and the stream says `handover` (side `daemon`) the moment the source says `stopping`:
  after that this daemon is going down, and the page waits for the sandbox to come back on the other computer.
- The move runs to its end whether or not the page still reads it: a closed tab never abandons a copy halfway. */

// THE OFFLINE ESTIMATE the board shows before the press: the stop-to-start window, not the whole move (a target's image
// pull and overlay build happen while the sandbox still runs). Conservative on purpose: a page that says two minutes and
// takes one is fine, the other way round is not.
// - Cold (either computer lacks `sandbox-move-warm`): every byte crosses with the sandbox stopped. 25 MB/s is a pace the
//   sealed tar stream holds on a home LAN or a VPN between two homes (a gigabit LAN does three or four times that,
//   Wi-Fi and a WAN less), plus the stop, the start and its tunnel.
// - Warm: only what changed since the copy made while it ran crosses stopped; half a minute covers a busy workspace.
const COLD_BYTES_PER_SECOND = 25_000_000;
const WARM_CHANGES_MS = 30_000;
// Stopping the container, starting it on the target, its daemon's boot and its tunnel registering.
const STOP_AND_START_MS = 90_000;

export const offlineEstimateMs = (bytes: number, warm: boolean): number =>
    (warm ? WARM_CHANGES_MS : Math.ceil((bytes / COLD_BYTES_PER_SECOND) * 1000)) + STOP_AND_START_MS;

const refusedAnswer = (refused: MoveRefusal): SandboxMovePlanAnswer => ({ ok: false, message: refused.message, ...opt("fix", refused.fix) });

/** What a move would be, read before anything stops: the gate's refusal, or the source's plan with what the daemon
 * knows of the pair. */
export const planEditorMove = async (deps: MoveGateDeps, ask: SandboxMoveAsk): Promise<SandboxMovePlanAnswer> => {
    const resolved = await resolveMove(deps, { name: ask.slug, to: ask.to }, "allow");
    if (isRefusal(resolved)) {
        return refusedAnswer(resolved);
    }
    const { route, box, source, target, self } = resolved;
    if (self && deps.ledger.relayed(route)) {
        return refusedAnswer(selfRelayRefusal(route, true));
    }
    const planned = await planMove(deps, route, newMoveId(deps));
    if (isRefusal(planned)) {
        return refusedAnswer(planned);
    }
    const warm = warmBetween(source, target);
    const { bytes } = planned.plan;
    return {
        ok: true,
        slug: route.slug,
        label: route.label,
        from: { hostId: source.hostId, name: source.label },
        to: { hostId: target.hostId, name: target.label },
        bytes,
        running: planned.plan.running ?? box.running,
        warm,
        base: keepsCopy(target, route.slug),
        self,
        offlineMs: offlineEstimateMs(bytes, warm),
    };
};

// The fields of a step a page reads, each dropped when a newer ic says it in another shape rather than failing the line.
const StepFieldsSchema = z.object({
    text: z.string().trim().min(1).optional().catch(undefined),
    done: z.number().nonnegative().optional().catch(undefined),
    total: z.number().nonnegative().optional().catch(undefined),
    reason: z.string().trim().min(1).optional().catch(undefined),
});

/** One progress line as the page reads it: the step and the fields the contract names, never anything else a step
 * carries (the private steps never reach here: move-run.ts drops them). */
const moveLineOf = (progress: MoveProgress): SandboxMoveLine => {
    const { side } = progress;
    if (!("step" in progress)) {
        return { kind: "progress", side, text: progress.text };
    }
    const fields = StepFieldsSchema.parse(progress);
    return {
        kind: "progress",
        side,
        step: progress.step,
        ...opt("text", fields.text),
        ...opt("done", fields.done),
        ...opt("total", fields.total),
        ...opt("reason", fields.reason),
    };
};

export const HANDOVER: SandboxMoveLine = { kind: "progress", side: "daemon", step: "handover" };

type Linked = ResolvedMove["source"];

// Which of the two cannot hold the stop until idle, named, since that is the computer whose agent to update.
const idleIgnored = (ends: readonly Linked[]): string =>
    `${ends
        .filter((end) => !movesWarm(end))
        .map((end) => end.hostId)
        .join(" and ")} cannot copy a sandbox while it runs yet (its agent or ic predates warm moves), so "wait until idle" is ignored: ` +
    "the sandbox stops as soon as the copy starts and is offline for the whole of it.";

// A background run's lines as a stream: the run goes on to its end whether or not anyone still reads, and the stream
// ends when it does. A run that throws ends in an `error` line, never a broken stream. Shared by every editor stream
// whose run must outlive the page (a move, emptying a computer, a backup onto a drive: evacuate.ts, sandbox-backups.ts).
export async function* backgroundLines<T>(
    run: (push: (line: T) => void) => Promise<void>,
    failed: (message: string) => T,
): AsyncGenerator<T> {
    const queued: T[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    const nudge = (): void => {
        const pending = wake;
        wake = undefined;
        pending?.();
    };
    const push = (line: T): void => {
        queued.push(line);
        nudge();
    };
    void run(push)
        .catch((error: Error) => push(failed(errorMessage(error))))
        .finally(() => {
            ended = true;
            nudge();
        });
    for (;;) {
        const next = queued.shift();
        if (next !== undefined) {
            yield next;
            continue;
        }
        if (ended) {
            return;
        }
        await new Promise<void>((resolve) => {
            wake = resolve;
        });
    }
}

/** The move itself: the gate's refusal as one `error` line, else each side's progress, then one `result` or `error`; a
 * move of this sandbox ends after `handover` with neither. One move per sandbox: a second press while one runs is
 * refused. */
export const startEditorMove = (deps: MoveGateDeps, input: SandboxMoveStart): AsyncGenerator<SandboxMoveLine> =>
    backgroundLines<SandboxMoveLine>(async (push) => {
        const resolved = await resolveMove(deps, { name: input.slug, to: input.to }, "allow");
        if (isRefusal(resolved)) {
            push({ kind: "error", message: resolved.message });
            return;
        }
        const { route, source, target, self } = resolved;
        const held = deps.ledger.claim(route);
        if ("busy" in held) {
            push({ kind: "error", message: busyRefusal(held.busy).message });
            return;
        }
        try {
            if (self && deps.ledger.relayed(route)) {
                push({ kind: "error", message: selfRelayRefusal(route, true).message });
                return;
            }
            const id = newMoveId(deps);
            const planned = await planMove(deps, route, id);
            if (isRefusal(planned)) {
                push({ kind: "error", message: planned.message });
                return;
            }
            const warm = warmBetween(source, target);
            if (input.whenIdle === true && !warm) {
                push({ kind: "progress", side: "daemon", text: idleIgnored([source, target]) });
            }
            let handedOver = false;
            const outcome = await runMove(
                deps,
                route,
                { id, plan: planned.plan, manager: input.manager, whenIdle: warm && input.whenIdle === true, direct: self },
                (progress) => {
                    // Before the stop, not after: once the source stops this sandbox, nothing here says another word.
                    if (self && !handedOver && progress.side === "source" && "step" in progress && progress.step === "stopping") {
                        handedOver = true;
                        push(HANDOVER);
                    }
                    push(moveLineOf(progress));
                },
            );
            push(isRefusal(outcome) ? { kind: "error", message: outcome.message } : { kind: "result", message: movedSentence(outcome), to: route.target });
        } finally {
            held.release();
        }
    }, (message) => ({ kind: "error", message }));
