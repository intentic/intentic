import { childReportPrompt, type ChildReportFields, type ReviewKind } from "@intentic/sandbox-contract/events/agent-words";
import type { FreshKind, TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { Logger } from "pino";
import { parentOfActor } from "../../auth/principal.js";
import { deliverWake, type WakeDoors } from "../../seams/wake-delivery.js";
import { bookedRerunWords } from "../../conversations/land/child-lands.js";
import { familyEnded } from "./family/family-cancel.js";
import { settledChildVerification } from "./child-verification.js";
import { subagentEndingReported, subagentEndingReporter } from "./subagents.js";
import { noteQueuedReport, queuedChildReportId } from "./waiting/queued-reports.js";
import type { DomainEventMap } from "../../seams/domain-events.js";
import type { ConversationActors, ConversationObserver } from "../../conversations/actor/conversation-actors.js";
import type { ConversationState } from "../../conversations/actor/conversation-state.js";
import { expectWords, liveRunOf } from "../../conversations/actor/conversation-holdings.js";
import { haltOf } from "../../conversations/actor/conversation-halt.js";
import { signInRerunOf } from "./paused-children.js";
import { opt } from "../../opt.js";

// A child's settled turn reaches its parent one way: a parked `wait` took it, or it is delivered like any wake, queued
// behind a parent busy with a turn that cannot take it.

export interface ChildReportDeps {
    readonly doors: WakeDoors;
    readonly logger: Logger;
    // Where the child's roster record, its verification ledger and a report still queued for its parent are held, and
    // where a report on its way marks its parent (owedReports).
    readonly conversations: Pick<ConversationActors, "holdings" | "send" | "state" | "queued" | "archived">;
    // A child's entry names its parent in `startedBy`; `fresh` marks a session a person opened on another conversation's
    // work (`of`), which a review or test pass reports to and a person's own ask does not.
    readonly entryOf: (conversationId: string) =>
        | {
              readonly startedBy?: string | undefined;
              readonly title?: string | undefined;
              readonly fresh?: { readonly of: string; readonly kind: FreshKind } | undefined;
          }
        | undefined;
    // What the parent runs as now, which the report's turn continues.
    readonly profileOf: (conversationId: string) => TurnProfile | undefined;
    // The ending a parent reads for a child whose runtime was killed under it; undefined for a failure of its own.
    readonly killNote: (childId: string, failure: string) => Promise<string | undefined>;
    // Where the child's work went, in the parent's words (child-lands.ts childLandingWords).
    readonly landingOf: (childId: string) => string | undefined;
    // Whether a clash holds its work off the parent's checkout (child-lands.ts clashesWithParent).
    readonly clashes?: (childId: string) => boolean;
    // The runner the child's turn ran on, undefined for this sandbox (agents-store.ts worktreeOf).
    readonly machineOf?: (childId: string) => string | undefined;
    // Whether the child is moving itself onto a fallback (children.ts childMovingOn): the move says its own words.
    readonly movingOn?: (childId: string) => boolean;
    // For a child spawned with a result schema, what the turn that ended with this closing message handed back
    // (child-records.ts childTurnResult); undefined for one spawned without, and for a turn that did not finish and had
    // handed in nothing by then.
    readonly resultOf?: (childId: string, closing: string, finished: boolean) => ChildReportFields["result"];
    // Whether the child is a workflow run's worker (children.ts isWorker), whose endings its run reads instead.
    readonly worker?: (childId: string) => boolean;
    // The mark each report on its way holds on its parent, given back as the report goes (owedReports).
    readonly owed?: Pick<OwedReports, "given">;
}

// Characters of the child's answer a report carries, from the head where the answer is; the rest stays in its chat.
const REPORT_CHARS = 4_000;

const reportText = (settled: DomainEventMap["run.settled"], killed: string | undefined): string => {
    const answer =
        settled.closing.length <= REPORT_CHARS
            ? settled.closing
            : `${settled.closing.slice(0, REPORT_CHARS)}… (cut here: wait(target: "${settled.conversationId}") returns its whole report)`;
    const ending = killed ?? (settled.failure === undefined ? undefined : `The turn failed: ${settled.failure}`);
    // A re-run the sandbox booked for itself leads, ahead of the failure, or the parent sends the task again or hands it
    // on before it reads that far.
    const rerun =
        settled.rerun === undefined || killed !== undefined
            ? undefined
            : `Paused, not finished. ${bookedRerunWords(settled.rerun, settled.conversationId)}`;
    return [...(rerun === undefined ? [] : [rerun]), answer, ...(ending === undefined ? [] : [ending])].filter((part) => part !== "").join("\n\n");
};

interface ReportTarget {
    readonly parent: string;
    readonly review?: ReviewKind;
    // Somebody other than the parent started the turn, and the parent hears of it for the clash alone.
    readonly uninvited?: true;
}

// What stands for the child's own answer in such a report: it answered whoever wrote to it, not its parent.
const uninvitedText = (child: string): string =>
    `You did not start this turn: a person or another conversation wrote to it (\`agents show ${child}\` has what was said). You hear of it because its work now clashes with yours.`;

// The parent a child's turn reports to, by who the child is and who asked for the turn: nobody when somebody else started
// it, unless its work was then held off the parent's checkout by a clash, which only the parent can settle (2026-12-25: a
// message from another conversation woke a finished child, its land clashed again, its chat said the parent was told, and
// nobody had told it). Nobody either when the child moves itself onto a fallback or is a workflow's worker, or the parent is gone. A
// review or test pass a person opened on another conversation's work reports to that work's conversation whoever started
// its turn, the person in its own chat above all: they opened it so the work could land, which its origin fixes for. A
// person's own ask on that work stays theirs and reports to nobody.
const reportsTo = (deps: ChildReportDeps, childId: string, actor: string | undefined): ReportTarget | undefined => {
    const entry = deps.entryOf(childId);
    if (deps.movingOn?.(childId) === true || deps.worker?.(childId) === true) {
        return undefined;
    }
    if (entry?.fresh !== undefined) {
        const { of, kind } = entry.fresh;
        return kind === "ask" || deps.entryOf(of) === undefined ? undefined : { parent: of, review: kind };
    }
    const parent = parentOfActor(entry?.startedBy);
    if (parent === undefined || deps.entryOf(parent) === undefined) {
        return undefined;
    }
    if (actor === undefined || parentOfActor(actor) === parent) {
        return { parent };
    }
    return deps.clashes?.(childId) === true ? { parent, uninvited: true } : undefined;
};

// The same, and nobody either once a wait already took the ending.
const parentToTell = (
    deps: ChildReportDeps,
    settled: DomainEventMap["run.settled"],
): (ReportTarget & { readonly profile: TurnProfile; readonly title: string | undefined }) | undefined => {
    const target = reportsTo(deps, settled.conversationId, settled.actor);
    if (target === undefined || subagentEndingReported(deps.conversations, settled.conversationId)) {
        return undefined;
    }
    // A turn that failed or was stopped landed nothing: the clash on the record is an earlier turn's, told then.
    if (target.uninvited === true && (settled.failure !== undefined || settled.stopped === true)) {
        return undefined;
    }
    const profile = deps.profileOf(target.parent);
    return profile === undefined ? undefined : { ...target, profile, title: deps.entryOf(settled.conversationId)?.title };
};

const owedKey = (child: string, run: string): string => `${child}\u0000${run}`;

/** A child's report on its way, marked on its parent from the child's settle until the report is said (conversation-holdings.ts). */
export interface OwedReports {
    readonly observer: ConversationObserver;
    // The report about this run of this child went where it went, or nowhere.
    readonly given: (child: string, run: string) => void;
}

/**
 * The child's ending reaches the roster at its settle, and its report reaches the parent only once the run has written
 * its record and `run.settled` has composed and admitted it: for that whole hand-off a parent at rest read as one
 * nothing will wake, and a child's failure or clash beside it as the reader's (agent-lanes.ts callsOwner), its card
 * flying into Attention and back. Told at the settle itself, before its broadcast goes out, so the parent is marked in
 * the very roster that first shows the child's ending.
 */
export const owedReports = (deps: ChildReportDeps): OwedReports => {
    // Who asked for each conversation's turn now running, as its begin was granted (BeginTurn.startedBy), and the
    // release of each report marked on a parent.
    const asked = new Map<string, string | undefined>();
    const owed = new Map<string, () => void>();
    const settled = (conversationId: string, before: ConversationState): void => {
        const actor = asked.get(conversationId);
        asked.delete(conversationId);
        const run = before.journal?.run;
        const parent = run === undefined ? undefined : reportsTo(deps, conversationId, actor)?.parent;
        if (run !== undefined && parent !== undefined && !familyEnded(deps.conversations, parent, Date.now())) {
            owed.set(owedKey(conversationId, run), expectWords(deps.conversations, parent, "child-report", "sandbox", conversationId));
        }
    };
    return {
        observer: (conversationId, event, before, after) => {
            if (event.kind === "begin" && before.phase.kind !== "running" && after.phase.kind === "running") {
                asked.set(conversationId, event.turn.startedBy);
            } else if (event.kind === "settle" && before.phase.kind === "running") {
                settled(conversationId, before);
            }
        },
        given: (child, run) => {
            const key = owedKey(child, run);
            owed.get(key)?.();
            owed.delete(key);
        },
    };
};

/** Never throws: it runs off a turn's ending. */
export const reportChildTurn = async (deps: ChildReportDeps, ended: DomainEventMap["run.settled"]): Promise<void> => {
    // A refused sign-in the sandbox renews and re-runs by itself reads as the pause it is (paused-children.ts).
    const settled = ended.failure !== undefined && ended.rerun === undefined ? { ...ended, ...opt("rerun", signInRerunOf(deps.conversations, ended.conversationId)) } : ended;
    try {
        const target = parentToTell(deps, settled);
        if (target === undefined) {
            return;
        }
        // Stopped because a conversation above its parent left the board: said to the parent, it would only wake it into a
        // turn of its own (family-cancel.ts).
        if (familyEnded(deps.conversations, target.parent, Date.now())) {
            deps.logger.info(
                { child: settled.conversationId, parent: target.parent },
                "child report: its family was just cancelled, it stays in the child's own chat",
            );
            return;
        }
        // Stopped by a cancel (conversations/actor/conversation-halt.ts): news for a parent at work, said into its turn, but a parent at rest did not
        // ask for it (an agent above it cancelled its child) and a turn of its own would only start the work again.
        if (haltOf(deps.conversations, settled.conversationId) !== undefined && liveRunOf(deps.conversations, target.parent) === undefined) {
            deps.logger.info({ child: settled.conversationId, parent: target.parent }, "child report: a cancel stopped it and its parent is at rest, it stays in the child's own chat");
            return;
        }
        // Taken before anything is awaited: the record this ending is about, whichever arrives first of it and this.
        const reported = subagentEndingReporter(deps.conversations, settled.conversationId);
        const prompt = childReportPrompt({
            child: settled.conversationId,
            title: target.title,
            failed: settled.failure !== undefined,
            stopped: settled.stopped === true,
            report:
                target.uninvited === true
                    ? uninvitedText(settled.conversationId)
                    : reportText(settled, settled.failure === undefined ? undefined : await deps.killNote(settled.conversationId, settled.failure)),
            verification: await settledChildVerification(deps.conversations, settled.conversationId),
            landing: deps.landingOf(settled.conversationId),
            machine: deps.machineOf?.(settled.conversationId),
            review: target.review,
            result: deps.resultOf?.(settled.conversationId, settled.closing, settled.failure === undefined && settled.stopped !== true),
        });
        // Asked again after the awaits above: a wait of the parent's may have taken this ending meanwhile.
        if (subagentEndingReported(deps.conversations, settled.conversationId)) {
            return;
        }
        const messageId = queuedChildReportId(settled.conversationId);
        const receipt = await deliverWake(deps.doors, {
            conversationId: target.parent,
            prompt,
            voice: "sandbox",
            profile: target.profile,
            messageId,
        });
        if ("invalid" in receipt) {
            deps.logger.error(
                { child: settled.conversationId, parent: target.parent, report: prompt, invalid: receipt.invalid },
                "child report: its parent could not take it, it stays in the child's own chat",
            );
            return;
        }
        if ("why" in receipt) {
            deps.logger.info(
                { child: settled.conversationId, parent: target.parent, why: receipt.why },
                "child report: its parent took nothing, it stays in the child's own chat",
            );
            return;
        }
        // Said into its turn, or a turn of its own: the parent has it, and `wait` must not hand it over again. One still
        // queued behind a turn that takes no words is not read yet, so a wait meanwhile may still return it, and then
        // takes it out of the queue (queued-reports.ts) rather than letting it arrive a second time.
        if (receipt.delivered === "queued") {
            noteQueuedReport(deps.conversations, settled.conversationId, { parent: target.parent, messageId });
        } else {
            reported();
        }
        deps.logger.info({ child: settled.conversationId, parent: target.parent, delivered: receipt.delivered }, "child report: delivered");
    } catch (error) {
        deps.logger.warn({ err: error, child: settled.conversationId }, "child report: could not be delivered");
    } finally {
        // Said, queued or started (whose run holds a mark of its own until it begins), or going nowhere.
        deps.owed?.given(settled.conversationId, settled.run);
    }
};
