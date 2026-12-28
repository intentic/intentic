import type { Need, NeedKind, NeedRaised } from "@intentic/sandbox-contract/schemas/needs";
import type { Logger } from "pino";
import type { GuardrailsService } from "../guardrails/guardrails-service.js";
import type { Answerer, Met, NeedKinds } from "./need-kinds.js";
import type { NeedsStore } from "./needs-store.js";
import type { NeedsDeps } from "./needs.js";
import { conversationTaintSource, conversationTainted } from "../guard/turn-taint.js";

/* A NEED THE OWNER'S GUARDRAILS SAY YES TO.

   2026-12-02: the owner's sandbox kept stopping overnight on cards nobody answered. Under Comfort an agent's proposal (a
   tool for the image, an automation, a rule for an AGENTS.md) is still raised and drawn like any need, so the board and
   the record show it, and then carried out exactly as a person's Approve would be: the same kind's `answer`, the same
   ledger, undone the same way (the Environment card, the Automations page, the file's own history). The record says the
   guardrails gave the yes (`byGuardrails`, the outcome's opening words), and the raising call hears the outcome as its
   answer. */

// The needs `capabilities.proposals` may answer: what an agent proposes adding to how the sandbox works. Of every other kind
// `sandbox.manage` answers the ones its kind calls routine (need-kinds.ts `routine`), and the rest stay a person's: a new
// connection, a secret, a grant and a release each hand over reach or a credential, and some are steps only a person can do.
const PROPOSAL_KINDS: ReadonlySet<NeedKind> = new Set(["environment", "automation", "instruction"]);

// Which use case answers a need, if any does.
const useCaseOf = (need: Pick<Need, "subject">, routine: boolean): "capabilities.proposals" | "sandbox.manage" | undefined =>
    PROPOSAL_KINDS.has(need.subject.kind) ? "capabilities.proposals" : routine ? "sandbox.manage" : undefined;

/**
 * Whether the owner's guardrails say yes to this need without a card: a proposal under `capabilities.proposals`, or one its
 * kind calls routine under `sandbox.manage`, and not from a turn that took in outside content (guard/turn-taint.ts), neither the one asking now nor any that asked for it
 * before (`outside`, stamped as it asked). Each outlives its turn (a build step run as root, work run
 * unattended later, words every later conversation is told), so one planted by a fetched page or a stranger's message
 * would persist past it; such a turn's proposal waits on its card as under Secure, which holds no turn: the asking call
 * answers at once, open, and the turn carries on. (2026-12-02) Read live alone, the same proposal asked again from a
 * turn that took in nothing was approved without a card.
 */
export const approvesUnasked = (guardrails: Pick<GuardrailsService, "rule">, need: Pick<Need, "subject" | "outside">, tainted: boolean, routine = false): boolean => {
    const useCase = useCaseOf(need, routine);
    return useCase !== undefined && !tainted && need.outside === undefined && guardrails.rule(useCase).rule === "allow";
};

/**
 * The guardrails' seams of the needs service as the daemon wires them (needs-slice.ts), over the live turn's taint bit.
 * `operates`: everyone the conversation acts for has Full access. A routine need is one of them managing the sandbox, so
 * an agent working for anybody below that puts it to someone who has it.
 */
export const guardrailsNeedSeams = (
    guardrails: () => Pick<GuardrailsService, "rule">,
    operates: (conversationId: string) => Promise<boolean>,
): Required<Pick<NeedsDeps, "approvesUnasked" | "outsideOf">> => ({
    approvesUnasked: async (need, routine) =>
        approvesUnasked(guardrails(), need, conversationTainted(need.conversationId), routine) &&
        (PROPOSAL_KINDS.has(need.subject.kind) || (await operates(need.conversationId))),
    outsideOf: conversationTaintSource,
});

// Who a yes without a card is recorded as, and the words its outcome leads with.
const GUARDRAILS: Answerer = { email: undefined, guardrails: true };
export const UNASKED = "Approved by the owner's guardrails, without a card";

// What the lifecycle lends this: its own settling and telling, so a yes here ends a need the way a person's does.
export interface UnaskedDeps {
    readonly kinds: NeedKinds;
    readonly store: NeedsStore;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now: () => number;
    // Runs the kind's work with the need kept out of every check pass meanwhile (needs.ts openNeedsPasses).
    readonly holdOut: <T>(id: string, work: () => Promise<T>) => Promise<T>;
    readonly publish: (conversationId: string) => Promise<void>;
    readonly checkOpen: () => Promise<void>;
    readonly settle: (id: string, status: "met" | "declined", outcome: string, by: Answerer, met?: Met) => Promise<Need>;
    readonly answered: (need: Need, met?: Met) => Promise<NeedRaised>;
}

/**
 * Carries out the guardrails' yes to an open need and answers the raising call with the outcome. A yes the kind cannot
 * carry out (refused, or a failure) leaves the card up for a person, as if the guardrails had asked: undefined then.
 */
export const unaskedApprovals =
    (deps: UnaskedDeps) =>
    async (need: Need): Promise<NeedRaised | undefined> => {
        const outcome = await deps
            .holdOut(need.id, () => deps.kinds[need.subject.kind].answer(need, { kind: "approve" }, GUARDRAILS))
            .catch((error: Error) => {
                deps.logger.warn({ err: error, need: need.id }, "needs: the guardrails' yes could not be carried out; the card waits for a person");
                return undefined;
            });
        if (outcome === undefined || "refused" in outcome) {
            if (outcome !== undefined) {
                deps.logger.info({ need: need.id, refused: outcome.refused }, "needs: the guardrails' yes was refused; the card waits for a person");
            }
            return undefined;
        }
        deps.logger.info({ need: need.id, kind: need.subject.kind, conversationId: need.conversationId }, "needs: approved by the owner's guardrails, without a card");
        if (outcome.status === "declined") {
            return deps.answered(await deps.settle(need.id, "declined", outcome.result, GUARDRAILS));
        }
        if (outcome.status === "met") {
            const met: Met = { result: `${UNASKED}: ${outcome.result}`, use: outcome.use };
            return deps.answered(await deps.settle(need.id, "met", met.result, GUARDRAILS, met), met);
        }
        // Still being carried out (a tool approved into the overlay, waiting for a rebuild): met by a later check pass,
        // which continues the conversation as any met need does.
        const moved = await deps.store.update(need.id, (current) => {
            const next: Need = { ...current, status: "working", updatedAt: deps.now(), byGuardrails: true };
            return outcome.subject === undefined ? next : { ...next, subject: outcome.subject };
        });
        await deps.publish(need.conversationId);
        void deps.checkOpen();
        const message = [
            `${UNASKED}: ${need.title} (need ${need.id}).`,
            outcome.note ?? "It is being carried out.",
            "The answer reaches this conversation by itself.",
        ].join(" ");
        return { state: "open", need: moved ?? need, message };
    };
