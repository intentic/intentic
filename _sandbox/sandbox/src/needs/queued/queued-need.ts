import { randomUUID } from "node:crypto";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { declineNoteOf, gateCardOf, settledCardFrames } from "@intentic/sandbox-contract/policy/guardrails/gate-card";
import { isOpenNeed, type Need, type NeedAnswer } from "@intentic/sandbox-contract/schemas/needs";
import { type AskedNeed, type GateNeed, isGateNeed, type YesReach } from "@intentic/sandbox-contract/schemas/queued-need";
import type { Logger } from "pino";
import type { GateYeses } from "../../approvals/approval-decisions.js";
import type { AskOutcome } from "../../conversations/asks/ask-calls.js";
import { answerersOf } from "../../guard/answerers.js";
import { wakeWords, wordsOf } from "../../guard/ask-words.js";
import { type GateNeeds, type GateNeedsDeps, standsInFor } from "../../guard/queue/queued-asks.js";
import type { NeedKindHandler } from "../need-kinds.js";
import type { NeedsStore } from "../needs-store.js";
import type { Needs } from "../needs.js";
import { NeedRefusal } from "../../seams/gates/need-refusal.js";
import { opt } from "../../opt.js";

/* A CALL A GATE ASKED A PERSON ABOUT (schemas/queued-need.ts). The gate
   raises it itself (guard/queue/queued-asks.ts) and it waits across the turn's end and a restart. A yes meets it and wakes
   the conversation where no call was holding for it, in the gate's own words, to make exactly the same call again, whatever
   `continueWhenNeedMet` says (a conversation left asleep would never hear the yes); the call then runs once, and the need
   records that its yes was spent. What was asked, and then the yes, are pinned outside the workspace, in the approvals
   ledger (approvals/approval-decisions.ts `GateYeses`), since every turn can write the needs file (2026-12-21). A no with a
   note wakes it with the note, and the same call is refused with the no; a bare no reaches a live turn alone. No check
   meets it: only an answer does. It is taken back once its conversation is over, archived or deleted, since a yes only lets
   its agent make the call: until 2026-12-28 such a card stayed on the Asks page for good, over an Allow that did nothing.

   Who may answer: an ask drawn as a card, whoever its card admits (guard/answerers.ts), which is anybody who may answer the
   conversation's cards, a release's approvers, the bound owner alone, or, for one of the editor's own actions an agent asked
   for, the owner or someone with Full access. A call the guardrails queued, a person signed in as
   a maintainer or the owner, never a machine credential the answer route admits (an operator panel's token; an agent's or an
   extension's never reach the route), since code an agent wrote must not approve what the owner's guardrails held for them;
   a payment only the bound owner. */

export interface QueuedNeedDeps {
    // What an answer leaves in the gate's own records, and what a lasting yes keeps (conversations/asks/ask-calls.ts `askAnswered`), before
    // the call that waits or the wake hears of it.
    readonly answered: (need: Need & { readonly subject: GateNeed }, outcome: AskOutcome) => Promise<void>;
    // The bound owner, the one person who answers a payment; undefined where nobody signs in.
    readonly ownerEmail: () => Promise<string | undefined>;
    // Where what was asked and the yes to it are kept until the call spends it.
    readonly yeses: Pick<GateYeses, "asked" | "record" | "forget">;
    // Whether nothing works in the conversation any more, so nobody would make the call a yes allows.
    readonly over: (conversationId: string) => boolean;
    readonly logger: Pick<Logger, "warn">;
}

type AskNeed = Need & { readonly subject: GateNeed };

// The gates whose yes spends the owner's money: their yes carries the approval made on the platform (a wallet payment; a
// card purchase, 2026-12-21).
const spends = ({ call }: GateNeed): boolean => call?.gate === "payment" || call?.gate === "card";

// How far the yes goes past this one call: as far as the card offered it, and "allow everything" no further than once where
// the conversation's standing yes does not answer it.
const reachOf = (subject: GateNeed, answer: NeedAnswer): YesReach | undefined =>
    answer.kind !== "approve" || subject.kind !== "asked" || (answer.reach === "everything" && subject.standing !== "any") ? undefined : answer.reach;

// What a need closed without an answer says of how it ended: its call went through on the conversation's standing yes, or
// on the owner's guardrails as they had become; its turn was stopped; it no longer reads as it was asked; the agent
// asked the same thing again in other words; or its conversation was filed away.
const WENT_THROUGH = "It went through before anyone answered, since nothing holds it any more, so there is nothing left to allow.";
const STOPPED = "Its turn was stopped before anyone answered, so there is nothing left to allow.";
const CHANGED = "It changed after it was asked, so the sandbox lets nothing run on a yes to it. The agent's next try asks again.";
const REPLACED = "The agent asked again with a changed call, so its newer card took this one's place.";
const OVER = "Its conversation was archived or deleted before anyone answered, so there is nothing left to allow.";

