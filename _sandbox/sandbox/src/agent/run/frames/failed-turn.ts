import { climbsStopLadder } from "@intentic/sandbox-contract/policy/failure-codes";
import { readableProviderText } from "../../../engines/provider-error-text.js";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import { internetNow } from "../../../system/listeners/internet.js";
import { forgetProviderFailures, recordProviderFailure } from "../../../usage/serviceability/provider-health.js";
import { runtimeKilled } from "../../subagents/child-death.js";
import { childRerunHorizonMs } from "../../subagents/child-records.js";
import { onLocalServer } from "../decide/harness-profile.js";
import { breakPolicyFor } from "../turn/break-policy.js";
import { stopResumeAt } from "../turn/turn-resume.js";
import { continueCappedTurn } from "./cap-continuation.js";
import { classifyFailure, type ErrorFrame, type FailureContext, type FailureQueries } from "./classify-failure.js";
import { recordQueries } from "./failure-queries.js";
import { fileFailureWrites } from "./frame-effects.js";
import type { TurnFrames } from "./frame-reducers.js";
import { throttleAsOutage } from "./limits/limit-cause.js";

/* WHAT A FAILED TURN COMES TO IS DECIDED HERE, WHICHEVER MACHINE RAN IT: the frame the window reads, the records it files,
   and the hold it leaves for a press or the resume pass, which the settlement then books. A turn run here comes from
   stream-agent.ts, one a runner ran from settle/runner-failure.ts.

   Until 2026-12-27 a runner's failure had a decision of its own beside this one, which held a refused token and offered
   everything else for a press: of six chats refused on one account in the same minute, the five run here were booked for
   its reset and the one on a runner sat in Attention with nothing booked and nothing filed. */

/** A turn as deciding its failure reads it. */
export interface FailedTurn {
    readonly input: RoutedTurn;
    readonly turnId: string;
    // The detached run carrying this turn, whose id its transcript rows carry: the join between the two id spaces.
    readonly run: string | undefined;
    readonly provider: FailureContext["provider"];
    // The model the request resolved to.
    readonly model: string | undefined;
    // The account serving this turn; undefined for a container-env credential or an untracked translator subscription.
    readonly account: string | undefined;
    readonly attribution: FailureContext["attribution"];
    readonly frames: Pick<TurnFrames, "readings" | "hold" | "verification">;
    readonly carriedOff: boolean;
    readonly keptHandoff: FailureContext["keptHandoff"];
    // Held at the door for a spent allowance (spent-door.ts): nothing was sent, so its refusal files nothing.
    readonly door: boolean;
    // Asked as the failure arrives: which token the turn's requests last went with moves while it runs.
    readonly remint: () => FailureContext["remint"];
    // Set for a turn a runner ran: what that machine alone could see of its end, since the kills and the memory on record
    // here are this machine's and say nothing of it.
    readonly elsewhere?: { readonly memoryKilled: boolean };
}

// The questions a failure's classification asks: the daemon's records, and this conversation's own resume state. A mirror
// answers every wall with a wait, since what happens next is its parent's to say.
const queriesOf = (services: Services, turn: FailedTurn, openedAt: number, mirror: boolean): FailureQueries => {
    const { memoryDeath, ...records } = recordQueries(services, openedAt);
    return {
        ...records,
        ...(turn.elsewhere === undefined ? opt("memoryDeath", memoryDeath) : {}),
        breakPolicy: async (conversationId, ending) => (mirror ? "wait" : breakPolicyFor(services, conversationId, ending)),
        stopLadder: (conversationId) => {
            const made = services.conversations.state(conversationId)?.resume.stopTries ?? 0;
            return { made, nextAt: stopResumeAt(made) };
        },
    };
};

/** The frame with no re-run promised: one is available for a press, none is booked. */
export const unbooked = (frame: ErrorFrame): ErrorFrame => {
    if (frame.autoResume !== "scheduled") {
        return frame;
    }
    const { nextAt: _nextAt, ...rest } = frame;
    return { ...rest, autoResume: "available" };
};

