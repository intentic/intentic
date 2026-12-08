import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ProgramAsk } from "@intentic/sandbox-contract/events/requests";
import { type CommandMatch, type CommandSpan, mergeSpans } from "@intentic/sandbox-contract/policy/command-classes";
import type { CommandClass } from "@intentic/sandbox-contract/schemas/command-admission";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { Caller } from "../auth/auth.js";
import type { ParkedCards } from "../conversations/actor/parked-cards.js";
import { opt } from "../opt.js";
import { type CardDeps, cardRun, raiseRequest } from "./card-offers.js";
import type { GuardOutcome, GuardSubject } from "./command-guard.js";
import { type AskCall, createHeldAsks, type HoldDeps } from "./held-asks.js";
import { type HeldOutcome, wakeWords } from "./held-cards.js";

/* THE COMMAND GATE'S CARD (guard/command-guard.ts), what it shows and how it waits. In a conversation's live turn it is
   held like every other gate's card (guard/held-asks.ts): a call waits on it no longer than its budget, then answers
   that the card is still up; the exact same command again waits on that card rather than raising a second, and collects
   its answer once; the turn's close holds for it and wakes the conversation with a yes. Claude Code's hook sets the
   budget under the CLI's own limit. 2026-12-08: the hook waited with none, so the CLI cut it at 600 s with "PreToolUse
   hook did not respond before its timeout", which said nothing of the card, and every retry raised another card. With
   no conversation to hold it for, the card is drawn in the turn's own stream and the call waits until it settles. */

// How much of the command the card shows: long enough to identify a heredoc, short enough to stay a card.
const SHOWN = 400;

// How the excerpt splits when the flagged fragment sits past a head-only cut: `HEAD` chars identify the program, `LEAD`
// chars of run-up keep the fragment in context.
const HEAD = 120;
const LEAD = 40;

// Clips spans to one segment and rebases them onto it, so a span straddling the edge stops there too.
const spansWithin = (spans: readonly CommandSpan[], from: number, to: number, shift: number): CommandSpan[] =>
    spans
        .filter((span) => span.start < to && span.end > from)
        .map((span) => ({ start: Math.max(span.start, from) + shift, end: Math.min(span.end, to) + shift }));

// States the elided character count instead of trailing off; bracketed so it reads as an insertion.
const elision = (count: number): string => `\n[… ${count} character${count === 1 ? `` : `s`} not shown …]\n`;

// Excerpt for the card: enough of the program to judge, with the matched spans intact. Splits into head + fragment
// window (eliding the middle) when a flagged fragment would otherwise fall outside a head-only cut.
export const programAsk = (program: string, subject: GuardSubject, matches: readonly CommandMatch[], held: CommandClass | undefined): ProgramAsk => {
    const spans: readonly CommandSpan[] = mergeSpans(
        matches.filter((match) => held === undefined || match.commandClass === held).flatMap((match) => match.spans),
    );
    const language = subject.language;
    if (program.length <= SHOWN) {
        return { text: program, language, truncated: false, spans: [...spans] };
    }
    // Mark already fits inside a plain head cut; taking one avoids an elision that would skip nothing.
    const first = spans[0];
    if (first === undefined || first.end <= SHOWN) {
        return { text: program.slice(0, SHOWN), language, truncated: true, spans: spansWithin(spans, 0, SHOWN, 0) };
    }
    const from = first.start - LEAD;
    // Mark starts inside (or near) the head and only its tail runs long: a head cut already reaches it.
    if (from <= HEAD) {
        return { text: program.slice(0, SHOWN), language, truncated: true, spans: spansWithin(spans, 0, SHOWN, 0) };
    }
    const head = program.slice(0, HEAD);
    const gap = elision(from - HEAD);
    const window = program.slice(from, from + (SHOWN - HEAD));
    return {
        text: `${head}${gap}${window}`,
        language,
        truncated: true,
        spans: [...spansWithin(spans, 0, HEAD, 0), ...spansWithin(spans, from, from + window.length, head.length + gap.length - from)],
    };
};

type PermissionReply = Extract<AgentReply, { kind: "permission" }>;

// How the card settled: the owner's reply, or its stand-in where nobody answered, and who gave it.
export interface CommandReply {
    readonly decision: "approved" | "declined" | "unanswered";
    readonly reply: PermissionReply;
    readonly caller: Caller | undefined;
}

// One card as the gate asks it: the command, the frame that draws it, whether it asks every time, and what a settled
// card comes to for the call (the safety log's answer and a kept Always line are its doing).
export interface CommandAsk {
    readonly program: string;
    readonly subject: GuardSubject;
    readonly frame: (requestId: string) => Extract<AgentEvent, { kind: "permission" }>;
    readonly alwaysAsks: boolean;
    readonly answered: (settled: CommandReply) => Promise<GuardOutcome>;
}

