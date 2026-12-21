import { cardAuditEvent } from "../../wallet/cards/card-audit.js";
import type { QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { Services } from "../../composition.js";
import { turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import { type HoldDeps, holdDepsOf } from "../../guard/held-asks.js";
import type { HeldCards } from "../../guard/held-cards.js";
import type { QueueDeps } from "../../guard/queue/queued-asks.js";
import { grantsStanding, supervisorIn } from "../../roles/standing-answer.js";
import { walletActor, walletAuditEvent } from "../../wallet/wallet-audit.js";

// Where the gates that queue (guard/queue/queued-asks.ts) find the needs, the conversation's standing yes and the log,
// over the finished services: every seam reads them when a call comes, never when this is built.

/** A gate's queue: the needs' own (Services.queuedNeeds), and the standing yes the card registry reads (roles/standing-answer.ts). */
export const queueDepsOf = (whole: () => Pick<Services, "queuedNeeds" | "conversationGrants" | "agents" | "logger">): QueueDeps => {
    const standing = grantsStanding(
        () => whole().conversationGrants,
        supervisorIn((id) => whole().agents.entry(id)),
        (cause) => whole().logger.warn({ err: cause }, "conversation grants: a standing answer could not be read, so a queued call waits for the owner"),
    );
    return {
        needs: () => whole().queuedNeeds,
        standing: (conversationId, hardRule) =>
            standing.allowed(conversationId, hardRule).catch((cause: unknown) => {
                standing.failed(cause);
                return false;
            }),
        log: (fields, message) => whole().logger.info(fields, message),
    };
};

/** Where a gate holds a call it does not run now: a card its call stopped waiting on, with the turn's close; a call the guardrails queue, on a need. */
export const gateHoldOf = (
    whole: () => Pick<Services, "queuedNeeds" | "conversationGrants" | "agents" | "logger">,
    heldCards: Pick<HeldCards, "add">,
    conversations: Parameters<typeof turnRunOf>[0],
): HoldDeps => holdDepsOf(heldCards, (conversationId) => turnRunOf(conversations, conversationId), queueDepsOf(whole));

/**
 * What the owner's answer to a queued call leaves in its gate's records: beside the safety log's row for a device
 * command (its outcome stays `queued`), and a declined payment in the wallet's ledger and on the audit trail, as a
 * skipped card was.
 */
export const queuedAnswered = async (
    services: Pick<Services, "safetyLog" | "walletLedger" | "audit" | "cardStore">,
    subject: QueuedNeed,
    answer: "allowed" | "declined",
    why: string | undefined,
    conversationId?: string,
): Promise<void> => {
    if (subject.loggedAt !== undefined) {
        await services.safetyLog.answered(subject.loggedAt, answer, "queued");
    }
    const { call } = subject;
    if (call.gate === "payment" && answer === "declined") {
        const payment = { url: call.url, host: call.host, payTo: call.payTo, network: call.network, amountUsd: call.amountUsd, auto: false, why, conversationId };
        await services.walletLedger.record(payment, "declined");
        services.audit.record(
            walletAuditEvent("declined", walletActor(conversationId), { host: call.host, network: call.network, amountUsd: call.amountUsd, payTo: call.payTo, approval: "need" }),
        );
    }
    if (call.gate === "card" && answer === "declined") {
        const { gate: _gate, amountMinor, ...purchase } = call;
        await services.cardStore.record({ ...purchase, amountMinor, why, conversationId }, "declined");
        services.audit.record(
            cardAuditEvent("declined", walletActor(conversationId), {
                merchantHost: call.merchantHost,
                rail: call.rail,
                amount: call.amount,
                currency: call.currency,
                approval: "need",
            }),
        );
    }
};