/* What a runner's mirror relays of a failure: its code, `held` for a turn it stopped partway, and the words it was met in.
   Its parent decides the same failure on its own records and says what happens next, so a clause added here would be said
   twice. A memory kill's words stay: only this machine saw what was killed. */
const relayed = (met: ErrorFrame, decided: ErrorFrame): ErrorFrame =>
    unbooked(decided.held?.memoryKill === true ? decided : { ...decided, message: met.message });

/* WHETHER THE INTERNET WENT, NOT THE PROVIDER. No runtime says which. Most end a turn the connection dropped under on
   `provider-outage`: the gateway's 502 (Claude Code), a transport failure (Codex, OpenCode, Cursor, Muse), or plain silence
   the watchdogs ended. Pi and the agents behind ACP leave it uncoded ("Connection error."), which sent it up the stop
   ladder, three tries within a minute. So both are asked about, and the uncoded one whatever its words: any turn ended while
   there is no internet would only end again if it went before there is. Three are not: a provider that throttled a
   request did answer it, a runtime killed under the turn goes by its own rule (memory-death.ts), and a model on the
   owner's own hardware needs no internet to answer. A runner's mirror leaves it to its parent, as everything else. */
const lostInternet = async (services: Services, event: ErrorFrame, turn: FailedTurn): Promise<boolean> => {
    const suspect = event.code === "provider-outage" ? event.throttle !== true : climbsStopLadder(event.code) && !runtimeKilled(event.message);
    if (!suspect || turn.input.conversationId === undefined || turn.elsewhere?.memoryKilled === true || (await onLocalServer(services, turn.provider))) {
        return false;
    }
    return (await internetNow()) === "gone";
};

/**
 * A failure frame as the window reads it: a throttle re-coded an outage, counted against the provider's breaker (as the
 * throttle it is, where it is one) on a conversation, classified, logged, its records written and its hold taken.
 */
export const classified = async (services: Services, raw: ErrorFrame, turn: FailedTurn): Promise<ErrorFrame> => {
    const { input, provider, model, account, frames } = turn;
    const readings = frames.readings();
    // A runner's mirror holds and carries on nothing: its parent does, and dispatches it.
    const mirror = services.runnerParent.current !== undefined;
    const queries = queriesOf(services, turn, readings.openedAt, mirror);
    const event = throttleAsOutage(raw, { provider, model, turn: input, door: turn.door }, queries.gatewayRefused);
    const offline = !mirror && (await lostInternet(services, event, turn));
    if (offline) {
        forgetProviderFailures(provider);
    }
    const outage =
        event.code === "provider-outage" && !offline ? recordProviderFailure(provider, Date.now(), event.throttle === true ? "throttle" : "outage") : undefined;
    const failure = await classifyFailure(
        event,
        {
            turn: input,
            turnId: turn.turnId,
            run: turn.run,
            provider,
            model,
            account,
            attribution: turn.attribution,
            sessionId: readings.sessionId,
            answered: readings.silence.answered,
            childRerunHorizonMs: childRerunHorizonMs(services.conversations, input.conversationId),
            carriedOff: turn.carriedOff,
            keptHandoff: turn.keptHandoff,
            door: turn.door,
            pressOnly: turn.elsewhere?.memoryKilled,
            remint: turn.remint(),
            limitReset: readings.limitReset,
            outage,
            offline,
            standing: frames.verification.standing(),
            checklist: readings.checklist,
            contextTokens: readings.context?.tokens,
            now: Date.now(),
        },
        queries,
    );
    services.logger[failure.log.level](failure.log.fields, failure.log.message);
    void fileFailureWrites(services, failure.writes);
    frames.hold(mirror ? undefined : failure.held);
    // A cap reached mid-work carries on by itself once this run settles (cap-continuation.ts), and its notice says so.
    const said = mirror ? relayed(event, failure.frame) : continueCappedTurn(services, failure.frame, turn);
    // Shown as words, after classification read the raw text: a vendor's JSON body is replaced by the message it carries.
    const frame = { ...said, message: readableProviderText(said.message) };
    // The account that actually served (or was refused for) the turn rides on its frame, so no window guesses it.
    return account === undefined || frame.account !== undefined ? frame : { ...frame, account };
};