// Where a card that outlives its call goes up and is held: the conversation's live turn, and its close.
export interface HeldCommandCards {
    readonly conversationId: string;
    readonly cards: CardDeps;
    readonly hold: HoldDeps;
}

// How long one call waits on its card, from when it arrived, and the turn's own signal, which ends the wait too.
export interface CardBudget {
    readonly budgetMs: number | undefined;
    readonly arrivedAt: number;
    readonly signal: AbortSignal;
}

// One registry for the daemon, as every gate keeps (hosts/host-command-guard.ts): a yes the turn's close carries over is
// collected by the next turn's gate, which is another gate object.
const heldCommands = createHeldAsks<GuardOutcome>();

/** What a call answers while its card is still up: nothing ran, nothing refused it, and the same command collects it. Pure. */
const stillWaiting = (noun: string): GuardOutcome => ({
    allow: false,
    reason:
        `Still waiting for the owner: a card asks them to approve this ${noun} and stays up until they answer, so it has not run ` +
        `yet. Nothing failed and nothing refused it, so do not report it as refused. Do not rephrase it, run something else ` +
        `that does the same thing, or retry it to check on the card: carry on with other work meanwhile, or end your turn, and ` +
        `if they approve it you are told. Once it is approved, run exactly the same ${noun} again, the same text, and it runs ` +
        `on that approval.`,
});

const callOf = (held: HeldCommandCards, subject: GuardSubject, program: string, budget: CardBudget): AskCall<GuardOutcome> => ({
    conversationId: held.conversationId,
    key: JSON.stringify([subject.toolName, program]),
    waiting: () => stillWaiting(subject.noun),
    ...opt("budgetMs", budget.budgetMs),
    arrivedAt: budget.arrivedAt,
    signal: budget.signal,
});

/** The same command's card, still up or answered and not yet collected, waited on as `budget` lets; undefined where none is. */
export const reattachCommandCard = (held: HeldCommandCards, subject: GuardSubject, program: string, budget: CardBudget): Promise<GuardOutcome> | undefined =>
    heldCommands.reattach(callOf(held, subject, program, budget));

const outcomeOf = ({ decision, reply }: CommandReply): HeldOutcome => {
    const feedback = reply.feedback?.trim();
    return decision === "declined" ? { decision, ...opt("feedback", feedback === "" ? undefined : feedback) } : { decision };
};

// What the wake after the turn tells the agent of its card.
const commandTold = (ask: CommandAsk): ((outcome: HeldOutcome) => string | undefined) =>
    wakeWords({
        doing: `running this ${ask.subject.noun}`,
        call: ask.program,
        notYet: "It has not run yet",
        again: `Run it now with exactly the same ${ask.subject.noun}: the same tool and exactly the same text.`,
        declinedSo: "it did not run",
        refrain: "Do not run it, and do not look for another way to do the same thing.",
    });

/** Raises the card in the conversation's live turn, held for the turn's close, and waits on it as `budget` lets; undefined where no turn is live to raise it in. */
export const askHeldCommandCard = (held: HeldCommandCards, ask: CommandAsk, budget: CardBudget): Promise<GuardOutcome> | undefined => {
    const run = cardRun(held.cards, held.conversationId);
    if (run === undefined) {
        return undefined;
    }
    return heldCommands.ask(callOf(held, ask.subject, ask.program, budget), {
        raise: async (ended) => {
            const settled = await raiseRequest(held.cards, run, {
                kind: "permission",
                onAbort: { kind: "permission", requestId: "", decision: "deny" },
                raised: ask.frame,
                approves: (reply) => reply.decision !== "deny",
                alwaysAsks: ask.alwaysAsks,
                // A stopped turn takes its card down; a turn that merely ended is the close's to hold for.
                signal: AbortSignal.any([ended, budget.signal]),
            });
            return { answer: await ask.answered(settled), outcome: outcomeOf(settled) };
        },
        told: commandTold(ask),
        held: held.hold.held,
        finished: held.hold.finished(held.conversationId),
    });
};

/** The card drawn in the turn's own stream and waited on until it settles or `signal` ends the turn. */
export async function* parkedCommandCard(cards: Pick<ParkedCards, "create">, signal: AbortSignal, ask: CommandAsk): AsyncGenerator<AgentEvent, GuardOutcome> {
    const { id, wait } = cards.create(
        "permission",
        { kind: "permission", requestId: "", decision: "deny", feedback: "The turn ended before you answered." },
        undefined,
        { alwaysAsks: ask.alwaysAsks },
    );
    yield ask.frame(id);
    const { reply, resolved, caller } = await wait(signal);
    // Every parked card owes the stream its resolution frame, for a replayed transcript and an honest wait time.
    yield resolved;
    return await ask.answered({ decision: reply.decision === "deny" ? "declined" : "approved", reply, caller });
}
