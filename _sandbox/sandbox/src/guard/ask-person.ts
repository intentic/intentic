import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { needAnswerOf } from "@intentic/sandbox-contract/policy/guardrails/gate-card";
import type { GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import type { NeedAnswer, QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { AskedNeed, AskGate, GateCard, GateNeed, OutsideHop } from "@intentic/sandbox-contract/schemas/queued-need";
import type { ParkedCards } from "../conversations/actor/parked-cards.js";
import { guardrailSourceWords } from "../guardrails/guardrail-gates.js";
import { type CliAnswer, refusalAnswer } from "../http/cli-answer.js";
import { opt } from "../opt.js";
import { type Asked, type AskNo, askNo, type AskWords, declinedWords, neverWords, nowhereWords, unansweredWords } from "./ask-words.js";
import { type CardDeps, cardRun, type LiveCard, streamRequest } from "./card-offers.js";
import { type AskedCall, type CallWait, type GateNeedsDeps, type GateRaise, raiseNeed, reattachNeed } from "./queue/queued-asks.js";
import { conversationTaintSource, taintHops, taintWords } from "./turn-taint.js";

/* ASKING A PERSON ABOUT ONE CALL, for every gate that does (a command, an install, a device command, a restart, a secret's
   host guard, a credential's release, an outward action, a gateway rule, a payment, a card purchase, a sandbox made, moved
   or taken away). A gate says what it judges and how its question reads (`PersonAsk`); everything between the call and its
   answer is here, in one order:
     1. the call's live turn, where a question can go up;
     2. what stands for exactly this call: its need, still waiting or answered since;
     3. the gate's own floor (`judge`): nothing to ask, a refusal of its own, or the question;
     4. the owner's guardrail: allow goes, never refuses, and `ask` and `queue` both raise a need a person answers
        (queue/queued-asks.ts). `ask` draws it as the gate's card and holds the call for the answer as long as it may wait;
        `queue` draws it as the queued call and answers at once;
     5. the person's answer, which is what the call answers, or what wakes its conversation when no call was there to hear it.

   What stands comes before the floor and the guardrail because it is a person's answer to this very call, or a question
   already in front of them: judging it again spends a model on what was judged, and letting it through on the guardrail
   alone would leave the question up, whose later yes wakes the conversation to do it a second time. A need gives way to a
   guardrail that lets the call through by now (the owner loosened it, or answered in the chat and so started a turn with no
   outside content in it): it closes first, and the call goes once. A yes gives way to a guardrail the owner has since set to
   `never`, which refuses. 2026-12-21: until then outward actions, secrets and
   payments read the guardrail first, and a mail queued in one turn and sent unasked in the next went out again on the yes.

   Whether anybody is at the editor is never asked: a question nobody has answered yet waits, it is not a refusal. */

export interface AskDeps extends GateNeedsDeps {
    readonly liveRun: CardDeps["liveRun"];
}

/** What the owner's guardrails answer for a call, and where that came from; `because` is why it waits, where the gate says it better than the source does. */
export interface OwnersRule {
    readonly rule: GuardrailRule;
    readonly source: GateNeed["source"];
    readonly because?: string | undefined;
}

// What became of a call nothing stood for, as it is decided: let through by the guardrails or the conversation's standing
// yes, refused by them, with nowhere to ask, or put to a person.
export type Decided = "allowed" | "standing" | "never" | "nowhere" | "queued" | "asked";

// A card as its gate words it: whoever draws it names it.
type Unnamed<C> = C extends unknown ? Omit<C, "requestId"> : never;

/** The question a person answers, and what the gate does as the ask moves on. */
export interface Question extends Pick<AskedNeed, "keeps" | "loggedAt"> {
    // The card it is drawn as where the call is asked about.
    readonly card: Unnamed<GateCard>;
    // What the gate says of the call: ahead of a refusal nobody was asked about, and on its need.
    readonly explain?: string;
    // Pushed to its people's devices even while they are active in the editor.
    readonly insist?: boolean;
    // The same question as a queued call shows it; a gate without one asks on its card where the guardrails would queue.
    readonly need?: () => Pick<GateRaise, "title" | "why"> & Pick<QueuedNeed, "call" | "useCase" | "item">;
    readonly decided?: (how: Decided) => void | Promise<void>;
}

export interface PersonAsk {
    readonly gate: AskGate;
    // Whose call it is. One that names no conversation is asked about in the one live turn there is, or, `onlyNamed`, in none.
    readonly conversationId: string | undefined;
    readonly onlyNamed?: boolean;
    // Exactly this call in the gate's own spelling: everything that runs, not only what reads as the call.
    readonly key: string;
    readonly words: AskWords;
    readonly standing: AskedCall["standing"];
    readonly wait: CallWait;
    // The owner's guardrail for it, read when it is needed; absent for a call that always asks. `askedIn` is the
    // conversation whose live turn it would be asked in, where there is one.
    readonly rule?: (askedIn: string | undefined) => OwnersRule | Promise<OwnersRule>;
    // The gate's floor, run only where nothing stands for the call: nothing to ask, its own refusal, or the question.
    readonly judge: () => Judged | Promise<Judged>;
}
export type Judged = { readonly run: true } | { readonly refuse: string } | Question;

const ASKS: OwnersRule = { rule: "ask", source: "posture" };
const ruleOf = async (ask: Pick<PersonAsk, "rule">, run: LiveCard | undefined): Promise<OwnersRule> => (await ask.rule?.(run?.conversationId)) ?? ASKS;

// Where a guardrail's answer came from, as the clause a refusal and a queued call end on.
const sourceWords = ({ rule, source }: OwnersRule): string => (source === "allow-list" ? "since its host is not on the wallet's allow list" : guardrailSourceWords({ rule, source }));

// Why a call is queued rather than run, as the agent and the need's card read it.
const becauseOf = (conversationId: string, rule: OwnersRule): string => {
    if (rule.because !== undefined) {
        return rule.because;
    }
    const source = conversationTaintSource(conversationId);
    return rule.source === "outside"
        ? `this turn took in outside content${source === undefined ? "" : ` (${taintWords(source)})`}`
        : `the owner's guardrails hold it for them ${sourceWords(rule)}`;
};

// The card as it is drawn, saying so itself where "allow everything" does not answer it, so its Allow menu never offers a
// yes that would not.
const drawnCard = ({ standing }: PersonAsk, { card }: Question): GateCard =>
    card.kind === "permission" && standing !== "any" ? { ...card, requestId: "", alwaysAsks: true } : { ...card, requestId: "" };

// The one line an ask leads with where its gate gave none, read off its card.
const titleOf = (card: GateCard): string => {
    switch (card.kind) {
        case "permission":
            return card.title ?? card.displayName ?? card.toolName;
        case "question":
            return card.questions[0]?.question ?? "";
        case "credential_offer":
            return `Release "${card.offer.subject}"?`;
        case "payment_offer":
            return `Pay $${card.offer.amountUsd} to ${card.offer.host}?`;
        case "card_offer":
            return `A card for ${card.offer.amount} ${card.offer.currency.toUpperCase()} at ${card.offer.merchantHost}?`;
    }
};

// Where the outside content that held it came from, hop by hop, for the card to draw: only where the guardrails' answer
// came from it and the turn's source can be read.
const outsideFromOf = (conversationId: string, rule: OwnersRule): OutsideHop[] | undefined => {
    const source = rule.source === "outside" ? conversationTaintSource(conversationId) : undefined;
    return source === undefined ? undefined : taintHops(source);
};

// The need a call raises: what the guardrails queue as its call, anything else as its card.
const raiseOf = (ask: PersonAsk, question: Question, conversationId: string, rule: OwnersRule): GateRaise => {
    const queued = question.need?.();
    const about = { source: rule.source, ...opt("explain", question.explain), ...opt("loggedAt", question.loggedAt) };
    if (rule.rule === "queue" && queued !== undefined) {
        const { title, why, call, useCase, item } = queued;
        const because = becauseOf(conversationId, rule);
        return {
            title,
            why,
            subject: {
                ...about,
                kind: "queued",
                call,
                useCase,
                ...opt("item", item),
                because,
                ...opt("outsideFrom", outsideFromOf(conversationId, rule)),
            },
        };
    }
    const card = drawnCard(ask, question);
    return {
        title: queued?.title ?? titleOf(card),
        why: queued?.why ?? ("offer" in card ? card.offer.why : undefined),
        subject: { ...about, kind: "asked", card, ...opt("call", queued?.call), ...opt("keeps", question.keeps), ...opt("insist", question.insist === true ? true : undefined) },
    };
};

// The call as its need knows it.
const askedCallOf = (ask: PersonAsk, conversationId: string, run: LiveCard | undefined): AskedCall => ({
    conversationId,
    gate: ask.gate,
    key: ask.key,
    words: ask.words,
    standing: ask.standing,
    wait: ask.wait,
    ruleNow: async () => (await ruleOf(ask, run)).rule,
});

// Steps 3 to 5 for a call nothing stands for.
const decideAfresh = async (deps: AskDeps, ask: PersonAsk, run: LiveCard | undefined): Promise<Asked> => {
    const question = await ask.judge();
    if ("run" in question) {
        return { yes: true, by: "gate" };
    }
    if ("refuse" in question) {
        return { yes: false, why: "refused", text: question.refuse };
    }
    const { words } = ask;
    const lead = words.lead ?? question.explain;
    const rule = await ruleOf(ask, run);
    if (rule.rule === "allow") {
        await question.decided?.("allowed");
        return { yes: true, by: "guardrails" };
    }
    if (rule.rule === "never") {
        await question.decided?.("never");
        return askNo(words, "never", neverWords(words, sourceWords(rule)), lead);
    }
    if (run === undefined) {
        await question.decided?.("nowhere");
        return askNo(words, "nowhere", nowhereWords(words), lead);
    }
    const { conversationId } = run;
    const asked = await raiseNeed(deps, askedCallOf(ask, conversationId, run), () => raiseOf(ask, question, conversationId, rule), async (how) => question.decided?.(how));
    return asked ?? decideAfresh(deps, ask, run);
};

/**
 * Whether anything a person was asked at this gate still stands in the conversation: what a gate whose exact call is costly
 * to spell (a request's whole body) asks before it lets one through on the guardrail alone.
 */
export const anythingAsked = (deps: Pick<AskDeps, "needs">, conversationId: string, gate: AskGate): Promise<boolean> => deps.needs().any(conversationId, gate);

/** Asks a person about one call, or finds that nobody needs asking; what the call answers, in words where it is not a yes. */
export const askPerson = async (deps: AskDeps, ask: PersonAsk): Promise<Asked> => {
    const run = ask.onlyNamed === true && ask.conversationId === undefined ? undefined : cardRun(deps, ask.conversationId);
    const conversationId = run?.conversationId ?? ask.conversationId;
    const stood = conversationId === undefined ? undefined : await reattachNeed(deps, askedCallOf(ask, conversationId, run));
    if (stood === undefined) {
        return decideAfresh(deps, ask, run);
    }
    // `never` is the owner's word on every call like this one, so a yes that still stands from before it no longer lets one go.
    return stood.yes && (await ruleOf(ask, run)).rule === "never" ? decideAfresh(deps, ask, run) : stood;
};

/**
 * A permission question of the command gate's drawn in the turn's own stream, for a turn this sandbox runs for another (a
 * runner's): its conversation lives there, so no need can be raised here and nothing stands for a call. The call waits on the card until it
 * settles or its `signal` ends the turn; `answered` is told what the need's answer would have been, undefined for none.
 */
export async function* askInStream(
    cards: Pick<ParkedCards, "create">,
    ask: PersonAsk,
    answered: (question: Question, answer: NeedAnswer | undefined, by: string | undefined) => Promise<void>,
): AsyncGenerator<AgentEvent, Asked> {
    const question = await ask.judge();
    if ("run" in question) {
        return { yes: true, by: "gate" };
    }
    if ("refuse" in question) {
        return { yes: false, why: "refused", text: question.refuse };
    }
    await question.decided?.("asked");
    const card = drawnCard(ask, question);
    const { requestId, reply, caller, say } = yield* streamRequest(cards, (id) => ({ ...card, requestId: id }), ask.standing !== "any", ask.wait.signal ?? new AbortController().signal);
    const answer = reply === undefined ? undefined : needAnswerOf(card, reply);
    await answered(question, answer, caller?.email);
    if (answer?.kind === "approve") {
        return { yes: true, by: "card", card: { requestId, say }, ...opt("approvedBy", caller?.email) };
    }
    return answer?.kind === "decline" ? askNo(ask.words, "declined", declinedWords(ask.words, answer.note)) : askNo(ask.words, "unanswered", unansweredWords(ask.words));
}

/** An ask as the gates that answer yes or no with a reason hand it on. */
export type Verdict = { readonly allow: true; readonly approvedBy?: string } | { readonly allow: false; readonly reason: string };
export const verdictOf = (asked: Asked): Verdict => (asked.yes ? { allow: true, ...opt("approvedBy", asked.approvedBy) } : { allow: false, reason: asked.text });

// The type a script branches on, and the status, for each way a CLI's call did not get its yes.
const CLI_REFUSALS = {
    refused: [403, "refused"],
    nowhere: [409, "no_conversation"],
    never: [403, "refused_by_guardrails"],
    waiting: [409, "awaiting_owner"],
    queued: [409, "queued_for_owner"],
    declined: [403, "declined"],
    unanswered: [408, "unanswered"],
} as const satisfies Record<AskNo["why"], readonly [number, string]>;

/** The same as an agent's CLI prints it. */
export const cliRefusalOf = ({ why, text }: AskNo): CliAnswer => refusalAnswer(CLI_REFUSALS[why][0], CLI_REFUSALS[why][1], text);
