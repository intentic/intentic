import type { AgentEvent } from "../../events/agent-events.js";
import { REQUEST_FIELDS, type TranscriptRequests, type TranscriptRow } from "../../events/transcript.js";
import { isNeedId, type Need, type NeedAnswer } from "../../schemas/needs.js";
import type { GateCard } from "../../schemas/queued-need.js";
import type { AgentReply } from "../../schemas/providers/plan-limits.js";
import { foldTurn } from "../../text/transcript-fold.js";
import { settledRequests } from "../request-status.js";

/* THE CARD A GATE'S ASK IS DRAWN AS (schemas/queued-need.ts `AskedNeedSchema`). The need is the record; the card is how a transcript
   shows it and how it is answered beside it: its `requestId` is the need's id, a reply to it is the need's answer, and how
   the need ended is how the card reads. Every editor and phone has drawn and answered these cards since before a gate's ask
   was a need, so they need to know nothing of it. */

// How a person's note on a decline is kept in the need's outcome, and read back.
export const DECLINE_NOTE = "They said: ";

/** The person's note on a declined need, where they gave one. Pure. */
export const declineNoteOf = (need: Pick<Need, "status" | "outcome">): string | undefined =>
    need.status === "declined" && need.outcome?.startsWith(DECLINE_NOTE) === true ? need.outcome.slice(DECLINE_NOTE.length) : undefined;

/** The card an ask is drawn as; undefined for every other need. Pure. */
export const gateCardOf = (need: Pick<Need, "id" | "subject">): GateCard | undefined =>
    need.subject.kind === "asked" ? { ...need.subject.card, requestId: need.id } : undefined;

type ReplyOf<K extends AgentReply["kind"]> = Extract<AgentReply, { kind: K }>;

// A question's yes is its first option's exact label coming back, never a truthy answer; anything else typed is a no's note.
const picksOf = (reply: ReplyOf<"question">): readonly string[] => Object.values(reply.answers ?? {}).flat();
const labelsOf = (card: Extract<GateCard, { kind: "question" }>): readonly string[] => card.questions.flatMap((question) => question.options.map((option) => option.label));

const decline = (said: string | undefined): NeedAnswer => {
    const note = said?.trim().slice(0, 500);
    return { kind: "decline", ...(note === undefined || note === "" ? {} : { note }) };
};

const permissionAnswer = ({ decision, keep, feedback }: ReplyOf<"permission">): NeedAnswer => {
    if (decision === "deny") {
        return decline(feedback);
    }
    const reach = decision === "always" && keep === true ? "keep" : decision;
    return reach === "once" ? { kind: "approve" } : { kind: "approve", reach };
};

const questionAnswer = (card: GateCard, reply: ReplyOf<"question">): NeedAnswer | undefined => {
    if (card.kind !== "question") {
        return undefined;
    }
    const labels = labelsOf(card);
    const picks = picksOf(reply);
    return picks.includes(labels[0] ?? "") ? { kind: "approve" } : decline(picks.filter((pick) => !labels.includes(pick)).join(" "));
};

/** What a reply to the card answers its need; undefined for a reply to a card of another kind. Pure. */
export const needAnswerOf = (card: GateCard, reply: AgentReply): NeedAnswer | undefined => {
    if (reply.kind !== card.kind) {
        return undefined;
    }
    switch (reply.kind) {
        case "permission":
            return permissionAnswer(reply);
        case "question":
            return questionAnswer(card, reply);
        case "payment_offer":
        case "card_offer":
            return reply.approve ? { kind: "approve", ...(reply.approvalId === undefined ? {} : { approvalId: reply.approvalId }) } : decline(undefined);
        case "credential_offer":
            return reply.approve ? { kind: "approve" } : decline(undefined);
        default:
            return undefined;
    }
};

// A permission card's reply as it would have been given: how far the yes went, or the no and its note.
const permissionReply = (need: Need, requestId: string): AgentReply => {
    if (need.status !== "met") {
        const feedback = declineNoteOf(need);
        return { kind: "permission", requestId, decision: "deny", ...(feedback === undefined ? {} : { feedback }) };
    }
    const reach = need.subject.kind === "asked" ? need.subject.reach : undefined;
    return reach === "keep" ? { kind: "permission", requestId, decision: "always", keep: true } : { kind: "permission", requestId, decision: reach ?? "once" };
};

// The reply that ended the need, as its card takes it; undefined where nobody's answer did.
const replyTo = (card: GateCard, need: Need): AgentReply | undefined => {
    if (need.status !== "met" && need.status !== "declined") {
        return undefined;
    }
    const approve = need.status === "met";
    const { requestId } = card;
    if (card.kind === "permission") {
        return permissionReply(need, requestId);
    }
    if (card.kind === "question") {
        const pick = approve ? labelsOf(card)[0] : (declineNoteOf(need) ?? labelsOf(card)[1]);
        return { kind: "question", requestId, answers: Object.fromEntries(card.questions.map(({ question }) => [question, [pick ?? ""]])) };
    }
    return { kind: card.kind, requestId, approve };
};

/** The frames that settle the need's card as the need ended: nothing while it is open. Pure. */
export const settledCardFrames = (need: Need): readonly AgentEvent[] => {
    const card = gateCardOf(need);
    if (card === undefined || need.status === "open" || need.status === "working") {
        return [];
    }
    const reply = replyTo(card, need);
    const { requestId } = card;
    const settled: AgentEvent = { kind: "resolved", requestId, ...(reply === undefined ? {} : { reply }) };
    // A release says who gave it, since the point of a named approver is a decision with a person behind it.
    return card.kind !== "credential_offer" || reply === undefined
        ? [settled]
        : [settled, { kind: "credential_receipt", requestId, outcome: need.status === "met" ? "released" : "refused", ...(need.answeredBy === undefined ? {} : { approvedBy: need.answeredBy }) }];
};

/** The need's card as a transcript row reads it now; undefined for a need drawn as no card. Pure. */
export const gateRowOf = (need: Need): TranscriptRow | undefined => {
    const card = gateCardOf(need);
    return card === undefined ? undefined : foldTurn([], [card, ...settledCardFrames(need)])[0];
};

/** The need behind the card a row still shows waiting, by its id; undefined for a row that waits on no gate. Pure. */
export const gateAskOn = (row: TranscriptRequests): string | undefined =>
    REQUEST_FIELDS.map((field) => row[field]).find((card) => card?.status === "pending" && isNeedId(card.requestId))?.requestId;

/** A recorded row whose card a need stands behind, as the need stands now: undefined, its need is gone and nobody answered it. Pure. */
export const withGateNeed = (row: TranscriptRow, need: Need | undefined): TranscriptRow => {
    const now = need === undefined ? undefined : gateRowOf(need);
    const { role: _role, text: _text, ...cards } = now ?? { role: "assistant", text: "", ...settledRequests(row, undefined) };
    return { ...row, ...cards };
};
