import { mkdir } from "node:fs/promises";
import { errorMessage } from "@intentic/base/errors";
import { type AgentTurn, profileOf } from "@intentic/sandbox-contract/schemas/agent";
import type { Loop, LoopDocument, LoopIteration, LoopRecord, LoopState } from "@intentic/sandbox-contract/schemas/loops";
import { notResumedDetail, type RestartResume } from "../agent/run/turn/recovery/restart-resume-policy.js";
import type { UsageFrame } from "../agent/run/turn/turn-usage.js";
import type { ConversationActors } from "../conversations/actor/conversation-actors.js";
import { expectTurn, type Holding, type Holdings } from "../conversations/actor/conversation-holdings.js";
import type { Services } from "../composition.js";
import { briefForIteration, loopDirIn } from "./loop-brief.js";
import { treeDigest } from "./loop-progress.js";
import { type IterationOutcome, runIteration } from "./loop-round.js";
import { evaluateStop, type StopVerdict } from "./loop-stop.js";
import { opt, present } from "../opt.js";

// Runs a conversation's turn, checks whether the goal is met, and reruns it if not. Daemon-side so a loop survives a
// closed browser; drives an ordinary AgentTurn so it gets the same fleet card, worktree, and cost ledger a composer's
// turn does. Stops (checked each iteration, in order) on: user stop, spend ceiling, stall limit, or iteration budget.

// A conversation's running loop, held under its own id; a dispose presses the loop's Stop, so no loop drives a
// conversation that is gone.
const LOOPS: Holding<{ readonly abort: AbortController }> = { name: "loops", dropped: (loop) => loop.abort.abort(DISPOSED) };
// The reason a dispose's Stop carries, which also keeps the stopped loop's last word off a card nobody has.
const DISPOSED = "disposed";

export const loopRunning = (conversations: Pick<ConversationActors, "holdings">, conversationId: string): boolean =>
    conversations.holdings(LOOPS).has(conversationId);

// Stops a loop after its current iteration finishes; not a turn abort, so in-flight work is kept (use /agent/stop to
// abandon it too). One waiting for its stopped turn to go again has nothing in flight: it stops at once, and that turn
// stays stopped. Returns false when nothing was looping.
export const stopLoop = (conversations: Pick<ConversationActors, "holdings">, conversationId: string): boolean => {
    const live = conversations.holdings(LOOPS).get(conversationId);
    live?.abort.abort();
    return live !== undefined;
};

// Stops the conversation's loop whichever way it stands: one still waiting for the turn that asked for it has no pump
// yet, so its record is closed and it never starts. False when nothing was looping.
export const endLoop = async (services: Pick<Services, "conversations" | "loops">, conversationId: string): Promise<boolean> => {
    if (stopLoop(services.conversations, conversationId)) {
        return true;
    }
    const record = await services.loops.get(conversationId);
    if (record?.state !== "running") {
        return false;
    }
    await services.loops.settle(conversationId, "stopped", Date.now());
    publish(services, record, "stopped", record.iterations.length);
    return true;
};

// Lets go of this loop's entry, and only this loop's: one a dispose already took may have been replaced by another.
const release = (loops: Holdings<{ readonly abort: AbortController }>, conversationId: string, abort: AbortController): void => {
    if (loops.get(conversationId)?.abort === abort) {
        loops.drop(conversationId);
    }
};

/**
 * Marks each next round of a conversation's loop on its way from the round before it ending: between the two the loop reads
 * the tree and runs its checks, minutes of them on some, and the card read finished, or failed, for the length of it at
 * every round. Not once the loop's Stop was pressed (`goesOn`), nor for a round its wall holds, whose card says what it
 * waits for. Answers what ends the watch, once nothing runs another round; where another is still to be begun by somebody
 * else, the mark stands `forMs` longer, and that round's begin takes it.
 */
export const roundsMarked = (
    conversations: Pick<ConversationActors, "observe" | "holdings" | "state" | "queued" | "archived" | "send">,
    conversationId: string,
    why = "loop",
    goesOn: () => boolean = () => conversations.holdings(LOOPS).get(conversationId)?.abort.signal.aborted !== true,
): ((forMs?: number) => void) => {
    let marked: (() => void) | undefined;
    const unobserve = conversations.observe((id, event, before, after) => {
        const ended = id === conversationId && event.kind === "settle" && before.phase.kind === "running";
        if (!ended || after.resume.held?.fired === false || !goesOn()) {
            return;
        }
        const earlier = marked;
        marked = expectTurn(conversations, id, why);
        earlier?.();
    });
    return (forMs = 0) => {
        unobserve();
        if (forMs > 0) {
            setTimeout(() => marked?.(), forMs).unref();
        } else {
            marked?.();
        }
    };
};

