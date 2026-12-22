import {
    type PermissionStatus,
    REQUEST_FIELDS,
    type RequestField,
    type TranscriptPlan,
    type TranscriptQuestion,
    type TranscriptRequests,
    type TranscriptRow,
} from "../events/transcript.js";
import { isNeedId } from "../schemas/needs.js";
import type { AgentReply } from "../schemas/providers/plan-limits.js";
import { startedChildCard } from "../events/child-run.js";

// How a reply settles the card it answers: one rule used both by the fold and by a chat freezing its own card
// optimistically before the frame returns. No reply (turn stopped or died) reads as cancelled for every card; a reply
// of the wrong kind cannot settle a card of another, since requestId is what matches them.
type Cards = { -readonly [K in RequestField]?: TranscriptRow[K] };

// A permission card's ending, from the reply that released it: each kind of yes keeps its own word.
const permissionStatusOf = (reply: AgentReply | undefined): PermissionStatus => {
    if (reply?.kind !== "permission") {
        return "cancelled";
    }
    switch (reply.decision) {
        case "deny":
            return "denied";
        case "once":
            return "allowed";
        default:
            return reply.decision;
    }
};

const settledPlan = (plan: TranscriptPlan, reply: AgentReply | undefined): TranscriptPlan => {
    const settled: TranscriptPlan = { ...plan, status: reply?.kind !== "plan" ? "cancelled" : reply.approve ? "approved" : "rejected" };
    // Approved for an owner who was away rather than by a person, which the frozen card says.
    if (reply?.kind === "plan" && reply.night !== undefined) {
        settled.night = reply.night;
    }
    return settled;
};

const settledQuestion = (question: TranscriptQuestion, reply: AgentReply | undefined): TranscriptQuestion => {
    if (reply?.kind !== "question") {
        return { ...question, status: "cancelled" };
    }
    const settled: TranscriptQuestion = { ...question, status: reply.cancelled === true ? "cancelled" : "answered" };
    if (reply.answers !== undefined) {
        settled.answers = reply.answers;
    }
    if (reply.attachments !== undefined) {
        settled.attachments = reply.attachments;
    }
    // How it was answered for an owner who was away, so the frozen card says the sandbox chose and not the reader.
    if (reply.night !== undefined) {
        settled.night = reply.night;
    }
    return settled;
};

export const settledRequests = (cards: TranscriptRequests, reply: AgentReply | undefined): TranscriptRequests => {
    const out: Cards = {};
    const { plan, question, permission, browserHelp, terminalHelp, capabilityOffer, paymentOffer, cardOffer, credentialOffer, pageAsk } = cards;
    if (plan !== undefined) {
        out.plan = settledPlan(plan, reply);
    }
    if (question !== undefined) {
        out.question = settledQuestion(question, reply);
    }
    if (permission !== undefined) {
        out.permission = {
            ...startedChildCard(permission, reply),
            status: permissionStatusOf(reply),
        };
    }
    if (browserHelp !== undefined) {
        out.browserHelp = { ...browserHelp, status: reply?.kind !== "browser_help" ? "cancelled" : reply.helped ? "helped" : "declined" };
    }
    if (terminalHelp !== undefined) {
        out.terminalHelp = { ...terminalHelp, status: reply?.kind !== "terminal_help" ? "cancelled" : reply.helped ? "helped" : "declined" };
    }
    // A yes settles the decision, not the ask: the card moves to connecting until capability_outcome resolves it.
    if (capabilityOffer !== undefined) {
        out.capabilityOffer = {
            ...capabilityOffer,
            status: reply?.kind !== "capability_offer" ? "cancelled" : reply.connect ? "connecting" : "skipped",
        };
    }
    // A yes settles the decision; whether the money moved is the payment_receipt frame's to say.
    if (paymentOffer !== undefined) {
        out.paymentOffer = { ...paymentOffer, status: reply?.kind !== "payment_offer" ? "cancelled" : reply.approve ? "approved" : "skipped" };
    }
    // A yes settles the decision; whether a card was made is the card_receipt frame's to say.
    if (cardOffer !== undefined) {
        out.cardOffer = { ...cardOffer, status: reply?.kind !== "card_offer" ? "cancelled" : reply.approve ? "approved" : "skipped" };
    }
    // A yes settles the decision; who decided is the credential_receipt frame's, since only the daemon knows.
    if (credentialOffer !== undefined) {
        out.credentialOffer = {
            ...credentialOffer,
            status: reply?.kind !== "credential_offer" ? "cancelled" : reply.approve ? "approved" : "skipped",
        };
    }
    // The page's answer rides the card, as the agent was handed it; a dismissal keeps none.
    if (pageAsk !== undefined) {
        const answered = reply?.kind === "page_ask" && reply.cancelled !== true;
        out.pageAsk = {
            ...pageAsk,
            status: answered ? "answered" : "cancelled",
            ...(answered && reply.value !== undefined ? { value: reply.value } : {}),
        };
    }
    return out;
};

// Freezes every still-pending card as cancelled: the turn ended (stopped, died, failed) before anyone decided. A gate's
// card is its need's (policy/guardrails/gate-card.ts), which no turn's end answers, so it stays up until the need is settled. Returns
// the same object when nothing was pending, so a caller can tell a changed row from an unchanged one.
export const cancelledRequests = (cards: TranscriptRequests): TranscriptRequests => {
    const out: Cards = {};
    let changed = false;
    for (const field of REQUEST_FIELDS) {
        const card = cards[field];
        if (card === undefined) {
            continue;
        }
        if (card.status === "pending" && !isNeedId(card.requestId)) {
            changed = true;
            (out as Record<RequestField, unknown>)[field] = { ...card, status: "cancelled" };
        } else {
            (out as Record<RequestField, unknown>)[field] = card;
        }
    }
    return changed ? out : cards;
};
