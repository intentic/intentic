import type { ProgramAsk } from "@intentic/sandbox-contract/events/requests";
import type { AdmissionRule } from "@intentic/sandbox-contract/schemas/command-admission";
import type { GuardrailDecision, GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import { classifyCommand, type DeclaredCommand, type OutboundCall } from "../activity/outbound.js";
import type { GuardrailsService } from "../guardrails/guardrails-service.js";
import { guardrailSourceWords } from "../guardrails/guardrail-gates.js";
import { opt } from "../opt.js";
import { outboundSend } from "./actions.js";
import { type CardDeps, cardRun, type LiveCard, raiseRequest } from "./card-offers.js";
import { guard } from "./guard.js";
import { type HeldAnswer, type HoldDeps, createHeldAsks } from "./held-asks.js";
import { wakeWords } from "./held-cards.js";
import { createQueuedAsks, queuedWords } from "./queue/queued-asks.js";
import { conversationTaintSource, taintWords } from "./turn-taint.js";

/* THE OWNER'S GUARDRAIL ON AN OUTWARD ACTION (docs/architecture/guardrails.md, `outward.actions`), wherever the sandbox
   sees one: the shared command guard reads a command of an extension's own tool, the credential gateway a request on its
   way to the service (capabilities/broker/broker-actions.ts), the messages door an agent's message to a contact
   (s2s/messages/send-guard.ts), and the outward-action door an action an extension's backend carries out
   (capabilities/broker/outward-door.ts). Each classifies by what the enabled extensions declare (activity/outbound.ts),
   so none knows a provider.

   The answer is the guardrail for the item `<provider>.<type>`, then `<provider>.*`, then the use case and the posture;
   a settings.json `actionRules` key for the same action may only make it stricter (deny is never, hold is queue: the
   workspace is agent-writable, so a looser value there proves nothing about the owner); in a turn that took in outside
   content it answers no looser than `outside.risky`, which Comfort queues. allow sends; never refuses; queue raises the
   card and answers at once that the action waits for the owner (guard/queue/queued-asks.ts); ask raises the card and
   waits. Where no card can go up (no live conversation, a caller that cannot wait for an ask), a queue or an ask becomes
   a refusal pointing at the approvals queue, the held form of a send.

   (2026-12-02) A declaration's `unruled: "hold"` (the mail senders: held while no rule names them) is no longer read: it
   stood in for an owner who had written no rule, and the guardrails always hold one, Comfort's allow included. A posture
   the owner chose answers for them; Secure queues every outward action, and outside content queues them under Comfort.
   What only reads (an action declared `read`) and a gateway request no declaration names (`api.call`) are not outward
   actions: the guardrail is not asked about them, and only a settings.json rule written for them holds them, as before. */

const DRAFT_REDIRECT =
    "Instead of sending directly, write the message as an approval into .intentic/config/approvals/ (the approvals skill " +
    "has the format): the owner approves before anything posts, and that approval is what this rule asks for.";

/** A settings.json `actionRules` key for one action as a guardrail rule that may only tighten: deny is never, hold is queue. Pure. */
export const legacyActionRule = (
    rules: Readonly<Record<string, AdmissionRule>>,
    call: Pick<OutboundCall, "provider" | "type">,
): GuardrailRule | undefined => {
    const rule = rules[`${call.provider}.${call.type}`] ?? rules[`${call.provider}.*`];
    return rule === "deny" ? "never" : rule === "hold" ? "queue" : undefined;
};

/** The owner's guardrail for one outward action. */
export const outwardRule = (
    guardrails: Pick<GuardrailsService, "rule">,
    call: Pick<OutboundCall, "provider" | "type">,
    rules: Readonly<Record<string, AdmissionRule>>,
    tainted: boolean,
): GuardrailDecision =>
    guardrails.rule("outward.actions", { item: `${call.provider}.${call.type}`, legacy: legacyActionRule(rules, call), tainted, risky: true });

/** The declared outward action a command performs, or undefined for one no enabled extension's tool declares. */
export const outboundCallOf = (command: string, commands: readonly DeclaredCommand[]): OutboundCall | undefined => classifyCommand(commands, command);

/** Whether a classified command only reads: one declared `read` is shown with GET (activity/outbound.ts classifyCommand). Pure. */
export const commandReads = (call: Pick<OutboundCall, "method">): boolean => call.method === "GET";

export interface OutwardGateDeps {
    readonly guardrails: Pick<GuardrailsService, "rule">;
    // settings.json `actionRules` as the daemon reads them, organisation pins applied: tighten only.
    readonly actionRules: () => Promise<Readonly<Record<string, AdmissionRule>>>;
    // Where the card goes up, and where one a call stopped waiting on is held for the turn's close. Absent, nothing can be
    // asked: a queue or an ask is the approvals queue.
    readonly cards?: CardDeps;
    readonly hold?: HoldDeps;
}

export interface OutwardAsk {
    readonly provider: string;
    readonly type: string;
    // Whose call it is: its taint is read, and its live turn is where a card goes up. Undefined asks nobody.
    readonly conversationId: string | undefined;
    // The exact call in words (the command, the request line), so the same one again finds its card or its yes.
    readonly call: string;
    // It only reads (an action declared `read`), or no declaration names it (a gateway request recorded as `api.call`):
    // not an outward action, so only a settings.json rule written for it is asked.
    readonly reads?: boolean;
    // How the card shows a command; absent for a request.
    readonly program?: ProgramAsk;
    // Whether the caller can wait on a card: false for a runtime whose own clock aborts a paused call. A queued call
    // never waits, so it still raises its card.
    readonly canWait?: boolean;
    // The caller's own lifetime: its abort ends the wait, never the card.
    readonly signal?: AbortSignal;
}

export type OutwardAnswer = { readonly allow: true; readonly approvedBy?: string } | { readonly allow: false; readonly reason: string };

export interface OutwardGate {
    readonly check: (ask: OutwardAsk) => Promise<OutwardAnswer>;
}

const refused = (reason: string): OutwardAnswer => ({ allow: false, reason });

// What the agent reads for a queued action: why, and that nothing was sent.
const queuedBecause = (conversationId: string, decision: GuardrailDecision): string => {
    const source = conversationTaintSource(conversationId);
    return decision.source === "outside"
        ? `this turn took in outside content${source === undefined ? "" : ` (${taintWords(source)})`}`
        : `the owner's guardrails hold outward actions like it for them ${guardrailSourceWords(decision)}`;
};

// The card: raised, and settled with the person's answer; `ended` settles it unanswered.
const askPerson = async (
    deps: Required<Pick<OutwardGateDeps, "cards">>,
    card: LiveCard,
    ask: OutwardAsk,
    queued: boolean,
    ended: AbortSignal,
): Promise<HeldAnswer<OutwardAnswer>> => {
    const what = `${ask.provider} ${ask.type}`;
    const raised = await raiseRequest(deps.cards, card, {
        kind: "permission",
        // `deny` in the abort stand-in reads a stopped turn as "not sent", never as a yes nobody gave.
        onAbort: { kind: "permission", requestId: "", decision: "deny" },
        raised: (requestId) => ({
            kind: "permission",
            requestId,
            toolName: `${ask.provider}.${ask.type}`,
            title: `Let the agent send ${what}?`,
            displayName: "Outward action",
            ...opt("program", ask.program),
            explain: queued
                ? `The owner's guardrails queue this outward action for you: the agent carried on without it, and your yes has it made again.`
                : `The owner's guardrails ask before this outward action: the agent waits for your answer.`,
        }),
        approves: (reply) => reply.decision !== "deny",
        queued,
        signal: ended,
    });
    if (raised.decision === "approved") {
        return {
            answer: raised.caller === undefined ? { allow: true } : { allow: true, approvedBy: raised.caller.email },
            outcome: { decision: "approved" },
        };
    }
    if (raised.decision === "declined") {
        const feedback = raised.reply.feedback?.trim();
        return {
            answer: refused(feedback || `The owner declined ${what}: nothing was sent. Do not retry it, and do not look for another way to send it.`),
            outcome: { decision: "declined", ...opt("feedback", feedback) },
        };
    }
    return {
        answer: refused(`The turn ended before anyone answered the card for ${what}, so nothing was sent. Say what you left undone.`),
        outcome: { decision: "unanswered" },
    };
};

const STILL_WAITING =
    "The card stays up until it is answered. Make exactly the same call again to collect the answer, or carry on with other work and end your turn: if it is allowed after, you are woken to make the call again.";

// What one ask comes to: an action that only reads is not asked of the guardrails, and only a settings.json rule written
// for it holds it (undefined lets it go); anything else is the owner's guardrail, read against this call's turn.
const decisionFor = (deps: OutwardGateDeps, ask: OutwardAsk, rules: Readonly<Record<string, AdmissionRule>>): GuardrailDecision | undefined => {
    if (ask.reads === true) {
        const legacy = legacyActionRule(rules, ask);
        return legacy === undefined ? undefined : { rule: legacy, source: "legacy" };
    }
    const tainted = ask.conversationId !== undefined && conversationTaintSource(ask.conversationId) !== undefined;
    return outwardRule(deps.guardrails, ask, rules, tainted);
};

interface OutwardCards {
    readonly asked: ReturnType<typeof createHeldAsks<OutwardAnswer>>;
    readonly queued: ReturnType<typeof createQueuedAsks<OutwardAnswer>>;
}

// A queue or an ask: the card goes up in the call's live turn (the same call again finds it), or, with nowhere to raise
// it or a caller that cannot wait on an ask, a refusal pointing at the approvals queue.
const holdOutward = (
    deps: OutwardGateDeps,
    registries: OutwardCards,
    ask: OutwardAsk,
    decision: GuardrailDecision,
    reason: string,
): Promise<OutwardAnswer> | OutwardAnswer => {
    const { asked, queued: queuedCalls } = registries;
    const cards = deps.cards;
    const card = cards === undefined || ask.conversationId === undefined ? undefined : cardRun(cards, ask.conversationId);
    const queued = decision.rule === "queue";
    if (cards === undefined || deps.hold === undefined || card === undefined || (!queued && ask.canWait === false)) {
        return refused(`${reason}. ${DRAFT_REDIRECT}`);
    }
    const key = `${ask.provider}.${ask.type}\u0000${ask.call}`;
    const what = `${ask.provider} ${ask.type}`;
    const askedCall = {
        conversationId: card.conversationId,
        key,
        waiting: () => refused(`Still waiting for the owner to answer the card for ${what}: nothing was sent yet. ${STILL_WAITING}`),
        ...opt("signal", ask.signal),
    };
    const queuedCall = {
        conversationId: card.conversationId,
        key,
        queued: () =>
            refused(
                queuedWords({
                    because: queuedBecause(card.conversationId, decision),
                    waiting: `the ${what} action`,
                    notYet: "Nothing has been sent",
                    another: "send it another way",
                }),
            ),
        ...opt("signal", ask.signal),
    };
    // The same call again, while its card is up or its answer uncollected: no second card.
    const open = asked.reattach(askedCall) ?? queuedCalls.reattach(queuedCall);
    if (open !== undefined) {
        return open;
    }
    const toHold = {
        raise: (ended: AbortSignal) => askPerson({ cards }, card, ask, queued, ended),
        told: wakeWords({
            doing: `the ${what} action`,
            call: ask.call,
            notYet: "Nothing has been sent yet",
            again: "Make exactly the same call again now.",
            declinedSo: "nothing was sent",
            refrain: "Do not retry it, and do not look for another way to send it.",
        }),
        held: deps.hold.held,
        finished: deps.hold.finished(card.conversationId),
    };
    return queued ? queuedCalls.queue(queuedCall, toHold) : asked.ask(askedCall, toHold);
};

/** The gate every outward action's consult site shares: one per daemon, since it holds the cards a call left up. */
export const createOutwardGate = (deps: OutwardGateDeps): OutwardGate => {
    const registries: OutwardCards = { asked: createHeldAsks<OutwardAnswer>(), queued: createQueuedAsks<OutwardAnswer>() };
    return {
        check: async (ask) => {
            let rules: Readonly<Record<string, AdmissionRule>>;
            try {
                rules = await deps.actionRules();
            } catch {
                return refused("The owner's action rules could not be read, so this was not sent. Do not retry: tell the owner.");
            }
            const decision = decisionFor(deps, ask, rules);
            if (decision === undefined) {
                return { allow: true };
            }
            const verdict = guard(outboundSend, { provider: ask.provider, type: ask.type, rule: decision.rule });
            if (verdict.effect === "allow") {
                return { allow: true };
            }
            if (verdict.effect === "deny") {
                return refused(`${verdict.reason} (${guardrailSourceWords(decision)}). Do not retry it, and do not look for another way to send it.`);
            }
            return holdOutward(deps, registries, ask, decision, verdict.reason);
        },
    };
};