// Tree an iteration works in: an isolated loop's own checkout, or the workspace itself. Also what the stall detector
// digests, so the two never disagree on which tree is in play.
const treeOf = (services: Services, loop: Loop): string =>
    loop.isolated ? services.agentWorktrees.conversationDir(loop.conversationId) : services.workspace.root;

// Publishes loop state to every fleet card; called at each iteration boundary and once more at the end, since nothing
// else broadcasts after the last one. `stop` is the loop's own, when it has one.
const publish = (services: Pick<Services, "conversations">, loop: Loop, state: LoopState, iteration: number, stop?: AbortSignal): void => {
    if (stop?.reason === DISPOSED) {
        return;
    }
    services.conversations.send(loop.conversationId, {
        kind: "loop-shown",
        loop: { state, iteration, maxIterations: loop.maxIterations, goal: loop.goal },
    });
};

// One round's row as the ledger keeps it. Turn failure outranks the check's verdict unless the check says done: a refused
// turn writes nothing, so the check's "no output file" is a symptom, not the cause.
const iterationRow = (n: number, judged: { readonly done: boolean; readonly changed: boolean }, outcome: IterationOutcome, verdict: StopVerdict): LoopIteration => ({
    n,
    at: Date.now(),
    outcome: judged.done ? "done" : outcome.failure !== undefined ? "error" : "continue",
    changed: judged.changed,
    ...opt("detail", judged.done ? verdict.detail : (outcome.failure ?? verdict.detail)),
    ...opt("costUsd", outcome.usage?.costUsd),
    ...opt("remaining", verdict.document?.remaining),
    ...opt("sessionId", outcome.sessionId),
});

// How a loop ended, returned directly rather than re-read from the store (this is the one moment everything is already
// in hand). A route may ignore it; a workflow step is built entirely from it.
export interface LoopSettlement {
    readonly state: LoopState;
    readonly detail?: string;
    readonly iterations: number;
    // Last iteration's closing assistant text; the entire output of a `none` loop when no document was asked for.
    readonly report: string;
    // Total cost summed from every iteration's usage; returned directly so a caller need not re-read the manifest.
    readonly costUsd: number;
    // Last valid document read, kept even on an `exhausted` loop rather than left blank.
    readonly document?: LoopDocument;
}

// A spend ceiling cannot hold on a runtime that reports tokens but no cost (Codex, Cursor): counting its missing price
// as $0 would let the loop spend past the ceiling unseen, so such a turn ends the loop, saying why. A turn with no usage
// at all spent nothing a ceiling could count.
const unpricedEnding = (record: LoopRecord, usage: UsageFrame | undefined): { readonly state: LoopState; readonly detail: string } | undefined =>
    record.maxSpendUsd === undefined || usage === undefined || usage.costUsd !== undefined
        ? undefined
        : {
              state: "unpriced",
              detail: `This runtime reports no cost, so the $${record.maxSpendUsd.toFixed(2)} spend ceiling cannot be held. Use a runtime that reports cost, or remove the ceiling.`,
          };

// The unchanged rounds a record already ends on. A loop the daemon died under carries its streak on: one with a stall
// limit of 3 and 2 idle rounds behind it has one round left, not three.
const trailingStalls = (iterations: readonly LoopIteration[]): number => iterations.length - 1 - iterations.findLastIndex((entry) => entry.changed);

const stalledEnding = (stalls: number, failure: string | undefined) => ({
    state: "stalled" as const,
    // Says so when the stall was every turn being refused, not a wedged agent; otherwise "N iterations changed nothing"
    // would hide that the provider never ran.
    detail:
        failure === undefined
            ? `${stalls} iterations in a row changed nothing in the tree.`
            : `${stalls} iterations in a row changed nothing, the last one failed: ${failure}`,
});

