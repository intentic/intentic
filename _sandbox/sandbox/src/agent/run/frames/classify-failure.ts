import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { climbsStopLadder, endsTurn, failureCourseOf } from "@intentic/sandbox-contract/policy/failure-codes";
import type { ResumeReason } from "@intentic/sandbox-contract/events/resume";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { breakArmed, RETRY_LADDER_TRIES, type TurnBreak, type TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import type { ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { TodoItem } from "@intentic/sandbox-contract/events/requests";
import type { LimitWay, limitWayOf } from "../../models/limit-way.js";
import { isKeyRefusalText, isUnmeteredAllowanceText, mentionsSpentAllowance } from "../../../engines/failure-sentences.js";
import { latestOf, namedPeriod, namedReset } from "../../../usage/reset-sentences.js";
import { OUTAGE_MAX_ATTEMPTS, type OutageState } from "../../../usage/serviceability/provider-health.js";
import type { VerificationStanding } from "../../verification/agent-verification.js";
import type { RefreshOptions } from "../../../usage/headroom.js";
import type { RefusalReport } from "../../../usage/refusal-ends.js";
import { opt } from "../../../opt.js";
import { remintEarned, type RoutedTurn, type TurnInput } from "../../../seams/turn-starter.js";
import type { HeldTurn } from "../turn/holds/held-turn.js";
import type { AgentRequest } from "../../providers/agent-request.js";
import { heldReopensAt } from "../../../conversations/actor/limit-booking.js";
import type { Attribution } from "./frame-decorators.js";
import { withClause } from "./frame-clause.js";
import { refusedModelOf, refusingAccount, routedTurn, throttleAsOutage } from "./limits/limit-cause.js";
import { dressedForMemory, type MemoryDeath } from "./memory-death.js";
import { namedVerification } from "./verification-sentence.js";

// One failure frame, classified read-only: the frame the window reads, the records to file, its log line and its hold.

export type ErrorFrame = Extract<AgentEvent, { kind: "error" }>;

// How much of a failure's sentence the ledger and the log keep: enough for any refusal, short enough to stay readable.
export const ERROR_MESSAGE_CHARS = 400;

// Codes with a durable trace elsewhere; logging them at `error` would drown the unclassified failures.
const HANDLED_FAILURE_CODES: ReadonlySet<string> = new Set([
    "rate_limit",
    "provider-outage",
    "claude-token-refused",
    "claude-not-entitled",
    // Filed against the account (provider-refusals.json, refused outright), so placement and the spawn gate skip it.
    "account-not-entitled",
    // Kept against the account (translator-verification.ts), so placement skips it until the provider says it is clear.
    "account-not-verified",
    // Filed against the account's plan for that model (provider-refusals.json, `plan`); happens once per account, since the
    // picker stops offering it once every account was refused, and an unnamed turn passes over the ones that were.
    "model-unavailable",
    // Kept as the conversation's ending, so its next turn moves onto the sign-in the key is filed under (key-move.ts).
    "key-refused",
    // The provider's classifier, not this sandbox: held for a person with the vendor's own words.
    "safeguard-flagged",
]);

// Codes filed as a durable refusal against the provider, whose `kind` reads the sentence rather than the code.
const REFUSING_CODES: ReadonlySet<string> = new Set(["rate_limit", "claude-token-refused", "claude-not-entitled", "account-not-entitled"]);

// Codes that refuse the account itself rather than one model's allowance.
const ENTITLEMENT_CODES: ReadonlySet<string> = new Set(["claude-not-entitled", "account-not-entitled"]);

// Everything classifying one failure frame reads, as it stood when the frame arrived.
export interface FailureContext {
    // A conversation's turn, or a sealed helper request, which has none and holds nothing (sealed/sealed-request.ts).
    readonly turn: RoutedTurn<TurnInput>;
    readonly turnId: string;
    // The detached run carrying the turn, whose id the transcript's rows carry; absent for a turn with no run.
    readonly run?: string | undefined;
    readonly provider: AgentProvider;
    // The model the request resolved to, which is what a refusal is filed against.
    readonly model: string | undefined;
    // The account serving the turn; undefined for a routed turn, whose requests the gateway places one by one.
    readonly account: string | undefined;
    readonly attribution: Attribution;
    readonly sessionId: string | undefined;
    // Whether the provider answered before this frame: `ran` on every hold this frame promises.
    readonly answered: boolean;
    // A spawned child's turn: how far off a reset it is still booked to re-run by itself (children.ts
    // childRerunHorizonMs), since nobody watches it; undefined for every other turn, which has no horizon.
    readonly childRerunHorizonMs?: number | undefined;
    // Whether this turn re-ran a held one, its session carried onto another account than the one it was held on.
    readonly carriedOff?: boolean | undefined;
    // The way on this turn kept from the held turn it replaced, for a refusal that runs nothing to keep in turn (handoff-way.ts keptHandoffOf).
    readonly keptHandoff?: HandoffOffer | undefined;
    // Held at the door for a spent allowance (spent-door.ts): no request went out, so nothing is filed against the provider
    // (the records already say it, and a refusal filed now would only push its reopening out), and the session is as the last turn left it.
    readonly door?: boolean | undefined;
    // Killed for memory on a runner (failed-turn.ts `elsewhere`): held for a press alone, since the room it waits for is
    // that machine's, which nothing here can see come free.
    readonly pressOnly?: boolean | undefined;
    // The stored Claude credential a refusal of it would re-mint and re-run the turn on; undefined when none would be.
    readonly remint: HeldTurn["remint"];
    // The reset instant the stream last named, which outranks the frame's own and the account snapshot's.
    readonly limitReset: number | undefined;
    // The breaker's state after recording this outage; undefined unless the frame is one on a conversation.
    readonly outage: OutageState | undefined;
    // This sandbox has no internet, so the provider was never asked (failed-turn.ts): the turn waits for the connection.
    readonly offline?: boolean | undefined;
    readonly standing: VerificationStanding;
    readonly checklist: readonly TodoItem[] | undefined;
    readonly contextTokens: number | undefined;
    readonly now: number;
}

// The read-only questions a classification may ask, each only when the frame's code calls for it.
export interface FailureQueries {
    // This conversation's own answer for one ending, read the same way the resume pass will read it.
    readonly breakPolicy: (conversationId: string, ending: TurnBreak) => Promise<TurnBreakPolicy>;
    // When a spent allowance reopens by the account's snapshot or the translator's pool; `period` is the length of the
    // pool the vendor's sentence said ran out, whose own reset is then the answer.
    readonly reopensAt: (at: {
        readonly provider: AgentProvider;
        readonly model: string | undefined;
        readonly account: string | undefined;
        readonly period?: number;
    }) => Promise<number | undefined>;
    // When the sandbox's own standing word on this provider's model says the pool reopens (limit-reset.ts
    // standingReopensAt): the refusals on file for it, for a refusal nothing else can time.
    readonly standingReopensAt: (at: { readonly provider: AgentProvider; readonly model: string | undefined; readonly account: string | undefined }) => Promise<
        number | undefined
    >;
    readonly limitWay: (params: Parameters<typeof limitWayOf>[1]) => Promise<LimitWay | undefined>;
    // How many rungs the stop ladder has spent, and when its next would fire (undefined once it is spent).
    readonly stopLadder: (conversationId: string) => { readonly made: number; readonly nextAt: number | undefined };
    // The sign-ins of a routed provider's accounts benched until their owner verifies them on the provider's page.
    readonly awaitingVerification: (provider: AgentProvider) => Promise<readonly string[]>;
    // Whether memory killed a runtime that died under a conversation's turn (memory-death.ts); absent, every death is a stop.
    readonly memoryDeath?: (conversationId: string, turn: RoutedTurn<TurnInput>, now: number) => Promise<MemoryDeath | undefined>;
    // What the daemon's translator gateway made of this routed model's refusals since the request began
    // (translator-gateway.ts roundEnd): `spent`, filed under the account that gave it; `throttled`, handed back with nothing
    // filed, since no account's allowance was in question; `benched`, the translator's own bench handed back, every account
    // asked resting there, which each account's row carries already; undefined, it saw none of them.
    readonly gatewayRefused?: (provider: AgentProvider, model: string) => "spent" | "throttled" | "benched" | undefined;
    // Whether a stored Claude account now holds another token than `token`, minted since by this sandbox's own rotation.
    readonly tokenReplaced?: (account: string, token: string) => Promise<boolean>;
}

// A record a classification files; the turn performs each fire-and-forget, with its own named failure line.
export type FailureWrite =
    // A refusal for the one ledger: of the account or its allowance, or of a model its plan does not cover (`plan`), which
    // says nothing against the account, since the subscription serves its others fine.
    | { readonly kind: "provider-refusal"; readonly provider: string; readonly refusal: RefusalReport }
    // Re-measures what just refused while it is the freshest signal; unwatched, so a plan at its wall cannot spend the
    // read budget its own number depends on.
    | { readonly kind: "headroom-refresh"; readonly options: RefreshOptions }
    // The seat, not the credential: it signs in fine, but the org switched Claude Code off.
    | { readonly kind: "seat-refusal"; readonly account: string; readonly reason: string };

export interface FailurePlan {
    readonly frame: ErrorFrame;
    readonly writes: readonly FailureWrite[];
    // An unclassified failure logs at `error`; an already-filed refusal, and a warning the turn went on past, at `warn`.
    readonly log: { readonly level: "error" | "warn"; readonly message: "turn failed" | "turn refused" | "turn warned"; readonly fields: Record<string, unknown> };
    // What the turn is held as for a press or the resume pass; the frame promises exactly this hold.
    readonly held: HeldTurn | undefined;
}

// A named model, or undefined for none and for the wire's `""`, the catalog default.
const named = (model: string | undefined): string | undefined => (model === undefined || model === "" ? undefined : model);

// `kind` reads the sentence, not the code, which can disagree.
const refusalKind = (event: ErrorFrame): ProviderRefusal["kind"] => {
    if (event.code !== undefined && ENTITLEMENT_CODES.has(event.code)) {
        return "entitlement";
    }
    return event.code === "rate_limit" || mentionsSpentAllowance(event.message) ? "limit" : "auth";
};

/* The instant a spent allowance's refusal stands until, against every reading: the provider's own. Where its words
   decided the booking (an instant, or a pool it named by length, whose reset the reading holds), the same instant, so the
   listing and the spawn gate do not call a model ready before the turn they held would be. A loop's own instant
   (OpenCode's retry, capped at fifteen minutes) is filed only where nothing better is known: filed instead of the named
   pool's reset, a Kimi five-hour window two hours from reopening read as ready in fifteen minutes. A snapshot's guess is
   never filed: a reading with room after the refusal answers it, as it always has. */
const refusalReset = (event: ErrorFrame, context: FailureContext, reopening: Reopening | undefined): number | undefined => {
    if (reopening !== undefined) {
        return reopening.said || reopening.carried === true ? reopening.at : event.resetsAt;
    }
    return context.limitReset ?? latestOf(namedReset(event.message, context.now), event.resetsAt);
};

// The durable refusal a refusing code files, and the re-measure it owes. A plan with nothing to poll (Cursor's) has no
// other reading: this refusal, filed against the account and model, is what the next placement and the spawn gate read
// (2026-10-17: a Cursor account refusing `[role_forbidden]` took two children in a row before it was).
const refusalWrites = (event: ErrorFrame, context: FailureContext, reopening: Reopening | undefined, gateway: FailureQueries["gatewayRefused"]): FailureWrite[] => {
    if (event.code === undefined || !REFUSING_CODES.has(event.code) || context.door === true) {
        return [];
    }
    const { provider, now } = context;
    const account = refusingAccount(provider, context.turn.harness, context.account);
    const { account: _label, ...actor } = context.attribution;
    const model = named(context.model);
    // Routed turns have no account to name; the model, so the refusal reads the pool it spends.
    const kind = refusalKind(event);
    // A spent allowance keeps the provider's own "try again at", so the listing a parent reads next shows it spent
    // until then rather than whatever the forced re-read below reports.
    const refusal: RefusalReport = {
        at: now,
        kind,
        message: event.message,
        ...actor,
        account,
        model: refusedModelOf(provider, kind, model),
        ...opt("resetsAt", kind === "limit" ? refusalReset(event, context, reopening) : undefined),
        // An allowance no usage endpoint reads (Cursor's team spend limit, a free Grok account's cap): the refusal stands
        // against every reading (ProviderRefusal.unmetered). Codex's "send a request to your admin" is not one
        // (failure-sentences.ts).
        ...opt("unmetered", kind === "limit" && isUnmeteredAllowanceText(event.message) ? true : undefined),
    };
    const reread: FailureWrite = { kind: "headroom-refresh", options: { scope: { providers: [provider], ...opt("account", account) }, maxAgeMs: 0 } };
    // The gateway filed this spent allowance already, under the account that gave it, or handed back the translator's
    // bench, which each benched account's row carries (TranslatorAccount.cooldowns): the re-read is all that is owed. A
    // copy under no account would stand over every account of the provider, the ones with room included, until each was
    // re-read. A throttle it handed back never gets here: it is an outage by then (throttleAsOutage).
    const verdict = kind === "limit" && model !== undefined && routedTurn(provider, context.turn.harness) ? gateway?.(provider, model) : undefined;
    if (verdict === "spent" || verdict === "benched") {
        return [reread];
    }
    return [{ kind: "provider-refusal", provider, refusal }, reread];
};

// The records a frame files by its code alone, before anything is asked.
const filedWrites = (event: ErrorFrame, context: FailureContext, reopening: Reopening | undefined, gateway: FailureQueries["gatewayRefused"]): FailureWrite[] => {
    const model = named(context.model);
    // Not the key (dead, out of credit, removed): it refuses every model behind it alike, and hiding this one for a day kept
    // it off the list after a working key replaced the dead one (isKeyRefusalText).
    // Named for the account whose plan it was (2026-12-23): the turn knew it, and the file this used to go to had no place
    // for it, so one account's plan hid the model for every account of the provider for a day. A routed turn still
    // names none: its gateway asked every account before it handed this back, and keeps what each one's plan lacks itself
    // (translator-models.ts).
    const lacked = event.code === "model-unavailable" && !isKeyRefusalText(event.message) ? model : undefined;
    const account = refusingAccount(context.provider, context.turn.harness, context.account);
    const planRefusal: FailureWrite[] =
        lacked === undefined
            ? []
            : [{ kind: "provider-refusal", provider: context.provider, refusal: { at: context.now, kind: "plan", message: event.message, account, model: lacked } }];
    const seatRefusal: FailureWrite[] =
        event.code === "claude-not-entitled" && context.account !== undefined
            ? [{ kind: "seat-refusal", account: context.account, reason: event.message }]
            : [];
    return [...refusalWrites(event, context, reopening, gateway), ...planRefusal, ...seatRefusal];
};

const logLineOf = (code: ErrorFrame["code"]): Pick<FailurePlan["log"], "level" | "message"> => {
    if (!endsTurn(code)) {
        return { level: "warn", message: "turn warned" };
    }
    return code === undefined || !HANDLED_FAILURE_CODES.has(code) ? { level: "error", message: "turn failed" } : { level: "warn", message: "turn refused" };
};

const logOf = (event: ErrorFrame, context: FailureContext): FailurePlan["log"] => {
    return {
        ...logLineOf(context.offline === true ? "provider-outage" : event.code),
        fields: {
            turnId: context.turnId,
            ...opt("run", context.run),
            provider: context.provider,
            harness: context.turn.harness,
            ...opt("code", event.code),
            ...opt("offline", context.offline === true ? true : undefined),
            ...opt("model", context.model),
            ...context.attribution,
            ...opt("conversationId", context.turn.conversationId),
            ...opt("sessionId", context.sessionId),
            // `reason`, not `message`: the logger's own messageKey is `message` already.
            reason: event.message.slice(0, ERROR_MESSAGE_CHARS),
        },
    };
};

// The outage's own frame: when the breaker retries, which attempt this is, and whether a clock will re-run it unasked.
const outageFrame = (event: ErrorFrame, armed: boolean, outage: OutageState): ErrorFrame => {
    const retryAt = Math.round(outage.retryAt / 1000);
    return {
        ...event,
        autoResume: armed ? "scheduled" : "available",
        ...(armed ? { nextAt: retryAt } : {}),
        outage: { retryAt },
        retries: { made: outage.attempt, max: OUTAGE_MAX_ATTEMPTS },
    };
};

const NO_INTERNET = "The sandbox lost its internet connection.";

// A turn the lost connection ended, whatever its runtime made of that: held for the connection on the conversation's answer
// to an outage, with no try counted and no instant named, since no clock knows when it is back. The sandbox's own words
// stand in for the runtime's, which name a provider that was never reached; the log keeps those.
const dressOffline = async (event: ErrorFrame, context: FailureContext, conversationId: string, queries: FailureQueries): Promise<Dressed> => {
    const armed = breakArmed(await queries.breakPolicy(conversationId, "outage"));
    const frame: ErrorFrame = { ...event, code: "provider-outage", message: NO_INTERNET, own: true, offline: true, autoResume: armed ? "scheduled" : "available" };
    return { frame, held: { ...heldBase(context, conversationId), reason: "outage" as const, offline: true } };
};

// Who brings a held turn back: a booked move, the armed appointment, or an offer.
const autoResumeOf = (moving: boolean, schedulable: boolean, armed: boolean): ErrorFrame["autoResume"] => {
    if (moving) {
        return "scheduled";
    }
    if (!schedulable) {
        return undefined;
    }
    return armed ? "scheduled" : "available";
};

// The held turn as the frame states it: whether it ran, what each way on costs, where a policy is taking it.
const heldOf = (ran: boolean, way: LimitWay | undefined, moving: string | undefined): NonNullable<ErrorFrame["held"]> => ({
    ran,
    ...opt("contextTokens", way?.contextTokens),
    ...opt("handoffTokens", way?.handoffTokens),
    ...opt("moving", moving),
    ...opt("handoff", way?.handoff),
});

/* HOW FAR OFF A RESET A CHILD IS STILL WORTH HOLDING FOR. A child's parent waits on it, and was told "do not give the
   task to another agent meanwhile" for a quota that reopened next week (2026-10-17). Past its horizon, a child's spent
   turn is not booked to re-run by itself: it ends offering the reset, and its parent hears where else its work can go on.
   The horizon comes with the turn (childRerunHorizonMs in agent/subagents/child-records.ts): the sandbox's
   CHILD_RERUN_HORIZON_HOURS, six hours, so a five-hour window is waited out, or 90 minutes for a child with
   fallbacks, so it moves to them rather than waiting. */

// How far past the reset a child's re-run is booked: a margin for a reset that lands a little late, and a spread within it
// read off the conversation's id, so siblings refused together on one provider do not all go again in the same second.
const CHILD_RERUN_MARGIN_S = 15;
const CHILD_RERUN_SPREAD_S = 30;
export const childRerunAt = (resetsAt: number, conversationId: string): number => {
    let spread = 0;
    for (const char of conversationId) {
        spread = (spread * 31 + (char.codePointAt(0) ?? 0)) % (CHILD_RERUN_SPREAD_S + 1);
    }
    return resetsAt + CHILD_RERUN_MARGIN_S + spread;
};

// Dresses a spent-allowance frame with when it reopens, whether it is held, and whether a clock resumes it unasked;
// `autoResume` needs a held turn the pass would fire at its reset, read by the pass's own rule (limit-booking.ts) off the
// instant the hold is booked for: none for a child past its horizon, none for a reset already past at the refusal,
// which the pass never fires at. A booked move fires on the next pass, "now" to a reader, so it names no instant.
const limitFrame = async (
    queries: FailureQueries,
    event: ErrorFrame,
    limit: {
        readonly conversationId: string | undefined;
        readonly resetsAt: number | undefined;
        // What the hold is booked for (epoch s): the reset, a child's spread past it, or nothing.
        readonly booked: number | undefined;
        readonly held: boolean;
        readonly ran: boolean;
        readonly way: LimitWay | undefined;
        readonly now: number;
    },
): Promise<ErrorFrame> => {
    const { conversationId, resetsAt, held, ran, way } = limit;
    const schedulable = held && conversationId !== undefined && heldReopensAt({ reopensAt: limit.booked, recordedAt: limit.now }) !== undefined;
    // `move` implies the appointment, so anything but `wait` keeps it.
    const armed = schedulable ? breakArmed(await queries.breakPolicy(conversationId, "limit")) : false;
    const moving = held ? way?.move?.account : undefined;
    return {
        ...event,
        ...(held ? { held: heldOf(ran, way, moving) } : {}),
        ...opt("resetsAt", resetsAt),
        ...opt("autoResume", autoResumeOf(moving !== undefined, schedulable, armed)),
        ...opt("nextAt", moving === undefined && armed ? resetsAt : undefined),
    };
};

// A turn that stopped short with nothing to repair: the press re-runs the held turn rather than appending a message the
// user never typed, and the frame says whether a rung is already booked. A spent ladder reports the offer instead.
const stoppedFrame = async (
    queries: FailureQueries,
    event: ErrorFrame,
    stopped: { readonly conversationId: string; readonly ran: boolean; readonly contextTokens: number | undefined },
): Promise<ErrorFrame> => {
    const armed = breakArmed(await queries.breakPolicy(stopped.conversationId, "stopped"));
    const ladder = queries.stopLadder(stopped.conversationId);
    const nextAt = armed ? ladder.nextAt : undefined;
    return {
        ...event,
        held: { ran: stopped.ran, ...opt("contextTokens", stopped.contextTokens) },
        autoResume: nextAt === undefined ? "available" : "scheduled",
        ...opt("nextAt", nextAt === undefined ? undefined : Math.round(nextAt / 1000)),
        // Stated while armed and once any rung has gone, so the reader always knows how far the ladder got.
        ...(armed || ladder.made > 0 ? { retries: { made: ladder.made, max: RETRY_LADDER_TRIES } } : {}),
    };
};

// The frame's dressing, the turn it holds, and any record only the dressing could decide.
type Dressed = Pick<FailurePlan, "frame" | "held">;

const bare = (frame: ErrorFrame): Dressed => ({ frame, held: undefined });

// What every held turn carries, as the frame found it: each wall spreads it under its own reason and adds what only it
// knows, which the hold's type then checks against what that wall may carry (turn-resume.ts HeldTurn).
const heldBase = (context: FailureContext, conversationId: string) => ({
    input: { ...context.turn, conversationId },
    ...opt("sessionId", context.sessionId),
    ran: context.answered,
});

// A spent allowance's hold: its booking and door marks, and the way on the owner's policy and the sandbox worked out
// (limit-way.ts), whose booked move is the one place it goes next, since no pick has re-pointed a hold being made.
const limitHeldOf = (
    context: FailureContext,
    conversationId: string,
    own: { readonly reopensAt?: number; readonly turnedAway?: boolean; readonly run?: string },
    way: LimitWay | undefined,
): HeldTurn => {
    const { move, ...left } = way ?? {};
    const base = { ...heldBase(context, conversationId), reason: "limit" as const, ...own, ...left };
    return move === undefined ? base : { ...base, move };
};

// What the turn left behind, which a fresh session's hand-off is seeded from.
const leftBy = (context: FailureContext): Pick<LimitWay, "standing" | "checklist" | "contextTokens"> => ({
    standing: context.standing,
    ...opt("checklist", context.checklist),
    ...opt("contextTokens", context.contextTokens),
});

/* WHEN A SPENT ALLOWANCE REOPENS. The stream's own reset outranks everything (dressLimit). Then the vendor's sentence,
   when it names an instant ("Resets in 166h40m39s", "try again at 5:46 PM"): exact, and the only word a loop's own
   instant must not overrule. Otherwise the frame's instant is only a floor, since a loop hands a limit over at the
   moment IT would ask again (OpenCode's capped retry-after, the translator's bench), and the pool the sentence names
   ("your 5-hour usage limit") reopens when the account's reading says it does: the later of the two. A frame with no
   instant at all reads the snapshot, as before. Booked at the floor, a Gemini quota resetting in a week was re-run in
   fifteen minutes and a Kimi five-hour window with two hours left in thirty, each refused again (2026-10-17). Where
   none of those knows, the sandbox's own standing word on the same pool does (limit-reset.ts standingReopensAt): a turn
   refused with no instant two minutes after a sibling on the same model was told "try again at 1:53 PM" was held with
   no reset at all, and its "Send again" booked nothing (2026-10-19). */
// `said` is whether the provider's own words decided it (its stream's reset, an instant or a pool its sentence named),
// which is what the refusal it files may stand on (refusalWrites); a floor or a snapshot is only the booking's.
// `carried` is an instant the provider said about the same pool earlier, on file: filed again, so this refusal does not
// erase it from the provider's slot.
interface Reopening {
    readonly at: number | undefined;
    readonly said: boolean;
    readonly carried?: true;
}

const refusedReopening = async (event: ErrorFrame, context: FailureContext, queries: FailureQueries): Promise<Reopening> => {
    if (context.limitReset !== undefined) {
        return { at: context.limitReset, said: true };
    }
    const said = namedReset(event.message, context.now);
    if (said !== undefined) {
        return { at: latestOf(said, event.resetsAt), said: true };
    }
    const period = namedPeriod(event.message);
    const floor = event.resetsAt;
    if (floor !== undefined && period === undefined) {
        return { at: floor, said: false };
    }
    const { provider, account } = context;
    const at = latestOf(floor, await queries.reopensAt({ provider, model: context.model, account, ...opt("period", period) }));
    if (at !== undefined) {
        return { at, said: period !== undefined };
    }
    const standing = await queries.standingReopensAt({ provider, model: context.model, account });
    return standing === undefined ? { at: undefined, said: false } : { at: standing, said: false, carried: true };
};

/* A ROUTED TURN GOES AGAIN ON WHICHEVER ACCOUNT REOPENS FIRST, AND ITS REFUSAL NAMES ONE THAT NEED NOT BE IT. The gateway
   asks a spent account or two and hands the loop the last one's words (translator-gateway.ts roundEnd), so on 2026-12-26 a
   turn refused on two free ChatGPT accounts was said to reopen on 20 January, while the Team account beside them, not
   asked because its window was known to be shut, reopened that evening. Where the gateway filed the refusal under the
   account that gave it, the soonest any of the provider's accounts is back is the answer, where the records know one
   sooner. Nothing is filed off it: that refusal is on file already. */
const reopeningOf = async (event: ErrorFrame, context: FailureContext, queries: FailureQueries): Promise<Reopening> => {
    const refused = await refusedReopening(event, context, queries);
    const { provider, turn, door } = context;
    const model = named(context.model);
    if (refused.at === undefined || door === true || model === undefined || !routedTurn(provider, turn.harness) || queries.gatewayRefused?.(provider, model) !== "spent") {
        return refused;
    }
    const soonest = await queries.reopensAt({ provider, model, account: undefined });
    return soonest !== undefined && soonest * 1000 > context.now && soonest < refused.at ? { ...refused, at: soonest } : refused;
};

// A spent allowance: when it reopens, whether it is held, and the way on.
const dressLimit = async (event: ErrorFrame, context: FailureContext, queries: FailureQueries, reopening: Reopening): Promise<Dressed> => {
    const { turn, provider, account, answered } = context;
    const resetsAt = reopening.at;
    const way = await queries.limitWay({
        turn,
        provider,
        model: context.model,
        account,
        ran: answered,
        standing: context.standing,
        checklist: context.checklist,
        contextTokens: context.contextTokens,
        sessionId: context.sessionId,
        ...opt("kept", context.keptHandoff),
    });
    const { conversationId } = turn;
    // A door's hold names its run, whose rows the model never saw, and re-runs on the session as it stood (turn-resume.ts).
    const turnedAway = context.door === true ? { turnedAway: true, ...opt("run", context.run) } : {};
    const horizon = context.childRerunHorizonMs;
    const far = horizon !== undefined && resetsAt !== undefined && resetsAt * 1000 - context.now > horizon;
    // A far reset is said on the frame and kept off the hold: the resume pass fires a limit hold at its `reopensAt` under
    // a `resend` answer whatever the frame said, so a child told nothing was booked was re-run by itself a week later.
    const booked = far || resetsAt === undefined ? undefined : horizon !== undefined && conversationId !== undefined ? childRerunAt(resetsAt, conversationId) : resetsAt;
    const held = conversationId === undefined ? undefined : limitHeldOf(context, conversationId, { ...opt("reopensAt", booked), ...turnedAway }, way);
    // Worth dressing for a reset or a hold; with neither, it goes out bare.
    if (resetsAt === undefined && held === undefined) {
        return { frame: event, held };
    }
    const frame = await limitFrame(queries, event, { conversationId, resetsAt, booked, held: held !== undefined, ran: answered, way, now: context.now });
    return { frame, held };
};

// What an overflow's frame adds to the provider's words: where the turn goes next, which the reader cannot see.
const FRESH_RERUN =
    "Resuming this session would only overflow again, so the turn is being sent again in a fresh session that carries the conversation so far and where the work stands.";
const TOO_LARGE =
    "A fresh session could not hold this turn either: the message, an attachment or a tool output it read is larger than the model's context window. Split the task into smaller steps, or read large files and command output in parts.";
// The same two for a session refused over what it holds rather than how much.
const FRESH_WITHOUT_INPUT =
    "This session still holds what was refused, so resuming it would only be refused again: the turn is being sent again in a fresh session that carries the conversation so far and where the work stands.";
const INPUT_STILL_REFUSED =
    "A fresh session was refused the same way: the message, an attachment or a tool output it read is of a kind this model does not take here. Leave it out, or pick another model for this chat.";

// The same for a session its runtime no longer has.
const FRESH_FOR_LOST = "The turn is being sent again in a fresh session that carries the conversation so far and where the work stands.";

// The re-runs that already opened a fresh session over what the last one held: one refused in turn is not sent a third time.
const OPENED_FRESH: ReadonlySet<ResumeReason | undefined> = new Set<ResumeReason>(["overflow", "inputRefused"]);

// A session its runtime lost (a process that restarted and keeps none, a store cleared): the conversation still has it on
// record, so every send after it was refused the same way, four in a row in one chat (2026-12-31). A turn that asked for no
// session had none to lose, so it is not sent again for it. One lost before the model saw a word leaves its run's rows out
// of the hand-off, as a door refusal's are, since the re-run carries the same words.
const dressLost = (event: ErrorFrame, context: FailureContext, conversationId: string): Dressed => {
    if (context.turn.sessionId === undefined) {
        return bare(event);
    }
    const frame: ErrorFrame = { ...event, message: withClause(event.message, FRESH_FOR_LOST), held: { ran: context.answered }, autoResume: "scheduled" };
    const unseen = context.answered ? undefined : context.run;
    const held = { ...heldBase(context, conversationId), reason: "overflow" as const, ...leftBy(context), sessionLost: true as const, ...opt("run", unseen) };
    return { frame, held };
};

// A session that is itself the obstacle is held for a fresh one at once, on no policy; the fresh re-run stopped the same way
// says what to change instead.
const dressOverflow = (event: ErrorFrame, context: FailureContext, conversationId: string): Dressed => {
    if (event.code === "session-not-found") {
        return dressLost(event, context, conversationId);
    }
    const refused = event.code === "input-refused";
    if (OPENED_FRESH.has(context.turn.resume)) {
        return bare({ ...event, message: withClause(event.message, refused ? INPUT_STILL_REFUSED : TOO_LARGE) });
    }
    const frame: ErrorFrame = {
        ...event,
        message: withClause(event.message, refused ? FRESH_WITHOUT_INPUT : FRESH_RERUN),
        held: { ran: context.answered },
        autoResume: "scheduled",
    };
    const held = { ...heldBase(context, conversationId), reason: "overflow" as const, ...leftBy(context), ...opt("refusedInput", refused ? event.message : undefined) };
    return { frame, held };
};

// The provider's safety classifier stopped the turn partway: held whole for a person, never re-run by a clock (the owner
// asked to choose each time), with the entry a press resumes the session at so the stopped response is not sent again.
const dressFlagged = (event: ErrorFrame, context: FailureContext, conversationId: string): Dressed => {
    const frame: ErrorFrame = { ...event, held: { ran: context.answered, ...opt("contextTokens", context.contextTokens) }, autoResume: "available" };
    const held = { ...heldBase(context, conversationId), reason: "flagged" as const, ...leftBy(context), ...opt("resumeAt", event.refusal?.resumeAt) };
    return { frame, held };
};

// Held whole for a press; a carry refused unanswered moves fresh at once; an unanswered `stopped` resume is not held again.
// A carry is a session moved onto another account (`carriedOff`), whatever way it continued: a trimmed hand-off re-sent
// on the account it was held on is no carry, and read as one it was booked as a move onto that same account, the card
// saying `moving` to where it already was and a move policy re-running it fresh at once (2026-10-10).
const dressDeath = async (event: ErrorFrame, context: FailureContext, conversationId: string, queries: FailureQueries): Promise<Dressed> => {
    const { turn, answered } = context;
    if (context.carriedOff === true && !answered && turn.account !== undefined) {
        const left = leftBy(context);
        const held: HeldTurn = {
            ...heldBase(context, conversationId),
            reason: "limit",
            ran: true,
            carryRefused: true,
            move: { account: turn.account, carry: false },
            ...left,
        };
        return { frame: { ...event, held: heldOf(true, left, turn.account), autoResume: "scheduled" }, held };
    }
    // A kill memory made goes by room, re-run or not (memory-death.ts): one killed before it said a word is what the cap counts.
    const stopped = { ...heldBase(context, conversationId), reason: "stopped" as const, ...leftBy(context) };
    const killed = await dressedForMemory(event, { conversationId, turn, now: context.now, contextTokens: context.contextTokens, base: stopped }, queries);
    if (killed !== undefined || (!answered && turn.resume === "stopped")) {
        return killed ?? bare(event);
    }
    const frame = await stoppedFrame(queries, event, { conversationId, ran: answered, contextTokens: context.contextTokens });
    return { frame, held: stopped };
};

// A turn that reached its own iteration or time ceiling, or ended incomplete: stopped partway with nothing to repair, its
// work perhaps half done and the next move the person's. Held whole for their press alone (`pressOnly`), never re-run by a
// clock whatever the conversation answers for a stop: a ladder re-running it is the runaway the ceiling exists to stop.
// So the frame offers the press and names no rung, and the ladder is not asked.
const dressCarry = (event: ErrorFrame, context: FailureContext, conversationId: string): Dressed => {
    const frame: ErrorFrame = { ...event, held: { ran: context.answered, ...opt("contextTokens", context.contextTokens), pressOnly: true }, autoResume: "available" };
    return { frame, held: { ...heldBase(context, conversationId), reason: "stopped" as const, pressOnly: true, ...leftBy(context) } };
};

// Which hold a failure makes is its code's course in the contract's table (failure-codes.ts), the one every window's
// offer reads too, so the daemon cannot hold a turn no window offers to carry on, nor offer one it never held.
const dress = async (event: ErrorFrame, context: FailureContext, queries: FailureQueries, reopening: Reopening | undefined): Promise<Dressed> => {
    const { conversationId } = context.turn;
    const course = failureCourseOf(event.code);
    if (course === "limit") {
        return dressLimit(event, context, queries, reopening ?? (await reopeningOf(event, context, queries)));
    }
    // Every other wall holds a turn only on a conversation.
    if (conversationId === undefined) {
        return bare(event);
    }
    if (context.offline === true) {
        return dressOffline(event, context, conversationId, queries);
    }
    // The provider failed, not the workspace; past the attempt budget the frame goes out bare.
    if (context.outage !== undefined && context.outage.attempt < OUTAGE_MAX_ATTEMPTS) {
        const armed = breakArmed(await queries.breakPolicy(conversationId, "outage"));
        return { frame: outageFrame(event, armed, context.outage), held: { ...heldBase(context, conversationId), reason: "outage" as const } };
    }
    switch (course) {
        // Says on the frame whether the daemon will re-mint and re-run this credential.
        case "remint": {
            const { remint } = context;
            return remint === undefined || !remintEarned(context.turn, context.answered)
                ? bare(event)
                : { frame: { ...event, autoResume: "scheduled" }, held: { ...heldBase(context, conversationId), reason: "auth" as const, remint } };
        }
        case "overflow":
            return dressOverflow(event, context, conversationId);
        case "flagged":
            return dressFlagged(event, context, conversationId);
        // A death nothing coded climbs the stop ladder on the conversation's answer, and so does an owner's program that
        // ended as it started (`npx` with the registry out of reach); any other coded stop waits for a press.
        case "carry":
            return climbsStopLadder(event.code) && context.pressOnly !== true ? dressDeath(event, context, conversationId, queries) : dressCarry(event, context, conversationId);
        // An outage past its attempt budget, or with no breaker state, comes back by nothing.
        case "outage":
        // Refused before the model saw a word: the words wait in the queue, or with the sandbox that started the turn,
        // which holds a door of its own (turn-resume.ts startConversationTurn).
        case "door":
        // Nothing to hold: what is left is the person's next message, or a fix.
        case "bare":
        // A warning about a turn that went on.
        case "note":
            return bare(event);
    }
};

// Only a stored Claude account's credential is re-minted; whether a re-mint's own re-run is again is decided once its
// refusal arrives, by whether it ran first (seams/turn-starter.ts remintEarned).
export const remintFor = (input: RoutedTurn, account: string | undefined, request: AgentRequest): FailureContext["remint"] =>
    account !== undefined && request.credential.kind === "claude-oauth" ? { account, refusedToken: request.credential.token } : undefined;

/* A token this sandbox's own rotation retired under a turn says nothing of its account: filed, it read "blocked (reconnect)"
   while the account held a newer token that served (2026-12-05). The turn is still held for its re-mint, which adopts it. */
const replacedToken = async (event: ErrorFrame, { remint }: FailureContext, queries: FailureQueries): Promise<boolean> =>
    event.code === "claude-token-refused" && remint !== undefined && (await queries.tokenReplaced?.(remint.account, remint.refusedToken)) === true;

export const classifyFailure = async (event: ErrorFrame, context: FailureContext, queries: FailureQueries): Promise<FailurePlan> => {
    // A caller that counts outages re-codes first (stream-agent.ts); doing it again here is a no-op, and it covers every other.
    const recoded = throttleAsOutage(event, context, queries.gatewayRefused);
    const asked = await namedVerification(recoded, context, queries);
    // A spent allowance's reopening, asked once: the refusal it files and the hold it books must not disagree.
    const reopening = asked.code === "rate_limit" ? await reopeningOf(asked, context, queries) : undefined;
    const replaced = await replacedToken(asked, context, queries);
    const filed = replaced ? [] : filedWrites(asked, context, reopening, queries.gatewayRefused);
    // The provider's own words, under the code the classification settled on.
    const log = logOf({ ...recoded, ...opt("code", asked.code) }, context);
    const { frame, held } = await dress(asked, context, queries, reopening);
    return { frame, writes: filed, log: replaced ? { ...log, fields: { ...log.fields, tokenReplaced: true } } : log, held };
};
