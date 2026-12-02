import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentReply, ParkKind } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { Caller } from "../auth/auth.js";
import type { MayAnswer, ParkedCards } from "../conversations/actor/parked-cards.js";
import { opt } from "../opt.js";
import { DAEMON_OWNER, ONE_SHOT_OWNER } from "../seams/workload-stamp.js";

// A card raised outside the turn generator (an HTTP call mid-turn, a bridged tool call) parks on the conversation's
// live turn: mint the request, push the raised and resolution frames to the run, and mirror them to the conversation's
// actor by hand (the pump never sees an external frame). Each gate owns its offer, refusal text, and what a yes releases.
// Here, below the conversations that implement CardDeps (conversations/actor/card-deps.ts wires the real ones), so a
// gate in a lower layer (secrets, wallet, sandboxes) raises a card without importing the turn engine.

// A card waits for its answer: no clock turns a question nobody has answered yet into a refusal
// (docs/architecture/conventions.md, "A person's answers"). It settles unanswered only when what waits on it is gone: the
// caller's own `signal` (a turn stopped, a call whose card goes with it), or the conversation letting its cards go when it
// is disposed (conversations/actor/parked-cards.ts). A gate whose call cannot wait that long keeps its card up past the
// call with guard/held-asks.ts, which also holds the turn's close open on it. 2026-10-12: every gate here passed a
// ten-minute deadline and refused with "Nobody answered" when it fired; rejected, since an owner back from lunch found
// the work refused rather than waiting.

// Cap on the agent's rationale string on a card: one line of reasoning, not a second request body.
const WHY_MAX = 280;

export const whyOf = (why: string | undefined): { readonly why?: string } => (why !== undefined && why !== "" ? { why: why.slice(0, WHY_MAX) } : {});

// The live turn a card lands in: which conversation, and where to push its frames.
export interface LiveCard {
    readonly conversationId: string;
    readonly push: (event: AgentEvent) => void;
}

// The seams a gate needs for testing: `liveRun` finds the turn to raise a card in (undefined refuses outright);
// `observe` mirrors frames to the conversation's actor, since externally pushed frames bypass the turn pump; `cards`
// parks the card where a reply finds it; `awaiting` tells the owner's devices of the card `requestId` names, as a card
// the turn raised itself would, and `insist` tells them even while their person is active elsewhere.
export interface CardDeps {
    readonly liveRun: (conversationId: string | undefined) => LiveCard | undefined;
    readonly observe: (conversationId: string, event: AgentEvent) => void;
    readonly cards: Pick<ParkedCards, "create">;
    readonly awaiting: (conversationId: string, kind: ParkKind, requestId: string, insist?: boolean) => void;
}

// The run a caller may raise a card in. The two reserved owner names (pooled process, one-shot) mean 'no conversation';
// such a caller gets the sole live run, if there is one.
export const cardRun = (deps: Pick<CardDeps, "liveRun">, conversationId: string | undefined): LiveCard | undefined =>
    deps.liveRun(conversationId === DAEMON_OWNER || conversationId === ONE_SHOT_OWNER ? undefined : conversationId);

export interface Card<K extends AgentReply["kind"]> {
    readonly kind: K;
    // The reply synthesized when the card settles unanswered; `requestId` is filled in by the registry.
    readonly onAbort: Extract<AgentReply, { kind: K }>;
    // The frame that draws the card, built around the minted request id.
    readonly raised: (requestId: string) => AgentEvent;
    // Whether a person's reply lets the gated action go ahead.
    readonly approves: (reply: Extract<AgentReply, { kind: K }>) => boolean;
    // Who may click, when the card is addressed to a named list rather than to whoever is looking.
    readonly mayAnswer?: MayAnswer;
    // Asks every time: a standing "allow everything" never answers it, only a conversation's auto-approve mark does. A card
    // addressed by mayAnswer always asks too, and no mark answers it.
    readonly alwaysAsks?: boolean;
    // What a yes does reaches other conversations (a sandbox restart stops their turns too): not even the mark answers it.
    readonly reachesOthers?: boolean;
    // Pushed to the owner's devices even while they are active in the editor, for a card they must not miss.
    readonly insist?: boolean;
    // The owner's guardrails queued the call (guard/queue/queued-asks.ts): it answered at once, and the card log says queued.
    readonly queued?: boolean;
    // What the card lives for; its abort settles the card unanswered instead of leaving it parked with nobody waiting.
    readonly signal?: AbortSignal;
    // A bound of the card's own, for a caller that truly cannot wait longer; none waits until it is answered or `signal`
    // ends it, which is what every gate here does.
    readonly deadlineMs?: number;
}

export interface SettledCard<K extends AgentReply["kind"]> {
    readonly requestId: string;
    readonly reply: Extract<AgentReply, { kind: K }>;
    // Who answered, when the daemon verified an identity on the reply's request.
    readonly caller: Caller | undefined;
    // `unanswered` is what it lived for ending (or a deadline of its own firing), never a decline, so each gate words it
    // apart.
    readonly decision: "approved" | "declined" | "unanswered";
    // Push a follow-up frame under the settled card, to the run and the registry both.
    readonly say: (event: AgentEvent) => void;
}

// Raises one card and holds the call until it settles; the resolution frame is pushed unconditionally before the caller
// sees the answer, since it is what stops a client rendering the card as live.
export const raiseRequest = async <K extends AgentReply["kind"]>(
    deps: Pick<CardDeps, "observe" | "cards" | "awaiting">,
    run: LiveCard,
    card: Card<K>,
): Promise<SettledCard<K>> => {
    const say = (event: AgentEvent): void => {
        run.push(event);
        deps.observe(run.conversationId, event);
    };
    const alwaysAsks = card.alwaysAsks === true || card.mayAnswer !== undefined;
    const { id, wait } = deps.cards.create(card.kind, card.onAbort, run.conversationId, {
        ...opt("mayAnswer", card.mayAnswer),
        alwaysAsks,
        ...opt("reachesOthers", card.reachesOthers),
        ...opt("queued", card.queued),
    });
    const raised = card.raised(id);
    // The card says so itself, so its Allow menu never offers a yes that would not answer it.
    say(alwaysAsks && raised.kind === "permission" ? { ...raised, alwaysAsks: true } : raised);
    deps.awaiting(run.conversationId, card.kind, id, card.insist === true);
    const bounds = [card.signal, card.deadlineMs === undefined ? undefined : AbortSignal.timeout(card.deadlineMs)].filter(
        (signal): signal is AbortSignal => signal !== undefined,
    );
    // With nothing to end it, only an answer or the conversation letting its cards go settles it.
    const { reply, resolved, caller } = await wait(bounds.length === 0 ? new AbortController().signal : AbortSignal.any(bounds));
    say(resolved);
    const decision = resolved.reply === undefined ? "unanswered" : card.approves(reply) ? "approved" : "declined";
    return { requestId: id, reply, caller, decision, say };
};