// Drives one loop to completion; never rejects, since a failed loop has its own error state and every caller would just
// convert a rejection back into one.
export const runLoop = async (services: Services, record: LoopRecord): Promise<LoopSettlement> => {
    const { conversationId } = record;
    const loops = services.conversations.holdings(LOOPS);
    if (loops.has(conversationId)) {
        return { state: "error", detail: "This agent is already looping.", iterations: record.iterations.length, report: "", costUsd: 0 };
    }
    const abort = new AbortController();
    loops.hold(conversationId, conversationId, { abort });
    const unmarked = roundsMarked(services.conversations, conversationId);
    const tree = treeOf(services, record);
    // Creates the loop directory upfront so a `fresh` iteration isn't wasting its first move on mkdir.
    await mkdir(loopDirIn(services.workspace.root, conversationId), { recursive: true }).catch((error: unknown) =>
        services.logger.warn({ err: error, conversationId }, "loop: its directory could not be made ahead of the first iteration"),
    );

    let iteration = record.iterations.length;
    let spentUsd = record.iterations.reduce((total, entry) => total + (entry.costUsd ?? 0), 0);
    // Rebuilt off the record, so a resumed loop neither forgets its idle rounds nor gets a fresh allowance of them. The
    // round a restart cut is in neither: it never recorded, and what it spent the daemon never heard (its usage frame
    // comes at the turn's end), so it runs again as the same round.
    let stalls = trailingStalls(record.iterations);
    // `continue` mode carries on in the conversation's own session where the runtime its job routes to minted it, which the door
    // decides once that routing is known (routing.ts sessionFor); `fresh` never does. The session the last iteration reported is
    // kept only for a conversation not on record, which the door takes at its word.
    const continuing = record.context === "continue";
    let sessionId: string | undefined;
    // Kept across iterations: an exhausted loop's last iteration is often the one that produced the least.
    let report = "";
    let document: LoopDocument | undefined;
    // The round before the next one, whose ending goes into its brief; a resumed loop's from its record.
    let previous: LoopIteration | undefined = record.iterations.at(-1);
    let ended: { readonly state: LoopState; readonly detail?: string } | undefined;
    try {
        while (ended === undefined) {
            if (abort.signal.aborted) {
                ended = { state: "stopped" };
                break;
            }
            if (iteration >= record.maxIterations) {
                ended = { state: "exhausted", detail: `Ran ${iteration} iterations without meeting the goal.` };
                break;
            }
            // Only a resumed record can already be past it: a fresh loop's streak is checked as each round records.
            if (stalls >= record.stallLimit) {
                ended = stalledEnding(stalls, undefined);
                break;
            }
            if (record.maxSpendUsd !== undefined && spentUsd >= record.maxSpendUsd) {
                ended = { state: "overspent", detail: `Spent $${spentUsd.toFixed(2)} of the $${record.maxSpendUsd.toFixed(2)} ceiling.` };
                break;
            }
            iteration += 1;
            publish(services, record, "running", iteration, abort.signal);
            const before = await treeDigest(tree);
            const turn: AgentTurn & { conversationId: string } = {
                prompt: briefForIteration(record, iteration, previous),
                conversationId,
                // The loop's own pick of runtime, role and placement, the same for every round.
                ...profileOf(record),
                // Marks that nobody is at a composer for this turn (AgentTurn.unattended): changes model defaults and
                // skips interactive prompt decorations.
                unattended: true,
                runRole: `loop-iteration`,
                ...present({ sessionId, worktreeBase: record.worktreeBase, autoLand: record.autoLand }),
            };
            const outcome = await runIteration(services, turn, continuing, abort.signal);
            if (outcome === "archived") {
                ended = { state: "stopped", detail: "The conversation was archived, so the loop stopped." };
                break;
            }
            report = outcome.report;
            if (continuing) {
                sessionId = outcome.sessionId ?? sessionId;
            }
            const changed = before !== (await treeDigest(tree));
            stalls = changed ? 0 : stalls + 1;
            ended = unpricedEnding(record, outcome.usage);
            spentUsd += outcome.usage?.costUsd ?? 0;
            // Runs even after an errored iteration: a turn can fail on its closing frame after already meeting the
            // goal, and skipping the check here would redo finished work.
            const verdict = await evaluateStop(services, record, {
                iteration,
                cwd: tree,
                report: outcome.report,
                signal: abort.signal,
            });
            document = verdict.document ?? document;
            // With no output and no checks, evaluateStop always answers done, unable to tell a refused turn from a real
            // one; `verified` gates that, so an unverified turn's own failure is the real verdict.
            const verified = record.output.kind !== "none" || record.checks.length > 0;
            const refused = !verified && outcome.failure !== undefined;
            const done = verdict.done && !refused;
            const entry = iterationRow(iteration, { done, changed }, outcome, verdict);
            await services.loops.recordIteration(conversationId, entry);
            previous = entry;
            if (done) {
                ended = { state: "done", ...opt("detail", verdict.detail) };
                break;
            }
            if (refused) {
                ended = { state: "error", detail: outcome.failure };
                break;
            }
            // Checked after recording the iteration, so the history shows the unchanged runs that earned this verdict.
            if (stalls >= record.stallLimit) {
                ended = stalledEnding(stalls, outcome.failure);
            }
        }
    } catch (error) {
        // Only the loop's own machinery lands here (a failed digest, a store write), never an iteration's own failure.
        ended = { state: "error", detail: errorMessage(error) };
        services.logger.error({ err: error, conversationId }, "loop failed");
    } finally {
        // Must run on every path: a leaked entry here blocks this conversation from ever looping again.
        release(loops, conversationId, abort);
    }
    const settled = ended ?? { state: "error" as const, detail: "loop ended without a verdict" };
    await services.loops
        .settle(conversationId, settled.state, Date.now(), settled.detail)
        .catch((error: unknown) => services.logger.warn({ err: error, conversationId }, "loop: settle failed"));
    publish(services, record, settled.state, iteration, abort.signal);
    // After the loop's own last word, so its card comes to rest with the two together.
    unmarked();
    return {
        state: settled.state,
        iterations: iteration,
        report,
        costUsd: spentUsd,
        ...present({ detail: settled.detail, document }),
    };
};

