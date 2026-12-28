import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentReply, ParkKind } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { Caller } from "../auth/auth.js";
import type { ParkedCards, Settled } from "../conversations/actor/parked-cards.js";
import { DAEMON_OWNER, ONE_SHOT_OWNER } from "../seams/workload-stamp.js";

// A permission card parked on a live turn that waits for its answer in memory (conversations/actor/parked-cards.ts): one of
// the daemon's own, raised outside the turn generator (a held subagent start, agent/subagents/child-gates.ts), or a
// command's drawn in the stream of a turn this sandbox runs for another (guard/ask-person.ts `askInStream`). What a gate
// asks a person about a call is a need instead (guard/queue/queued-asks.ts), which outlives the turn. Here, below the
// conversations that implement CardDeps (conversations/actor/card-deps.ts wires the real ones), so guard/ imports no turn
// engine.

// A card waits for its answer: no clock turns a question nobody has answered yet into a refusal. It settles unanswered
// only when what waits on it is gone: its own `signal`, or the conversation letting its cards go when it is disposed
// (conversations/actor/parked-cards.ts). 2026-10-12: every gate here passed a ten-minute deadline and refused with "Nobody
// answered" when it fired; rejected, since an owner back from lunch found the work refused rather than waiting.

// Cap on the agent's rationale string on a card: one line of reasoning, not a second request body.
const WHY_MAX = 280;

export const whyOf = (why: string | undefined): { readonly why?: string } => (why !== undefined && why !== "" ? { why: why.slice(0, WHY_MAX) } : {});

// The live turn a card lands in: which conversation, and where to push its frames.
export interface LiveCard {
    readonly conversationId: string;
    readonly push: (event: AgentEvent) => void;
}

// Where a card goes: `liveRun` finds the turn to raise it in (undefined where none is live); `observe` mirrors frames to the
// conversation's actor, since externally pushed frames bypass the turn pump; `cards` parks the card where a reply finds it;
// `awaiting` tells the owner's devices of the card `requestId` names, as a card the turn raised itself would.
export interface CardDeps {
    readonly liveRun: (conversationId: string | undefined) => LiveCard | undefined;
    readonly observe: (conversationId: string, event: AgentEvent) => void;
    readonly cards: Pick<ParkedCards, "create" | "waitsOnPerson">;
    readonly awaiting: (conversationId: string, kind: ParkKind, requestId: string) => void;
}

// The run a caller may raise a card in. The two reserved owner names (pooled process, one-shot) mean 'no conversation';
// such a caller gets the sole live run, if there is one.
export const cardRun = (deps: Pick<CardDeps, "liveRun">, conversationId: string | undefined): LiveCard | undefined =>
    deps.liveRun(conversationId === DAEMON_OWNER || conversationId === ONE_SHOT_OWNER ? undefined : conversationId);

type PermissionReply = Extract<AgentReply, { kind: "permission" }>;

// A card as it stays drawn once answered: `say` pushes a follow-up frame under it, to the run and the conversation's actor both.
export interface DrawnCard {
    readonly requestId: string;
    readonly say: (event: AgentEvent) => void;
}

export interface SettledCard extends DrawnCard {
    // The person's reply; undefined where what the card lived for ended first, never a decline.
    readonly reply: PermissionReply | undefined;
    // Who answered, when the daemon verified an identity on the reply's request.
    readonly caller: Caller | undefined;
}

// The reply that stands in where nobody answers; `requestId` is filled in by the registry.
const UNANSWERED: PermissionReply = { kind: "permission", requestId: "", decision: "deny" };

const settledCard = ({ reply, resolved, caller }: Settled<"permission">, drawn: DrawnCard): SettledCard => ({
    ...drawn,
    reply: resolved.reply === undefined ? undefined : reply,
    caller,
});

/**
 * A card's frame as it goes out, saying so where the sandbox answered the card by itself as it was raised; any other frame
 * as it is. Held back only for that answer to be read, a file at most, which no waiter needs this frame for.
 */
export const framedCard = async <E extends AgentEvent>(cards: Pick<ParkedCards, "waitsOnPerson">, event: E): Promise<E> =>
    (event.kind === "plan" || event.kind === "question" || event.kind === "permission") && (await cards.waitsOnPerson(event.requestId)) === false
        ? { ...event, answeredAlone: true }
        : event;

// Raises one card and holds until it settles or `signal` ends; the resolution frame is pushed unconditionally before the
// caller sees the answer, since it is what stops a client rendering the card as live.
export const raiseRequest = async (
    deps: Pick<CardDeps, "observe" | "cards" | "awaiting">,
    run: LiveCard,
    raised: (requestId: string) => AgentEvent,
    signal: AbortSignal = new AbortController().signal,
): Promise<SettledCard> => {
    const say = (event: AgentEvent): void => {
        run.push(event);
        deps.observe(run.conversationId, event);
    };
    const { id, wait } = deps.cards.create("permission", UNANSWERED, run.conversationId);
    say(await framedCard(deps.cards, raised(id)));
    deps.awaiting(run.conversationId, "permission", id);
    const settled = await wait(signal);
    say(settled.resolved);
    return settledCard(settled, { requestId: id, say });
};

/** The same card drawn in a turn's own stream, which waits on it until it settles. `alwaysAsks`: "allow everything" does not answer it. */
export async function* streamRequest(
    cards: Pick<ParkedCards, "create">,
    raised: (requestId: string) => AgentEvent,
    alwaysAsks: boolean,
    signal: AbortSignal,
): AsyncGenerator<AgentEvent, SettledCard> {
    const { id, wait } = cards.create("permission", UNANSWERED, undefined, { alwaysAsks });
    yield raised(id);
    const settled = await wait(signal);
    // Every parked card owes the stream its resolution frame, for a replayed transcript and an honest wait time.
    yield settled.resolved;
    // Nothing follows a card here: the stream it was drawn in has moved on.
    return settledCard(settled, { requestId: id, say: () => undefined });
}