export const queuedNeed = (deps: QueuedNeedDeps): NeedKindHandler => {
    const record = (need: AskNeed, outcome: AskOutcome): Promise<void> =>
        deps.answered(need, outcome).catch((error: Error) => deps.logger.warn({ err: error, need: need.id }, "needs: an ask's answer was not recorded"));
    const endedWithoutYes = async (need: Need, answer: "declined" | "unanswered" | undefined): Promise<void> => {
        if (isGateNeed(need) && answer !== undefined) {
            await record(need, { answer });
        }
        await deps.yeses.forget(need.id);
    };
    return {
        resolve: async () => ({
            kind: "refused",
            code: "invalid",
            message: "A call's ask is raised by the gate that holds it, never asked for: make the call itself, and it says whether it waits for a person.",
        }),
        check: async ({ conversationId }) => (deps.over(conversationId) ? { gone: OVER, withdrawn: true } : undefined),
        raised: async (need) => {
            if (isGateNeed(need)) {
                await deps.yeses.asked(need);
            }
        },
        answer: async (need, answer, by) => {
            // A payment's yes, or a card purchase's (2026-12-21), may come as a release too (NeedAnswerSchema), each carrying
            // the owner's approval of it on the platform where their editor made one; it is kept on the need for the spend it
            // releases.
            if (!isGateNeed(need) || (answer.kind !== "approve" && !(answer.kind === "release" && spends(need.subject)))) {
                return { refused: "An ask about a call is answered by allowing it, or declined." };
            }
            const reach = reachOf(need.subject, answer);
            const subject: GateNeed = { ...need.subject, ...opt("approvalId", spends(need.subject) ? answer.approvalId : undefined), ...opt("reach", reach) };
            // Pinned before the need reads met, so whoever is woken by it finds its yes; a ledger that cannot be written
            // leaves the need open, its answer refused.
            if (!(await deps.yeses.record({ ...need, subject }, by.email))) {
                return { refused: CHANGED };
            }
            await record(need, { answer: "allowed", reach, by: by.email });
            const doing = wordsOf(subject)?.doing ?? need.title;
            return {
                status: "met",
                result: subject.kind === "queued" ? `Allowed: the agent is woken to make it again exactly as it was queued (${doing}), and it runs once.` : `Allowed ${doing}.`,
                use: [],
                subject,
            };
        },
        mayAnswer: async (need, by) => {
            if (!isGateNeed(need) || by.standing === true) {
                return undefined;
            }
            const card = gateCardOf(need);
            // An agent's press on one of the editor's own actions is allowed by whoever could press it themselves, on its
            // card as on its need (manage/manage-gate.ts): the yes stands in for their bearer.
            if (by.maintainer !== true && (card === undefined || by.card !== true || need.subject.gate === "manage")) {
                return need.subject.gate === "manage"
                    ? "Only the owner, or someone with Full access, signed in, lets an agent do this."
                    : "Only the owner, or someone with Full access, signed in, answers a call the guardrails queued.";
            }
            const owner = await deps.ownerEmail();
            if (card !== undefined) {
                return answerersOf(card, owner)?.(by.email === undefined ? undefined : { email: by.email });
            }
            return !spends(need.subject) || owner === undefined || by.email?.toLowerCase() === owner.toLowerCase()
                ? undefined
                : `Only the owner (${owner}) can approve or skip a payment from this sandbox's wallet.`;
        },
        declined: (need) => endedWithoutYes(need, "declined"),
        withdrawn: (need) => endedWithoutYes(need, need.outcome === WENT_THROUGH || need.outcome === CHANGED ? undefined : "unanswered"),
        nextTurn: () => false,
        key: (subject) => (subject.kind === "queued" || subject.kind === "asked" ? subject.key : ""),
        wakeWith: (need) => {
            const words = isGateNeed(need) ? wordsOf(need.subject) : undefined;
            if (words === undefined || (need.status !== "met" && need.status !== "declined")) {
                return undefined;
            }
            return wakeWords(words, need.status === "met" ? { yes: true } : { yes: false, note: declineNoteOf(need) });
        },
    };
};