// How many boot resumes a run the daemon drives gets before it is abandoned instead: loops and workflows alike.
const RESUME_MAX = 2;

// Resumes every run still marked running that nothing drives (the ledger is the journal: `running` means no settle
// landed), counting each resume; past RESUME_MAX it is abandoned, so a run that reliably kills the daemon ends. When
// this boot resumes nothing (autoResumeOnRestart off, or a restart storm: agent/run/turn/recovery/restart-resume-policy.ts),
// each is settled stopped instead, saying why, uncounted: like a cut turn, it stays on the record rather than coming back.
export const resumeCapped = async <R extends { readonly resumed: number }>(
    candidates: readonly R[],
    policy: RestartResume,
    run: {
        readonly count: (candidate: R) => Promise<R | undefined>;
        readonly abandon: (counted: R) => Promise<void>;
        readonly restart: (counted: R) => void;
        readonly stop: (candidate: R, detail: string) => Promise<void>;
    },
): Promise<void> => {
    if (!policy.resume) {
        const detail = notResumedDetail(policy);
        for (const candidate of candidates) {
            await run.stop(candidate, detail);
        }
        return;
    }
    for (const candidate of candidates) {
        const counted = await run.count(candidate);
        if (counted === undefined) {
            continue;
        }
        if (counted.resumed > RESUME_MAX) {
            await run.abandon(counted);
        } else {
            run.restart(counted);
        }
    }
};

export const resumeLoops = async (
    services: Services,
    policy: RestartResume,
    candidates: readonly LoopRecord[],
): Promise<void> => {
    const stranded = candidates.filter((record) => !loopRunning(services.conversations, record.conversationId));
    await resumeCapped(stranded, policy, {
        count: (record) => services.loops.countResume(record.conversationId),
        stop: async (record, detail) => {
            await services.loops.settle(record.conversationId, "stopped", Date.now(), detail);
            publish(services, record, "stopped", record.iterations.length);
            services.logger.info({ conversationId: record.conversationId, detail }, "loop: settled stopped, this boot resumes nothing");
        },
        abandon: async (record) => {
            await services.loops.settle(record.conversationId, "error", Date.now(), `Abandoned after the daemon died under this loop ${record.resumed} times.`);
            publish(services, record, "error", record.iterations.length);
            services.logger.warn({ conversationId: record.conversationId }, "loop: abandoned after repeated daemon deaths");
        },
        restart: (record) => void runLoop(services, record),
    });
};
