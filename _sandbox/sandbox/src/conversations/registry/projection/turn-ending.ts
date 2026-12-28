import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { type AgentPress, NO_PRESS } from "@intentic/sandbox-contract/schemas/agent-press";
import { chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import type { ChatOffer, ChatState } from "@intentic/sandbox-contract/schemas/chat-state";
import { failureCourseOf } from "@intentic/sandbox-contract/policy/failure-codes";
import { MEMORY_KILL_RERUNS, RETRY_LADDER_TRIES } from "@intentic/sandbox-contract/schemas/turn-break";
import type { TurnEnding } from "@intentic/sandbox-contract/events/transcript";
import { OUTAGE_MAX_ATTEMPTS, providerOutage } from "../../../usage/serviceability/provider-health.js";
import { type ConversationState, type HeldRecord, resting } from "../../actor/conversation-state.js";
import { holdOf, waitingOf } from "../../actor/conversation-queue.js";
import { heldReopen } from "../../actor/limit-booking.js";
import { heldProvider } from "../../actor/next/retry-booking.js";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";

/* HOW A CONVERSATION'S LAST TURN ENDED, AS A PRESS MOVES IT ON: stopped, out of allowance, a provider outage, or flagged.
   One reading, over the card's own fields and the turn the conversation's actor holds, read in two places: the card,
   whose `press` every chat window's strip follows (agents-registry.ts summaryOf), and the record, whose `ending` a tab
   opened later offers (the transcript route). Each window used to build its own from the live error frame it happened to
   watch, so a card in Finished stood beside a composer still offering a limit's Continue (2026-11-01, true-pine-bgzz),
   and a reloaded window lost its strip or kept a stale one. The card's `chat` (chatOf) is the same reading once more, with
   what a chat shows and which presses work around it. */

/** The card's own fields an ending is read off: the projected status, never the stored ending, and the failure it reports. */
export type EndingFacts = Pick<AgentSummary, "status" | "failureCode" | "failureRepeats" | "limitResetsAt" | "next">;

// Whether the held turn ran, what each way of moving on costs, where it is moving (the account the card's own re-run
// names, so never one the conversation's answer is not sending it to), whether only a press
// sends it again, and whether memory killed it: the frame says so where it dresses the kill (memory-death.ts), and the
// card's press, which every window's strip follows over the frame, has to say it too, or a window would ask the stop's
// question of a turn the stop's answer never moves. A restart memory caused writes no frame at all (memory-restart.ts),
// so for its cut turns the press is the only place it is said.
const heldEnding = (held: HeldRecord, { next }: Pick<EndingFacts, "next">): NonNullable<TurnEnding["held"]> => ({
    ran: held.ran,
    ...opt("contextTokens", held.contextTokens),
    ...opt("handoffTokens", held.handoffTokens),
    ...opt("moving", next?.kind === "rerun" ? next.onto : undefined),
    ...opt("handoff", held.handoff),
    ...opt("pressOnly", held.pressOnly === true ? true : undefined),
    ...opt("memoryKill", held.memoryKill === undefined ? undefined : true),
});
// How far the automatic re-runs got, once any has gone: a stopped turn's rungs, a memory kill's own count, or an outage's
// tries of its provider. One held for a press alone climbs nothing, whatever the conversation's count says (held-turn.ts
// pressOnly), but for a memory kill, whose count is why it waits for one.
const retriesOf = (held: HeldRecord): TurnEnding["retries"] => {
    if (held.reason === "outage") {
        // Waiting for the internet spends none of them.
        if (held.offline === true) {
            return undefined;
        }
        const attempt = providerOutage(heldProvider(held))?.attempt ?? 0;
        return attempt > 0 ? { made: attempt, max: OUTAGE_MAX_ATTEMPTS } : undefined;
    }
    if (held.memoryKill !== undefined) {
        return held.memoryKill.reruns > 0 ? { made: held.memoryKill.reruns, max: MEMORY_KILL_RERUNS } : undefined;
    }
    return held.reason === "stopped" && held.pressOnly !== true && held.tries > 0 ? { made: held.tries, max: RETRY_LADDER_TRIES } : undefined;
};
// The live hold, never a summary flag: a restart clears the hold, so only it backs a re-run rather than a message.
const heldOn = (held: HeldRecord | undefined, card: Pick<EndingFacts, "next">): Pick<TurnEnding, "held" | "retries"> =>
    held === undefined ? {} : { held: heldEnding(held, card), ...opt("retries", retriesOf(held)) };
// The card's re-run, as the ending states it (`scheduled`, and `nextAt` in epoch s only while it is still ahead, since a
// re-run already due goes on the next pass, which is "now" to a reader): the card's own `next`, never a reading of its own.
const rerunOf = (card: Pick<EndingFacts, "next">, now: number): Pick<TurnEnding, "scheduled" | "nextAt"> => {
    const next = card.next?.kind === "rerun" ? card.next : undefined;
    return next === undefined ? {} : { scheduled: true, ...opt("nextAt", next.at > now ? Math.ceil(next.at / 1000) : undefined) };
};

// An outage's hold runs on nothing the reader weighs (it cost nothing, and its session goes on), so only its tries are said.
const outageEnding = (card: Pick<EndingFacts, "next">, held: HeldRecord | undefined, now: number): TurnEnding => ({
    reason: "outage",
    ...opt("offline", held?.offline),
    ...opt("retries", held?.reason === "outage" ? retriesOf(held) : undefined),
    ...rerunOf(card, now),
});

const failureEnding = (card: EndingFacts, held: HeldRecord | undefined, now: number): TurnEnding | undefined => {
    if (card.failureCode === "rate_limit") {
        return { reason: "limit", ...opt("resetsAt", card.limitResetsAt), ...heldOn(held, card), ...rerunOf(card, now) };
    }
    if (card.failureCode === "provider-outage") {
        return outageEnding(card, held, now);
    }
    // Held for the person to route, the one coded failure a press answers: the same model again, or another.
    if (card.failureCode === "safeguard-flagged") {
        return { reason: "flagged", ...heldOn(held, card) };
    }
    // Stopped work with nothing to repair (a death nothing coded, a turn at its own ceiling or ended incomplete: the
    // `carry` course, failure-codes.ts), so the press just carries on. Any other code names something to repair first,
    // so no offer beats a press that would only re-fail. Nor does one on a failure that has already come back the same
    // with nothing run (failureRepeats): the chat offers the ways out instead (2026-11-05, twenty presses into one wall).
    return failureCourseOf(card.failureCode) === "carry" && card.failureRepeats === undefined
        ? { reason: "stopped", ...heldOn(held, card), ...rerunOf(card, now) }
        : undefined;
};

/**
 * How the last turn ended, as a press moves it on; undefined when nothing is there to continue. Off the projected status
 * (a Stop or a killed daemon reads `stopped`/`interrupted`; a resumed, landed or overtaken turn reports no failure), with
 * the reasons stop and kill don't cover (a spent allowance, an outage); a failure to repair first offers nothing.
 */
export const turnEndingOf = (card: EndingFacts, held: HeldRecord | undefined, now: number = Date.now()): TurnEnding | undefined => {
    if (card.status === "stopped" || card.status === "interrupted") {
        return { reason: "stopped" };
    }
    return card.status === "error" ? failureEnding(card, held, now) : undefined;
};

/** The card's press (AgentSummary.press): carry on from that ending, or nothing, said as such. */
export const pressOf = (card: EndingFacts, held: HeldRecord | undefined, now: number = Date.now()): AgentPress => {
    const ending = turnEndingOf(card, held, now);
    return ending === undefined ? NO_PRESS : { kind: "continue", ending };
};

/** The record's `ending` (the transcript route): the card's own press, so the two cannot say different things. */
export const endingOf = (deps: Pick<Services, "agents">, id: string): TurnEnding | undefined => {
    const press = deps.agents.get(id)?.press;
    return press?.kind === "continue" ? press.ending : undefined;
};

/* WHILE THE SANDBOX BRINGS A TURN BACK the card reads `resuming` and has no failure on it, so the ending is read off the
   hold it is brought back from. What the sandbox repairs by itself (an expired sign-in, a session past its window, a turn
   the door kept) is no ending a person answers, and says none. */
const returningEnding = (card: EndingFacts, held: HeldRecord | undefined, now: number): TurnEnding | undefined => {
    switch (held?.reason) {
        case "outage":
            return outageEnding(card, held, now);
        case "limit":
            return { reason: "limit", ...opt("resetsAt", heldReopen(held)), ...heldOn(held, card), ...rerunOf(card, now) };
        case "stopped":
        case "flagged":
            return { reason: held.reason, ...heldOn(held, card), ...rerunOf(card, now) };
        default:
            return undefined;
    }
};

// How long pressing Continue again is refused the same way, after a spent allowance turned a turn away before it ran.
const REFUSED_REST_MS = 60_000;

/** The Continue this conversation would take now (agent.run `continues`, which reads the same facts): none while a turn has
 *  it, while its refused sign-in is being renewed, and where words a refusal holds are what a press sends (queueResume). */
const continueOf = (state: ConversationState | undefined, now: number = Date.now()): Omit<ChatOffer, "kind"> | undefined => {
    const held = state?.resume.held;
    const taken = state !== undefined && !resting(state);
    const wordsFirst = state !== undefined && held === undefined && holdOf(state.queue) === "refused" && waitingOf(state.queue).length > 0;
    if (taken || held?.reason === "auth" || wordsFirst) {
        return undefined;
    }
    const restsUntil = held?.reason === "limit" && !held.ran ? held.recordedAt + REFUSED_REST_MS : undefined;
    // Before any turn began here since the sandbox started, the ending is the one its record kept.
    return { id: state?.turn.run ?? "recorded", ...opt("restsUntil", restsUntil !== undefined && restsUntil > now ? restsUntil : undefined) };
};

/** What this conversation's chat shows and which presses work (AgentSummary.chat), by the one rule for it (chat-state.ts). */
export const chatOf = (card: EndingFacts, state: ConversationState | undefined, coming: boolean, now: number = Date.now()): ChatState => {
    const running = state?.phase.kind === "running" ? state.phase : undefined;
    const held = state?.resume.held;
    return chatStateOf({
        status: card.status,
        next: card.next,
        ending: card.status === "resuming" ? returningEnding(card, held, now) : turnEndingOf(card, held, now),
        run: running?.run,
        asks: running?.parked[0]?.requestId,
        continues: coming ? undefined : continueOf(state, now),
    });
};
