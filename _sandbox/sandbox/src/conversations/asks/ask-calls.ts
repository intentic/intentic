import { oneLine } from "@intentic/base/one-line";
import type { Need, NeedAnswer } from "@intentic/sandbox-contract/schemas/needs";
import type { AskedNeed, GateNeed, YesReach } from "@intentic/sandbox-contract/schemas/queued-need";
import type { Services } from "../../composition.js";
import { liveRequestRun } from "../actor/card-deps.js";
import type { AskDeps } from "../../guard/ask-person.js";
import type { GateNeedsDeps } from "../../guard/queue/queued-asks.js";
import { grantsStanding, supervisorIn } from "../../roles/standing-answer.js";
import { addGuardHosts } from "../../secrets/guards/host-guards.js";
import { cardAuditEvent } from "../../wallet/cards/card-audit.js";
import { walletActor, walletAuditEvent } from "../../wallet/wallet-audit.js";

// Where the gates that ask a person (guard/ask-person.ts) find the needs, the conversation's live turn, its standing yes and
// the log, and what an answer leaves behind, over the finished services: every seam reads them when a call comes, never when
// this is built.

/** The conversation's standing yes, as the card registry reads it (roles/standing-answer.ts); one that cannot be read answers no. */
export const standingOver = (whole: () => Pick<Services, "grants" | "agents" | "logger">): GateNeedsDeps["standing"] => {
    const standing = grantsStanding(
        () => whole().grants,
        supervisorIn((id) => whole().agents.entry(id)),
        (cause) => whole().logger.warn({ err: cause }, "grants: a standing answer could not be read, so a call waits for a person"),
    );
    return (conversationId, hardRule) =>
        standing.allowed(conversationId, hardRule).catch((cause: unknown) => {
            standing.failed(cause);
            return false;
        });
};

export type AskServices = Pick<Services, "gateNeeds" | "grants" | "agents" | "logger" | "conversations">;

/** How a gate asks a person (guard/ask-person.ts). */
export const askDepsOf = (whole: () => AskServices): AskDeps => ({
    liveRun: (conversationId) => liveRequestRun(whole().conversations)(conversationId),
    needs: () => whole().gateNeeds,
    standing: standingOver(whole),
    log: (fields, message) => whole().logger.info(fields, message),
});

/** The tools a conversation stopped being asked about. A ledger that cannot be read or written asks again, as it would with none. */
export const toolGrantsOf = ({ grants, logger }: AskServices, conversationId: string) => ({
    allowed: async (what: string): Promise<boolean> => (await grants.find({ kind: "tool", conversationId, what })) !== undefined,
    allow: async (what: string, by: string | undefined): Promise<void> =>
        void (await grants
            .give({ kind: "tool", conversationId, what, by })
            .catch((error: unknown) => logger.warn({ err: error, conversationId }, "grants: a tool's yes was not kept, so its next call asks again"))),
});

/** How an ask came out, for the records its gate keeps. */
export interface AskOutcome {
    readonly answer: "allowed" | "declined" | "unanswered";
    readonly reach?: YesReach | undefined;
    // The verified e-mail of whoever answered.
    readonly by?: string | undefined;
}

type KeepServices = Pick<Services, "safetyLog" | "grants" | "secretHostGuards" | "hostGuards" | "auth" | "ownerEmail" | "logger">;

type SecretKeeps = Extract<NonNullable<AskedNeed["keeps"]>, { readonly keeps: "secret-send" }>;

const secretKept = async (services: KeepServices, { secrets, hosts }: SecretKeeps, { reach, by }: AskOutcome, conversationId: string): Promise<void> => {
    if (reach === "always") {
        for (const what of secrets) {
            await services.grants.give({ kind: "secret", conversationId, what, by });
        }
        return;
    }
    if (reach !== "keep" || hosts === undefined) {
        return;
    }
    // "Always allow <secret> to <host>": the hosts go on each secret's list, for any conversation. Adding a host loosens
    // a guard, which is the owner's alone (secret-hosts.routes.ts), so anyone else's pick of it keeps nothing.
    const owner = services.auth === undefined ? undefined : await services.ownerEmail();
    if (owner === undefined || by?.toLowerCase() === owner.toLowerCase()) {
        await addGuardHosts(services.secretHostGuards, services.hostGuards, secrets, hosts);
    }
};