interface GateNeedsParts {
    readonly store: NeedsStore;
    readonly needs: Pick<Needs, "observe" | "withdraw" | "hold" | "answer">;
    readonly yeses: Pick<GateYeses, "spend" | "stands">;
    readonly standing: GateNeedsDeps["standing"];
    // Pushes a frame to the conversation's live turn, and to its actor.
    readonly push: (conversationId: string, event: AgentEvent) => void;
    // Draws the need's card in the conversation's live turn, unless that turn drew it.
    readonly draw: (need: Need) => void;
    readonly now?: () => number;
}

/** The needs as the gates read and write them (guard/queue/queued-asks.ts `GateNeeds`), over the needs' own store. */
export const gateNeedsOver = ({ store, needs, yeses, standing, push, draw, now = Date.now }: GateNeedsParts): GateNeeds => {
    const asks = async (which: (need: AskNeed) => boolean): Promise<readonly AskNeed[]> => (await store.all()).filter(isGateNeed).filter(which);
    const openCards = async (): Promise<readonly (Need & { readonly subject: AskedNeed })[]> =>
        (await asks(isOpenNeed)).flatMap(({ subject, ...need }) => (subject.kind === "asked" ? [{ ...need, subject }] : []));
    // Withdrawn as an agent's own need is, which wakes nobody.
    const close = (need: Need, why: string): Promise<Need> => needs.withdraw(need.id, need.conversationId, why);
    return {
        // Newest first, so the latest need for the call decides: an older one whose yes was spent never answers again.
        find: async (conversationId, key) => {
            const [need] = await asks((entry) => entry.conversationId === conversationId && entry.subject.key === key);
            if (need === undefined || !isOpenNeed(need) || (await yeses.stands(need))) {
                return need;
            }
            await close(need, CHANGED);
            return undefined;
        },
        any: async (conversationId, gate) =>
            (await asks(({ conversationId: raisedIn, status, subject }) => raisedIn === conversationId && (subject.gate ?? subject.call?.gate) === gate && subject.usedAt === undefined && status !== "cancelled" && status !== "declined")).length > 0,
        raise: (conversationId, subject, title, why) => needs.observe(conversationId, subject, title, why),
        replace: async (need) => {
            const mine = await asks(({ conversationId }) => conversationId === need.conversationId);
            if (!isGateNeed(need) || mine.some((entry) => entry.outcome === REPLACED && entry.subject.key === need.subject.key)) {
                return [];
            }
            const older = mine.slice(mine.findIndex(({ id }) => id === need.id) + 1).filter((entry) => isOpenNeed(entry) && standsInFor(need.subject, entry.subject));
            const closed: Need[] = [];
            for (const entry of older) {
                // One answered meanwhile keeps its answer.
                if ((await close(entry, REPLACED)).outcome === REPLACED) {
                    closed.push(entry);
                }
            }
            return closed;
        },
        hold: (need, ms, signal) => {
            draw(need);
            return needs.hold(need, ms, signal);
        },
        drawAnswered: (conversationId, subject) => {
            const answered: Need = { id: randomUUID(), conversationId, subject: { ...subject, reach: "everything" }, title: "", status: "met", createdAt: now(), updatedAt: now() };
            const card = gateCardOf(answered);
            for (const frame of card === undefined ? [] : [card, ...settledCardFrames(answered)]) {
                push(conversationId, frame);
            }
        },
        // The ledger decides, and only one call gets its yes; the need's `usedAt` is what the owner reads of it.
        spend: async (need) => {
            const spent = isGateNeed(need) ? await yeses.spend(need) : undefined;
            if (spent !== undefined) {
                const at = now();
                await store.update(need.id, (current) => (isGateNeed(current) ? { ...current, subject: { ...current.subject, usedAt: at }, updatedAt: at } : current));
            }
            return spent;
        },
        close: (need) => close(need, WENT_THROUGH),
        heard: async (need) => {
            await store.update(need.id, (current) => ({ ...current, told: "call" }));
        },
        note: declineNoteOf,
        say: (conversationId) => (event) => push(conversationId, event),
        restand: async (by) => {
            for (const need of await openCards()) {
                if (need.subject.standing !== "none" && (await standing(need.conversationId, need.subject.standing === "mark"))) {
                    await needs.answer(need.id, { kind: "approve", reach: "everything" }, { email: by, standing: true }).catch((error: unknown) => {
                        // Answered meanwhile, by whoever gave the standing yes on its own card among others.
                        if (!(error instanceof NeedRefusal)) {
                            throw error;
                        }
                    });
                }
            }
        },
        letGo: async (conversationId) => {
            for (const need of await openCards()) {
                if (need.conversationId === conversationId) {
                    await close(need, STOPPED);
                }
            }
        },
    };
};
