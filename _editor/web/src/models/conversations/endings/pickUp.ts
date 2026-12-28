import type { HandoffMode, HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { HeldEnding, RetryLadder, TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import type { AgentProvider, QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import type { TurnEnding } from "@intentic/sandbox-contract/events/transcript";
import { type ChatState, offerOf } from "@intentic/sandbox-contract/schemas/chat-state";
import { formatClock, formatWeekdayTime } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { SendLater } from "../drafts/sendLater";
import { accountName } from "../../providers/accountName";
import { formatReset, formatWait } from "../../providers/usage/usageStatus";

// One state for every turn ending that leaves finished work behind a live session. `reason` is the wall, `readyAt` a
// spent allowance's honest reopen time, `nextAt` the instant the daemon's own booking fires. Excludes endings that need
// a real fix (a dead credential, an unsupported model): those re-fail on press by construction, so no offer beats a bad
// one.
//
// What is deliberately NOT here: whether anything is armed. That is the conversation's answer to this ending's one
// question (turnBreak.ts), read the same way by every surface — which is what stops a frame saying "scheduled" while a
// switch elsewhere says off. `booked` is not that answer either: it is what the daemon made of it, read only for when.

export interface PickUp {
    /** Which wall left the work here; `flagged` is the one no standing answer covers, asked about each time. */
    readonly reason: HeldEnding;
    /** When the named allowance is due to reopen (ms); only a spent allowance has one. */
    readonly readyAt?: number;
    /** When the daemon's own booking fires (ms), as the sandbox stated it; absent means it fires on the next pass. */
    readonly nextAt?: number;
    /**
     * A spent allowance's held turn is on the daemon's books to go by itself (the ending's `scheduled`), so `nextAt` says
     * when, and one past or never named goes on the next pass.
     */
    readonly booked?: true;
    /** An outage that is this sandbox's own: its internet connection dropped, so the turn waits for that and not for its provider. */
    readonly offline?: true;
    /** How far a laddered wall's automatic re-runs have got (an outage's breaker, a stopped turn's rungs). */
    readonly retries?: RetryLadder;
    // The daemon is holding the turn itself, so the press re-runs it rather than sending a message. `ran` says whether
    // the held turn got anywhere before it was refused, since a blanket "work kept" was wrong for the common case of a
    // turn refused before its first request.
    readonly held?: HeldTurn;
    /**
     * Until when (ms, this browser's clock) the press stays shut after a spent allowance refused a turn before it ran:
     * pressing again at once is refused the same way, and seven presses in two minutes each came back "nothing ran".
     */
    readonly coolUntil?: number;
}

// The held turn as the daemon describes it, shared by the failure frame and the record's ending.
// `contextTokens`/`handoffTokens` are what each way back costs (re-read the session vs. pay only the hand-off);
// `moving` means the owner's policy is already relocating the turn. `handoff` is the choice of how a spent allowance's
// held turn continues once its cache is cold (carry the session, trim it, or summarise it), with the sandbox's suggestion
// and the person's pick; absent where there is only one way on.
export interface HeldTurn {
    readonly ran: boolean;
    readonly contextTokens?: number;
    readonly handoffTokens?: number;
    readonly moving?: string;
    readonly handoff?: HandoffOffer;
    // Only a press sends it again: the turn reached its own ceiling or ended incomplete, and no standing answer re-runs it
    // (the daemon's held-turn.ts pressOnly), so the strip asks no question about it.
    readonly pressOnly?: boolean;
    // The sandbox killed it because memory ran out (turn-break.ts MemoryKillMarkSchema). It is held as a stop, but the
    // stop's answer never moves it: what does is the conversation's answer to a memory kill, which the strip asks instead.
    readonly memoryKill?: boolean;
}

/** What a Continue press was made on: how the pane said the turn ended, and the sandbox's name for that offer, which it
 *  sends back so a press made on an older picture starts nothing. A sandbox that names none is sent none. */
export interface PressedOn {
    readonly pickUp: PickUp | undefined;
    readonly offer?: string | undefined;
}

/** What a Continue press may say about how it goes on: keep the session across an account move, and which hand-off. */
export interface ContinueOptions {
    readonly carry?: boolean;
    readonly handoff?: HandoffMode;
    /** Tries the refused account again (accessWall.ts): sent on it only where no other account can serve, held again if refused. */
    readonly retest?: true;
}

/** The hand-off the next send of a held turn uses: the person's pick, else the sandbox's suggestion. */
export const handoffPicked = (held: HeldTurn | undefined): HandoffMode | undefined =>
    held?.handoff === undefined ? undefined : (held.handoff.chosen ?? held.handoff.suggested);

// What the plain press pays, from the daemon's own numbers: a turn that ran resumes and re-reads its session, one
// refused at the door pays only the hand-off, and one with a choice of hand-offs pays what the picked one starts from.
// Undefined when the daemon measured none of it.
export type PressCost =
    | { readonly kind: `reread`; readonly tokens: number }
    | { readonly kind: `handoff`; readonly tokens: number }
    | { readonly kind: `trim`; readonly tokens: number }
    | { readonly kind: `summary`; readonly tokens: number };

export const pressCost = (held: HeldTurn | undefined): PressCost | undefined => {
    if (held === undefined) {
        return undefined;
    }
    const picked = handoffPicked(held);
    if (picked === `trim` && held.handoff?.trim !== undefined) {
        return { kind: `trim`, tokens: held.handoff.trim.tokens };
    }
    if (picked === `summary` && held.handoff?.summary !== undefined) {
        return { kind: `summary`, tokens: held.handoff.summary.tokens };
    }
    if (held.ran) {
        return held.contextTokens === undefined ? undefined : { kind: `reread`, tokens: held.contextTokens };
    }
    return held.handoffTokens === undefined ? undefined : { kind: `handoff`, tokens: held.handoffTokens };
};

// How the sandbox says the turn ended (AgentSummary.chat's `ending`, and the same one on the conversation's record), with
// the wire's seconds turned into the client's milliseconds once, here. A spent allowance's `scheduled` rides along as
// `booked`, since `nextAt` is named only while it is still ahead: without it, a booking already due would read as nothing
// booked.
export const pickUpOf = (ending: TurnEnding): PickUp => {
    const pickUp: PickUp = {
        reason: ending.reason,
        ...(ending.resetsAt === undefined ? {} : { readyAt: ending.resetsAt * 1_000 }),
        ...(ending.nextAt === undefined ? {} : { nextAt: ending.nextAt * 1_000 }),
        ...(ending.offline === undefined ? {} : { offline: ending.offline }),
        ...(ending.retries === undefined ? {} : { retries: ending.retries }),
        ...(ending.held === undefined ? {} : { held: ending.held }),
    };
    return ending.reason === `limit` && ending.scheduled === true ? { ...pickUp, booked: true } : pickUp;
};

/**
 * How the last turn ended, for a chat whose card offers to go on from it: the ending, resting while the offer says a press
 * would only be refused the same way (its instant put on this browser's clock, `offset` ahead of the sandbox's). None where
 * the sandbox takes no Continue, or where the ending names nothing to go on from.
 */
export const pickUpOfChat = (chat: ChatState, offset = 0): PickUp | undefined => {
    const offer = offerOf(chat, `continue`);
    if (offer === undefined || chat.ending === undefined) {
        return undefined;
    }
    const pickUp = pickUpOf(chat.ending);
    return offer.restsUntil === undefined ? pickUp : { ...pickUp, coolUntil: offer.restsUntil + offset };
};

// Whether the press is resting after a refusal (PickUp.coolUntil).
export const pickUpCooling = (pickUp: PickUp, now: number = Date.now()): boolean => pickUp.coolUntil !== undefined && now < pickUp.coolUntil;

/**
 * What the sandbox's own words waiting here wait for: the turn a spent allowance holds, and so the instant it reopens, or
 * the time somebody gave that turn instead (`booked`, bookings.ts appointmentOf), while nobody typed anything that waits.
 * The client's reading of the daemon's rule (queue-waits.ts, heldBehindLimit): a turn opened before then is refused at the
 * door and would take the held work's place, so a watch's report or an agent's word goes with the held turn. Until then
 * nothing lets them go early, so no press may offer that. Undefined when what waits goes the ordinary way.
 */
export const wakesHeldUntil = (
    pickUp: PickUp | undefined,
    waiting: readonly QueuedMessage[],
    now: number = Date.now(),
    booked?: SendLater,
): SendLater | undefined => {
    if (pickUp?.reason !== `limit` || pickUp.held === undefined || waiting.length === 0 || waiting.some((message) => message.voice === `person`)) {
        return undefined;
    }
    if (booked !== undefined) {
        return booked;
    }
    return pickUp.readyAt === undefined || pickUp.readyAt <= now ? undefined : { kind: `at`, at: pickUp.readyAt };
};

// Past this, a wall-clock time reads better than a countdown nobody can act on; under it, the relative wait wins.
const CLOCK_FROM_MS = 90 * 60 * 1_000;

/**
 * A turn only a press sends again, so no answer to its wall's question would and none is asked: a stop held for one
 * (HeldTurn.pressOnly), or a spent allowance's turn the sandbox holds nothing of and booked nothing for. That one read
 * "back about 16 min" alone, which was taken for when it goes again.
 */
export const waitsForPress = (pickUp: PickUp | undefined): boolean =>
    (pickUp?.reason === `stopped` && pickUp.held?.pressOnly === true) || (pickUp?.reason === `limit` && pickUp.held === undefined && pickUp.booked !== true);

/**
 * A stopped turn memory killed (HeldTurn.memoryKill): the wall whose question it is asked is `memoryKill`, not the
 * stop's. Before the mark the strip offered the stop's answers, which set a ladder this hold never climbs, so a reader
 * who picked "retry" saw the pill move and nothing come back, while the answer that did decide it went unasked.
 */
export const memoryKilled = (pickUp: PickUp | undefined): boolean => pickUp?.reason === `stopped` && pickUp.held?.memoryKill === true;

// A held turn is always pressable, whatever the reset says: disabling it protected against a re-fail that costs nothing
// (the daemon's own fire is idempotent), while a dead button next to a countdown just pushed the user to type the word
// by hand instead. Only endings with nothing held still gate on the reset, where a press really would append a message.
// The one exception is the short rest after a refusal where nothing ran (coolUntil), which the status line explains.
export const pickUpReady = (pickUp: PickUp, now: number = Date.now()): boolean =>
    !pickUpCooling(pickUp, now) && (pickUp.held !== undefined || pickUp.readyAt === undefined || pickUp.readyAt <= now);

/**
 * An instant as every surface says it: a countdown while close, the weekday and time plus the wait once far off. One
 * helper, because the same reset rendered two ways in two rows of the same card ("back at Sun 08:20" over "in about 244
 * min") is how a reader concludes there are two different waits.
 */
export const pickUpWhen = (at: number, now: number = Date.now()): string =>
    at - now >= CLOCK_FROM_MS
        ? t(`chat.turnBreak.whenFar`, { clock: formatReset(Math.round(at / 1_000), now), wait: formatWait(Math.round(at / 1_000), now) })
        : t(`chat.turnBreak.whenNear`, { wait: formatWait(Math.round(at / 1_000), now) });

// Whether pickUpShort says an instant as a wait ("40m") rather than a clock: what picks "in" over "at" around it.
const shortIsWait = (at: number, now: number): boolean => Math.ceil((at - now) / 60_000) < 90;

// The narrowest honest label for an instant, for a button with room for a few characters: minutes while close, the
// clock later today, the weekday past that. The longer sentence (pickUpWhen) belongs in the tooltip beside it.
export const pickUpShort = (at: number, now: number = Date.now()): string => {
    const minutes = Math.ceil((at - now) / 60_000);
    if (shortIsWait(at, now)) {
        return t(`chat.composerIntent.inMinutes`, { minutes: Math.max(1, minutes) });
    }
    return new Date(at).toDateString() === new Date(now).toDateString() ? formatClock(at) : formatWeekdayTime(at);
};

/** The "at" and the "in" form of one sentence about a reopen, each given the instant as pickUpShort words it. */
export interface ReopenPhrases {
    readonly at: (when: string) => string;
    readonly in: (when: string) => string;
}

/**
 * A press that goes at an instant, worded around pickUpShort: "Continue at 02:00", "Continue in 40m". Each caller words
 * the two forms with its own `t()` calls, so every press that waits for a reopen reads the same way and each message is
 * asked for where the i18n check can see it.
 */
export const atReopenPhrase = (phrases: ReopenPhrases, at: number, now: number = Date.now()): string =>
    (shortIsWait(at, now) ? phrases.in : phrases.at)(pickUpShort(at, now));

// The strip's one status line: what happened, and what survived. Built here rather than in the template so the wording
// is tested directly and the several endings can't drift apart. What happens NEXT is deliberately not in it — that is
// the control's own business, one line below, and saying it twice is what put two clocks on one card.

// The one thing a reader can't check themselves: whether the held turn got anywhere before the wall.
const survived = (pickUp: PickUp): boolean => pickUp.held?.ran !== false;

// Said out loud since a ladder spending the user's allowance unwatched owes an account of itself; nothing before its
// first re-run.
const retriedSoFar = (pickUp: PickUp): string =>
    pickUp.retries === undefined || pickUp.retries.made === 0 ? `` : ` · ${t(`chat.turnBreak.retriedOf`, { ...pickUp.retries })}`;

// Nothing carries it on by itself, which the line says rather than leaving a reader to wait for it.
const pressed = (pickUp: PickUp): string => (waitsForPress(pickUp) ? ` · ${t(`chat.turnBreak.waitsForPress`)}` : ``);

// When a spent allowance is back, in the same words for the wall that stopped the turn and the one in its way now.
const allowanceBack = (at: number | undefined, now: number): string =>
    at === undefined || at <= now ? `` : ` · ${t(`chat.turnBreak.allowanceBack`, { when: pickUpWhen(at, now) })}`;

/**
 * `spentUntil` is when the account the press would run on reopens (ms), while it reads spent with that still ahead: the
 * wall actually in the way now, whatever stopped the turn. A limit ending already says its own reopen; any other ending
 * says this one beside what happened, since a turn that stopped short on a spent account cannot go on before it either.
 */
export const pickUpStatus = (pickUp: PickUp, now: number = Date.now(), spentUntil?: number): string => {
    if (pickUp.reason === `limit`) {
        return limitStatus(pickUp, now);
    }
    return `${originStatus(pickUp)}${allowanceBack(spentUntil, now)}`;
};

// What happened, for every ending but a spent allowance.
const originStatus = (pickUp: PickUp): string => {
    if (pickUp.reason === `flagged`) {
        return survived(pickUp) ? t(`chat.turnBreak.flaggedStatusKept`) : t(`chat.turnBreak.flaggedStatus`);
    }
    if (pickUp.offline === true) {
        return t(`chat.turnBreak.offlineStatus`);
    }
    if (pickUp.reason === `outage`) {
        return `${t(`chat.turnBreak.outageStatus`)}${retriedSoFar(pickUp)}`;
    }
    // A stop memory killed says so: "stopped short" read as a hung runtime or a crash, beside the memory kill's own
    // question and its "once memory frees up", and left the reader to work out that memory was the cause. Its count is
    // the memory kill's re-runs (memory-death.ts), so the same suffixes follow it.
    const head = memoryKilled(pickUp) ? t(`chat.turnBreak.memoryKillStatus`) : t(`chat.turnBreak.stoppedStatus`);
    return `${head}${retriedSoFar(pickUp)}${pressed(pickUp)}`;
};

// Limit reached comes in two shapes: work kept (hit mid-flight) or nothing ran (spent before the first request);
// claiming survival for both undermines trust in this line. The reset instant is stated, not promised ("allowance back",
// not "not before"): it's the provider's own guess and is routinely wrong in the useful direction, which is why a press
// stays live ahead of it.
const limitStatus = (pickUp: PickUp, now: number): string => {
    const head = survived(pickUp) ? t(`chat.turnBreak.limitStatusKept`) : t(`chat.turnBreak.limitStatusRefused`);
    // No instant published (Z.ai, Grok, Cursor) is said as such, rather than left for "shortly" to imply one.
    const due = pickUp.readyAt === undefined ? ` · ${t(`chat.turnBreak.resetUnknown`)}` : allowanceBack(pickUp.readyAt, now);
    const resting = pickUpCooling(pickUp, now) ? ` · ${t(`chat.turnBreak.coolingDown`)}` : ``;
    return `${head}${due}${resting}${pressed(pickUp)}`;
};

/**
 * What the chosen answer will actually do, in one line under the control, or nothing while the answer is `wait` — the
 * selected chip already says that, and a line repeating it is the second strip all over again. Reads the answer rather
 * than the frame, so it changes the instant the reader changes their mind.
 */
export const pickUpNext = (pickUp: PickUp, policy: TurnBreakPolicy, now: number = Date.now(), provider?: AgentProvider): string | undefined => {
    // A booked move fires on the next pass and names its destination, an account of `provider`, instead of an hour.
    if (pickUp.held?.moving !== undefined) {
        const account = provider === undefined ? undefined : accountName(provider, pickUp.held.moving);
        return account === undefined ? t(`chat.turnBreak.movingNowAnother`) : t(`chat.turnBreak.movingNow`, { account });
    }
    // Only a press sends it: nothing goes by itself, whatever the answer says.
    if (policy === `wait` || waitsForPress(pickUp)) {
        return undefined;
    }
    // A memory kill goes once memory has stayed free, which has no instant to name, and climbs no ladder: its re-runs are
    // capped by the daemon (MEMORY_KILL_RERUNS), which holds the one past the cap for a press and says so on the frame.
    if (memoryKilled(pickUp)) {
        return t(`chat.turnBreak.goesWhenRoom`);
    }
    // A lost connection has no instant to name either, and spends no tries: the turn goes once it is back.
    if (pickUp.offline === true) {
        return t(`chat.turnBreak.goesWhenOnline`);
    }
    const at = pickUp.nextAt ?? pickUp.readyAt;
    // A laddered retry counts its tries; an allowance reopening is a one-shot appointment, with nothing to count.
    if (pickUp.retries !== undefined) {
        return ladderNext(pickUp.retries, at, now);
    }
    if (pickUp.reason === `limit`) {
        return limitNext(pickUp, now);
    }
    return goesWhen(at, now);
};

// Goes by itself at `at`, or shortly once that is past or was never named.
const goesWhen = (at: number | undefined, now: number): string =>
    at === undefined || at <= now ? t(`chat.turnBreak.goesSoon`) : t(`chat.turnBreak.goesAt`, { when: pickUpWhen(at, now) });

// A booked spent allowance goes when the daemon's pass says (`nextAt`), which is later than the reset where the account
// it goes on is still spent then, and one already due goes on the next pass: booked is never "never". A sandbox older
// than that instant states the booking alone, which it fires at the reset. An answer not booked yet (just chosen, the
// roster not caught up) says what it would do: go at the reset. One with no published reset has nothing to book against
// (classify-failure.ts arms only a known instant), so nothing goes by itself: "shortly" there was a promise no clock kept.
const limitNext = (pickUp: PickUp, now: number): string => {
    if (pickUp.booked === true) {
        return goesWhen(pickUp.nextAt ?? pickUp.readyAt, now);
    }
    return pickUp.readyAt === undefined ? t(`chat.turnBreak.goesNever`) : goesWhen(pickUp.readyAt, now);
};

// A spent ladder books nothing, whatever the answer says: the press is the only way on, and the line says so.
const ladderNext = (retries: RetryLadder, at: number | undefined, now: number): string => {
    if (retries.made >= retries.max) {
        return t(`chat.turnBreak.ladderSpent`, { max: retries.max });
    }
    const attempt = { attempt: retries.made + 1, max: retries.max };
    return at === undefined || at <= now
        ? t(`chat.turnBreak.nextTrySoon`, attempt)
        : t(`chat.turnBreak.nextTry`, { ...attempt, when: pickUpWhen(at, now) });
};