// What a lasting yes leaves behind (contract schemas/queued-need.ts `AskKeeps`), before the call goes, so the very next one
// reads it.
const kept = async (services: KeepServices, keeps: NonNullable<AskedNeed["keeps"]>, outcome: AskOutcome, conversationId: string | undefined): Promise<void> => {
    const { reach, by } = outcome;
    if (keeps.keeps === "policy-line") {
        // As the judge reads it and the list shows it: one line of prose, whatever the model wrapped it in.
        const what = oneLine(keeps.line);
        return reach === "always" && what !== "" ? void (await services.grants.give({ kind: "command-policy", what, by })) : undefined;
    }
    if (conversationId === undefined) {
        return;
    }
    switch (keeps.keeps) {
        case "installs":
            return reach === "always" ? void (await services.grants.give({ kind: "install", conversationId, what: "", by })) : undefined;
        case "gateway-rule":
            // "Allow requests like this" and "allow everything" both leave the pass.
            return reach === "always" || reach === "everything"
                ? void (await services.grants.give({ kind: "rule", conversationId, what: keeps.rule, capability: keeps.capability, said: keeps.said, by }))
                : undefined;
        case "secret-send":
            return secretKept(services, keeps, outcome, conversationId);
    }
};

/** How a card drawn in a turn's own stream came out, `answer` being undefined where nobody's came. */
export const outcomeOf = (answer: NeedAnswer | undefined, by: string | undefined): AskOutcome =>
    answer === undefined ? { answer: "unanswered" } : answer.kind === "approve" ? { answer: "allowed", reach: answer.reach, by } : { answer: "declined" };

/**
 * What an answer leaves beside the safety log's row for a command (a queued one's outcome stays `queued`), and what a
 * lasting yes keeps. The call's own yes stands whatever could not be written, so a failure is said and the call goes.
 */
export const permissionAnswered = async (
    services: KeepServices,
    { kind, loggedAt, keeps }: Pick<AskedNeed, "loggedAt" | "keeps"> & { readonly kind?: GateNeed["kind"] },
    outcome: AskOutcome,
    conversationId: string | undefined,
): Promise<void> => {
    if (loggedAt !== undefined) {
        const became = kind === "queued" ? "queued" : outcome.answer === "allowed" ? "allowed" : "refused";
        await services.safetyLog
            .answered(loggedAt, outcome.answer, became)
            .catch((error: unknown) => services.logger.warn({ err: error, conversationId }, "safety log: a person's answer was not recorded"));
    }
    if (keeps !== undefined && outcome.answer === "allowed") {
        await kept(services, keeps, outcome, conversationId).catch((error: unknown) =>
            services.logger.warn({ err: error, conversationId, keeps }, "a lasting yes given on a card was not kept, so the next such call asks again"),
        );
    }
};

/**
 * What a person's answer to an ask leaves in its gate's records and keeps, whether or not its call still waits: the above; the
 * conversation's standing yes; a release held for the conversation; and a payment or a purchase nobody approved, in the
 * wallet's ledger and, declined, on the audit trail.
 */
export const askAnswered = async (
    services: KeepServices & Pick<Services, "walletLedger" | "audit" | "cardStore" | "cards">,
    { subject, why, conversationId }: Pick<Need, "why" | "conversationId"> & { readonly subject: GateNeed },
    outcome: AskOutcome,
): Promise<void> => {
    await permissionAnswered(services, subject, outcome, conversationId);
    const { call } = subject;
    const card = subject.kind === "asked" ? subject.card : undefined;
    const { answer, by } = outcome;
    if (answer === "allowed") {
        if (outcome.reach === "everything") {
            await services.grants.give({ kind: "everything", conversationId, what: "", by });
            await services.cards.restand(by);
        }
        if (card?.kind === "credential_offer" && card.offer.scope === "conversation" && by !== undefined) {
            await services.grants
                .give({ kind: "release", conversationId, what: card.offer.subject, by })
                .catch((error: unknown) => services.logger.warn({ err: error, conversationId }, "grants: a release was not kept, so the next use asks again"));
        }
        return;
    }
    const approval = card === undefined ? "need" : "card";
    if (call?.gate === "payment") {
        const { url, host, payTo, network, amountUsd } = call;
        await services.walletLedger.record({ url, host, payTo, network, amountUsd, auto: false, why, conversationId }, answer);
        if (answer === "declined") {
            services.audit.record(walletAuditEvent("declined", walletActor(conversationId), { host, network, amountUsd, payTo, approval }));
        }
    }
    if (call?.gate === "card") {
        const { gate: _gate, ...purchase } = call;
        await services.cardStore.record({ ...purchase, why, conversationId }, answer);
        if (answer === "declined") {
            const { merchantHost, rail, amount, currency } = call;
            services.audit.record(cardAuditEvent("declined", walletActor(conversationId), { merchantHost, rail, amount, currency, approval }));
        }
    }
};
