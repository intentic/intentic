import type { Need, NeedSubject, QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { Logger } from "pino";
import type { QueuedNeeds } from "../../guard/queue/queued-asks.js";
import { callWords, queuedWake } from "../../guard/queue/queued-words.js";
import type { NeedKindHandler } from "../need-kinds.js";
import type { NeedsStore } from "../needs-store.js";
import { declineNoteOf, type Needs } from "../needs.js";
import { opt } from "../../opt.js";

/* A CALL THE OWNER'S GUARDRAILS QUEUED (schemas/queued-need.ts, docs/architecture/guardrails.md "How a gate queues"):
   a device command, a secret's send, an outward action or a payment that answered `queue`. The gate raises it itself
   (guard/queue/queued-asks.ts) and the call answers at once; the need waits for the owner across the turn's end and a
   restart. Their yes meets it and wakes the conversation, in the gate's own words, to make exactly the same call again,
   whatever `continueWhenNeedMet` says (a conversation left asleep would never hear the yes); the call then runs once,
   and the need records that its yes was spent. A no with a note wakes it with the note, and the same call is refused
   with the no; a bare no reaches a live turn alone. No check meets it: only an answer does.

   Who may answer: a person signed in as a maintainer or the owner, never a machine credential the answer route admits
   (an operator panel's token; an agent's or an extension's never reach the route), since code an agent wrote must not
   approve what the owner's guardrails held for them. A payment only the bound owner answers, as its card did. */

export interface QueuedNeedDeps {
    // What the owner's answer leaves in the gate's own records: the safety log's row for a device command, the wallet
    // ledger's for a declined payment. `why` is the need's, the agent's case where the call carried one; `conversationId`
    // the conversation that asked.
    readonly answered: (subject: QueuedNeed, answer: "allowed" | "declined", why: string | undefined, conversationId: string) => Promise<void>;
    // The bound owner, the one person who answers a payment; undefined where nobody signs in.
    readonly ownerEmail: () => Promise<string | undefined>;
    readonly logger: Pick<Logger, "warn">;
}

const subjectOf = (need: Need): QueuedNeed | undefined => (need.subject.kind === "queued" ? need.subject : undefined);

// The gates whose yes spends the owner's money: only the owner answers them, and their yes carries the approval made on
// the platform (a wallet payment; a card purchase, 2026-12-21).
const spends = (gate: QueuedNeed["call"]["gate"] | undefined): boolean => gate === "payment" || gate === "card";

export const queuedNeed = (deps: QueuedNeedDeps): NeedKindHandler => {
    const record = async (need: Need, answer: "allowed" | "declined"): Promise<void> => {
        const subject = subjectOf(need);
        if (subject !== undefined) {
            await deps.answered(subject, answer, need.why, need.conversationId).catch((error: Error) => deps.logger.warn({ err: error, need: need.id }, "needs: a queued call's answer was not recorded"));
        }
    };
    return {
        resolve: async () => ({
            kind: "refused",
            code: "invalid",
            message: "A queued call is raised by the gate that queued it, never asked for: make the call itself, and it says whether it waits for the owner.",
        }),
        check: async () => undefined,
        answer: async (need, answer) => {
            const subject = subjectOf(need);
            // A payment's yes, or a card purchase's (2026-12-21), may come as a release too (NeedAnswerSchema), each
            // carrying the owner's approval of it on the platform where their editor made one; it is kept on the need for
            // the spend it releases.
            const yes = answer.kind === "approve" || (answer.kind === "release" && spends(subject?.call.gate));
            if (subject === undefined || !yes) {
                return { refused: "A queued call is answered by allowing it, or declined." };
            }
            await record(need, "allowed");
            const approvalId = spends(subject.call.gate) && (answer.kind === "approve" || answer.kind === "release") ? answer.approvalId : undefined;
            return {
                status: "met",
                result: `Allowed: the agent is woken to make it again exactly as it was queued (${callWords(subject.call).doing}), and it runs once.`,
                use: [],
                ...opt("subject", approvalId === undefined ? undefined : { ...subject, approvalId }),
            };
        },
        mayAnswer: async (need, by) => {
            if (by.maintainer !== true) {
                return "Only the owner, or someone with Full access, signed in, answers a call the guardrails queued.";
            }
            if (!spends(subjectOf(need)?.call.gate)) {
                return undefined;
            }
            const owner = await deps.ownerEmail();
            return owner === undefined || by.email?.toLowerCase() === owner.toLowerCase() ? undefined : `Only the owner (${owner}) can approve or skip a payment from this sandbox's wallet.`;
        },
        declined: (need) => record(need, "declined"),
        nextTurn: () => false,
        key: (subject: NeedSubject) => (subject.kind === "queued" ? subject.key : ""),
        wakeWith: (need) => {
            const subject = subjectOf(need);
            if (subject === undefined || (need.status !== "met" && need.status !== "declined")) {
                return undefined;
            }
            const words = callWords(subject.call);
            return need.status === "met" ? queuedWake(words, { decision: "approved" }) : queuedWake(words, { decision: "declined", note: declineNoteOf(need) });
        },
    };
};

// What a need closed by a standing yes says of how it ended: its call went through before anyone answered.
const RAN_STANDING = "It went through on this conversation's standing yes before anyone answered, so there is nothing left to allow.";

/** The needs as a gate's queue reads and writes them (guard/queue/queued-asks.ts `QueuedNeeds`), over the needs' own store. */
export const queuedNeedsOver = (store: NeedsStore, needs: Pick<Needs, "observe" | "withdraw">, now: () => number = Date.now): QueuedNeeds => ({
    // Newest first, so the latest need for the call decides: an older one whose yes was spent never answers again.
    find: async (conversationId, key) => (await store.all()).find((need) => need.conversationId === conversationId && need.subject.kind === "queued" && need.subject.key === key),
    raise: (conversationId, subject, title, why) => needs.observe(conversationId, subject, title, why),
    spend: async (id) => {
        let spent = false;
        await store.update(id, (need) => {
            if (need.status !== "met" || need.subject.kind !== "queued" || need.subject.usedAt !== undefined) {
                return need;
            }
            spent = true;
            const at = now();
            return { ...need, subject: { ...need.subject, usedAt: at }, updatedAt: at };
        });
        return spent;
    },
    // Withdrawn as an agent's own need is, which tells nobody: the call it asked about has already run.
    close: (need) => needs.withdraw(need.id, need.conversationId, RAN_STANDING),
    note: declineNoteOf,
});
