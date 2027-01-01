import { fnvDigest, isConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentReply, ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { type AgentTurn, profileOf, withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import type { ParkedRequest } from "@intentic/sandbox-contract/events/requests";
import { breakArmed, RETRY_LADDER_TRIES, type TurnBreak } from "@intentic/sandbox-contract/schemas/turn-break";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { CONTINUATION_NOTE, RESTART_LOSSES, RESUME_NOTES, type ResumeReason, resumeNoteWith, withoutResumeNote, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import type { HandoffMode } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { errorMessage } from "@intentic/base/errors";
import { planApproval, planRevision } from "../../prompt/plan-revision.js";
import type { Services } from "../../../composition.js";
import { recordInterruptedTurn } from "../../../sessions/turn-transcript.js";
import { carriedRun, drawnOf, dropRunLog, saidMidTurn } from "./recovery/cut-turn-rows.js";
import { anotherRerunEarned, rerunsSpentWhy } from "./recovery/rerun-budget.js";
import { pageWords, permissionAnswer, restoreParkedCard } from "./recovery/restored-offers.js";
import { POST_PLAN_MODE } from "../harness/claude-code-runner.js";
import { formatAnswers } from "../../../sessions/vocabulary/question-answers.js";
import { internetBackSince, internetNow } from "../../../system/listeners/internet.js";
import { forgetProviderFailures, outageRetryDue, outageRetryFired, providerOutage } from "../../../usage/serviceability/provider-health.js";
import { sessionFor } from "../../../conversations/registry/routing.js";
import { handoffFor, pressed, routingAsked, sameRuntime } from "./holds/handoff-way.js";
import { consumeEntry, type JournalledTurn, parkedRestoreSpent, resumeBars, spendAttempt } from "../../../store/journals/turn-journal.js";
import type { ConversationTurn, OpeningWords, StartedRun, StartOptions, TurnStarter } from "../../../seams/turn-starter.js";
import { refusedBegin } from "../placement/turn-placement.js";
import { conversationRun } from "./conversation-run.js";
import { type RunOptions, startTurnRun, type TurnRun } from "./turn-runs.js";
import type { BeginRefusal } from "../../../conversations/actor/conversation-decide.js";
import { continueBooked, waitingOf } from "../../../conversations/actor/conversation-queue.js";
import { type HeldRecord, windowShut } from "../../../conversations/actor/conversation-state.js";
import { heldReopen, sendableAt } from "../../../conversations/actor/limit-booking.js";
import { climbsLadder, heldProvider, outageRetryAt, stopRungAt } from "../../../conversations/actor/next/retry-booking.js";
import { carryingOn, liveRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { memoryRefused, roomRefusal } from "../../../conversations/actor/next/conversation-next.js";
import { opt } from "../../../opt.js";
import { parentOf } from "../../subagents/child-records.js";
import { claimChildResume } from "../../subagents/fan-out-budget.js";
import { rerunWaitsForRoom } from "../../subagents/paused-children.js";
import { moveDestinationOf } from "../../models/sibling-account.js";
import { spentRung } from "../../models/role-model-quota.js";
import { recordInterrupted } from "./recovery/interrupted-ledger.js";
import { previousRun } from "../../../system/boot/restarts/boot-marker.js";
import { scratchPutBack } from "../../../system/boot/restarts/carried-scratch.js";
import { restartCost } from "../../../system/boot/restarts/restart-record.js";
import { notResumedReason, type RestartResume } from "./recovery/restart-resume-policy.js";
import { spentUntil } from "./holds/allowance-gate.js";
import { releaseRoomHolds } from "./holds/room-holds.js";
import { type PrivacyTries, releasePrivacyHolds } from "./holds/privacy-holds.js";
import { releaseKeyHolds } from "./holds/key-move.js";
import { releaseAccountHolds } from "./holds/account-refusal-release.js";
import { memoryRerunsOf, memoryTail } from "./holds/memory-kill.js";
import { holdCutForMemory } from "./recovery/memory-restart.js";
import { heldVerdict, type HeldVerdict } from "./holds/held-verdict.js";
import type { HeldReason, HeldTurn } from "./holds/held-turn.js";
import { breakPolicyFor } from "./break-policy.js";
import { onLocalServer } from "../decide/harness-profile.js";
import { keepStandingTrue } from "./holds/held-standing.js";
import { releaseBooked } from "./booked-release.js";
import { holdsAnything } from "./holds/resume-nudges.js";
import { type DueAt, nudgedPass } from "../../../workload/nudged-pass.js";
import { droppedForHalt } from "./holds/halted-holds.js";
import { type AuthWatches, runAuthHold, stillHeld } from "./holds/auth-hold.js";
import { withSaid } from "./unsent/carried-words.js";
import { rebuilt } from "../../../seams/rebuilt-parts.js";
import { HeldRun } from "../held/held-run.js";
import { heldSessionsOf } from "../held/held-turn.js";
import { heldLogs } from "../../../sessions/held-files.js";

// Re-runs a turn once its blocker clears. Two kinds live here and should not be confused: the daemon's own bookkeeping
// (a rotated token, a restart, a session past its window), which needs nobody's permission, and the three walls the
// reader answers for — a spent allowance, a provider outage, a turn that stopped short — each of which fires only on
// that conversation's own policy (turn-break.ts), because a re-run spends the reader's budget on a turn they sent once.
// What is pending lives in each conversation's actor; a new turn on the conversation supersedes it.
// The turn's own fields come from the held copy; routing (agent/harness/account/model) comes from the press when named.
// Destructure-then-add so a press onto another runtime leaves none of the old runtime's fields standing. A hand pick is
// this press's own word or nobody's: the held copy's (`accountPicked`) is the word of the press that was refused, and
// carried into the re-run it would send a plain Continue straight back onto the account that had just refused it
// (turn-facts.ts accountRouteOf), so only a press naming the account by hand forces it again.
const reroutedInput = (input: ConversationTurn, routing: ResumeRouting | undefined): ConversationTurn => {
    const { accountPicked: _picked, ...held } = input;
    if (routing === undefined) {
        return held;
    }
    const { agent: _agent, harness: _harness, account: _account, model: _model, effort: _effort, thinking, fast, ...rest } = held;
    const sameProvider = withRuntimeDefaults(input).agent === routing.agent;
    const model = routing.model ?? (sameProvider ? input.model : undefined);
    const sameModel = sameProvider && model === input.model;
    const effort = routing.effort ?? (sameModel ? input.effort : undefined);
    const { account } = pressed(input, routing);
    return {
        ...rest,
        agent: routing.agent,
        harness: routing.harness,
        ...(account !== undefined ? { account } : {}),
        ...opt("accountPicked", account !== undefined && routing.account === account && routing.accountPicked === true ? true : undefined),
        ...(model !== undefined ? { model } : {}),
        ...opt("effort", effort),
        ...opt("thinking", sameModel ? thinking : undefined),
        ...opt("fast", sameModel ? fast : undefined),
    };
};

// Retires the session on an agent/harness change (not a model swap) unless `carry` covers an account change too.
const retiresSession = (input: AgentTurn, routing: ResumeRouting | undefined): boolean =>
    routing !== undefined && (!sameRuntime(input, routing) || (pressed(input, routing).account !== input.account && routing.carry !== true));

// Same runtime, different account: the case the `carried` note describes.
const movesAccount = (input: AgentTurn, routing: ResumeRouting | undefined): boolean =>
    routing !== undefined && sameRuntime(input, routing) && pressed(input, routing).account !== input.account;

// A re-run's note, whether it opens fresh, and whether it replaces an earlier attempt's note rather than keeping it.
interface RerunNote {
    readonly reason: ResumeReason;
    readonly fresh?: true;
    readonly restate?: true;
    // What this re-run alone can tell the model, said after its note (resumeNoteWith): a restart's cost.
    readonly tail?: string | undefined;
}

// The notes that say nothing has been done towards the request, true only of the attempt they were written for.
const UNBEGUN: ReadonlySet<ResumeReason | undefined> = new Set<ResumeReason>(["refused", "door"]);

// Replaces such a note once the attempt carrying it ran: a turn refused once, then cut an hour into its work by an outage
// or a restart, was sent again still told that nothing had been done towards it (2026-12-25).
const retiredNote = (input: ConversationTurn, ran: boolean): Pick<RerunNote, "restate"> => (ran && UNBEGUN.has(input.resume) ? { restate: true } : {});

const handoffNote = (held: HeldTurn, routing: ResumeRouting | undefined, mode: HandoffMode): RerunNote => {
    switch (mode) {
        case "carry":
            return { reason: movesAccount(held.input, routing) ? "carried" : "limit", restate: true };
        case "trim":
            return { reason: "trimmed", restate: true };
        case "summary":
            return { reason: "summarized", fresh: true, restate: true };
    }
};

// Keeps the session when the turn ran and nothing retires it; fresh otherwise, `switched` if it ran and `refused` if not.
// A spent allowance's hold with a choice of ways on takes the one handoffFor names.
const wallNote = (held: HeldTurn, routing: ResumeRouting | undefined): RerunNote => {
    const handoff = handoffFor(held, routing);
    if (handoff !== undefined) {
        return handoffNote(held, routing, handoff);
    }
    if (held.ran && held.carryRefused !== true && !retiresSession(held.input, routing)) {
        return { reason: held.reason === "stopped" ? "stopped" : movesAccount(held.input, routing) ? "carried" : "limit", restate: true };
    }
    if (held.reason === "stopped") {
        return { reason: "stopped", fresh: true, restate: true };
    }
    return { reason: held.ran ? "switched" : "refused", fresh: true, restate: true };
};

// A turn turned away before a word reached the model: its session stays, unless the press moved runtimes.
const doorNote = (held: HeldTurn, routing: ResumeRouting | undefined): RerunNote =>
    retiresSession(held.input, routing) ? { reason: "door", fresh: true } : { reason: "door" };

const rerunNote = (held: HeldTurn, routing: ResumeRouting | undefined): RerunNote => {
    switch (held.reason) {
        case "outage":
            // Moved off the provider that was down, by a press or a wake's ladder: a fresh session there, and nothing said
            // of the provider having come back.
            if (retiresSession(held.input, routing)) {
                return { reason: held.ran ? "stopped" : "door", fresh: true, restate: true };
            }
            return { reason: held.offline === true ? "offline" : "outage", ...retiredNote(held.input, held.ran) };
        case "auth":
            return { reason: "auth", ...retiredNote(held.input, held.ran) };
        // Its own session never saw it, and stays unless the press moved runtimes; so for a spent allowance's door.
        case "door":
            return doorNote(held, routing);
        // A door's hold goes on the session as it stood, unless its turn had already left that session for a summary it
        // kept from the hold it replaced (handoff-way.ts keptHandoffOf): then it goes that way, as a refused turn's does.
        case "limit":
            return held.turnedAway === true && held.handoff === undefined ? doorNote(held, routing) : wallNote(held, routing);
        // The one wall whose own session is the obstacle: fresh whatever ran, with the hand-off the record seeds.
        case "overflow":
            if (held.sessionLost === true) {
                return { reason: held.ran ? "stopped" : "door", fresh: true, restate: true };
            }
            return held.refusedInput === undefined
                ? { reason: "overflow", fresh: true, restate: true }
                : { reason: "inputRefused", fresh: true, restate: true, tail: `The provider's words: "${held.refusedInput}"` };
        // Its own session, cut back to before the stopped response, whichever model the press named; fresh only if the
        // press moved runtimes, which no session crosses.
        case "flagged":
            return retiresSession(held.input, routing) ? { reason: "flagged", fresh: true, restate: true } : { reason: "flagged", restate: true };
        // A memory kill's re-run is told what killed it and what not to do again, on the session a stop's would take.
        default:
            return held.memoryKill === undefined ? wallNote(held, routing) : { ...wallNote(held, routing), reason: "memory", tail: memoryTail(held.memoryKill) };
    }
};

// The held turn with the account it ran on, which a press is weighed against for its session. One left to its
// conversation's record is held as it was asked, naming none, and ran on the record's; except where a pick has re-pointed
// the hold since (`onto`), which moved the record with it. Weighed as naming none, a press naming the chat's own account
// (Try now past its spent reading, or a click on the account already marked) read as a move to another one, and opened a
// fresh session on the account the old one was still good on (2026-12-25).
const heldOnAccount = (services: Pick<Services, "agents">, held: HeldTurn): HeldTurn => {
    const { input } = held;
    if (input.account !== undefined || held.onto !== undefined) {
        return held;
    }
    const profile = services.agents.entry(input.conversationId)?.profile;
    return profile?.account === undefined || profile.provider !== withRuntimeDefaults(input).agent ? held : { ...held, input: { ...input, account: profile.account } };
};

// A held turn sent again where `routing` points, by whoever sends it now; a door refusal's run joins those whose rows the
// model never saw, and a memory kill's re-run carries how many times memory has had it sent again (memory-kill.ts
// memoryRerunsOf), which the journal keeps for a restart that cuts it.
const rerunOf = (
    services: Pick<Services, "agents"> & { readonly conversations: Pick<Services["conversations"], "holdings" | "picked"> },
    held: HeldTurn,
    routing: ResumeRouting | undefined = services.conversations.picked(held),
): ConversationTurn => {
    const turn = resumedTurn({ input: reroutedInput(held.input, routing), sessionId: held.sessionId }, rerunNote(heldOnAccount(services, held), routing));
    const cut = turn.sessionId === undefined || held.resumeAt === undefined ? turn : { ...turn, resumeAt: held.resumeAt };
    const counted = { ...cut, ...opt("memoryReruns", memoryRerunsOf(services.conversations, held)) };
    return held.run === undefined ? counted : { ...counted, unseenRuns: [...(held.input.unseenRuns ?? []), held.run] };
};

// Whether a press may send this hold: a refused credential is the pass's alone, and so is an outage, unless the press
// names another provider or model than the one it is waiting for.
const pressable = (held: HeldTurn, routing: ResumeRouting | undefined): boolean => {
    if (held.reason !== "outage") {
        return held.reason !== "auth";
    }
    return routing !== undefined && (routing.agent !== withRuntimeDefaults(held.input).agent || (routing.model !== undefined && routing.model !== held.input.model));
};

// What a person's press on a hold says to the memory door (TurnInput.pressed): go now, where the refusal told them memory is
// short, or where nobody watches the turn and it would otherwise wait there. A hold on anything else (a spent allowance,
// an outage) told them nothing of memory, so theirs is warned of it as any turn they send is.
const pressPast = (services: Pick<Services, "agents">, { input }: HeldTurn, byPerson: true | undefined): { readonly pressed?: true } =>
    opt("pressed", input.unattended === true || memoryRefused(services.agents.entry(input.conversationId)?.ending) ? byPerson : undefined);

// Undefined when nothing a press answers for is held (`pressable`), a turn runs, or the conversation is archived (a
// person's press reopens it at its route first).
export const fireHeldResume = async (
    services: Pick<Services, "agents" | "conversations" | "turns">,
    conversationId: string,
    routing?: ResumeRouting,
    byPerson?: true,
): Promise<StartedRun | undefined> => {
    const held = services.conversations.state(conversationId)?.resume.held;
    if (held === undefined || !pressable(held, routing)) {
        return undefined;
    }
    const started = await services.turns.start({ ...rerunOf(services, held, routing), ...pressPast(services, held, byPerson) });
    return typeof started === "string" ? undefined : started;
};

// A person's Continue (agent.run `continues`), whatever the last turn left. A held turn runs again on the press's
// routing, an outage's included, since the person is asking for it now. A sign-in still being renewed goes first. With
// nothing held (a Stop, a restart since), the conversation goes on in the session it continues, with the `continued`
// note as the whole prompt: the person wrote nothing, so nothing is recorded as theirs, and the agent is not handed a
// word it would read as theirs. A door refusal is the sandbox's to keep, since no composer holds these words, so the
// next press runs it again. A turn that ended while its run still unwinds is waited out, since its card already offers
// this press. Undefined when a turn already holds the conversation; the caller reopens an archived one. `words`: the
// Continue that waited in the queue for this, which stays on disk until the turn is.
export const carryOnTurn = async (
    services: Pick<Services, "agents" | "conversations" | "turns">,
    turn: ConversationTurn,
    how: Pick<ResumeRouting, "carry" | "handoff"> = {},
    byPerson?: true,
    words?: OpeningWords,
): Promise<StartedRun | undefined> => {
    const { conversationId } = turn;
    if (services.conversations.state(conversationId)?.phase.kind === "closing") {
        await liveRunOf(services.conversations, conversationId)?.waitUntilFinished();
    }
    const held = services.conversations.state(conversationId)?.resume.held;
    if (held?.reason === "auth") {
        return undefined;
    }
    const { prompt: _words, attachments: _files, mentions: _mentions, editorContext: _looking, messageId: _id, sessionId: _asked, ...rest } = turn;
    const started = await services.turns.start(
        held === undefined
            ? { ...rest, prompt: CONTINUATION_NOTE, resume: "continued", ...opt("sessionId", sessionFor(services, turn)) }
            : { ...rerunOf(services, held, { ...routingAsked(turn), ...how }), ...pressPast(services, held, byPerson) },
        ...(words === undefined ? [] : [{ words }]),
    );
    return started === "busy" || started === "archived" ? undefined : started;
};

// `fresh` drops a session that holds only one unanswered message, for a record-seeded handoff instead of replaying
// provider filler. A note already on the prompt stays unless `restate` replaces it, and `resume` names the one it keeps.
const resumedTurn = (
    failure: { readonly input: ConversationTurn; readonly sessionId?: string | undefined },
    { reason, fresh, restate, tail }: RerunNote,
): ConversationTurn => {
    // Dropped: the carried session for `fresh`, the old cut (before the work since), an asked `startFresh` once a session
    // opened, and the word of the press that sent it last: a re-run is nobody's press until its caller says it is.
    const { sessionId: carried, resumeAt: _cut, pressed: _pressed, startFresh, ...rest } = failure.input;
    const sessionId = fresh === true ? undefined : (failure.sessionId ?? carried);
    const resume = restate === true ? reason : (failure.input.resume ?? reason);
    // The tail belongs to this re-run's own note; a note the prompt already carries keeps its own words.
    const losses = resume === "restart" || resume === "answered" ? RESTART_LOSSES : undefined;
    const note = resumeNoteWith(RESUME_NOTES[resume], [losses, resume === reason ? tail : undefined].filter(Boolean).join(" "));
    return {
        ...rest,
        prompt: withResumeNote(restate === true ? withoutResumeNote(failure.input.prompt) : failure.input.prompt, note),
        resume,
        ...opt("startFresh", failure.sessionId === undefined ? startFresh : undefined),
        ...(sessionId === undefined ? {} : { sessionId }),
    };
};

// Asked once, as every rebuilt part is.
const HOLDS_AGENTS = rebuilt("held-agents");

// Every turn the journal holds may have its agent held outside the daemon, where it turns out to run one that can be
// (agent/run/held/held-turn.ts).
const heldWhereOn = (services: Pick<Services, "adapters" | "config" | "conversations" | "logger">, { conversationId, ...sent }: ConversationTurn): RunOptions["hold"] => {
    if (!HOLDS_AGENTS || !isConversationId(conversationId)) {
        return undefined;
    }
    const { agent, harness } = withRuntimeDefaults(sent);
    const sessions = heldSessionsOf(services, capabilitiesOf(agent, harness).runtime);
    return ({ id }) => {
        const deps = { conversations: services.conversations, logger: services.logger, conversationId, run: id, logs: heldLogs(services, conversationId, id) };
        return sessions === undefined ? new HeldRun(deps) : sessions.hold(deps);
    };
};

// The one path every detached turn the daemon announces starts through, so the announcements and the journal entry live
// here once, not at each call site; `body` is the turn itself. A refusal names why no run was made.
export const startConversationTurn = async (
    services: Services,
    body: TurnStarter["stream"],
    sent: ConversationTurn,
    { attempts = 0, senderKeeps = false, continues, words, hold = heldWhereOn(services, sent) }: StartOptions & Pick<RunOptions, "continues" | "hold"> = {},
): Promise<TurnRun | BeginRefusal> => {
    const { conversationId, prompt } = sent;
    // A subagent's turn nobody watches is its parent's to send again: the parent hears its ending as it always has, and a
    // turn kept here would run a task the parent had already given to another.
    const parentKeeps = sent.unattended === true && parentOf(services.conversations, conversationId) !== undefined;
    const run = startTurnRun(services, body, sent, {
        ...conversationRun(services, sent, { ...opt("continues", continues) }),
        journalled: true,
        ...opt("hold", hold),
        attempts,
        ...opt("words", words && { ...words, comesBack: senderKeeps }),
        observer: {
            awaiting: (awaiting, requestId) => services.events.publish("turn.awaiting", { conversationId, awaiting, requestId }),
            settled: (outcome, closing) => services.events.publish("turn.finished", { conversationId, prompt, speaker: sent.speaker, closing, outcome }),
        },
        ...(senderKeeps || parentKeeps
            ? {}
            : {
                  holdTurnedAway: async ({ input, said, run: turnedAway, code }) => {
                      const whole = await withSaid(services, input, said);
                      services.conversations.send(conversationId, { kind: "turn-held", held: { input: whole, reason: "door", ran: false, run: turnedAway } });
                      // The one door the pass goes back through by itself (releaseRoomHolds), on the conversation's answer to it.
                      return roomRefusal(code) && breakArmed(await breakPolicyFor(services, conversationId, "memory"));
                  },
              }),
    });
    if (run === "archived") {
        services.logger.info({ conversationId, resume: sent.resume }, "turn not started: the conversation is archived, and only a person reopens it");
    }
    if (run !== "archived" && run !== "busy") {
        // Whoever supervises this conversation hears that it is busy, and why (a spawned child's parent, children.ts).
        const started = { conversationId, speaker: sent.speaker, prompt, resume: sent.resume, errand: sent.errand };
        services.events.publish("run.started", { ...started, ...opt("attachments", sent.attachments?.length) });
    }
    return run;
};

export interface TurnResumeScheduler {
    readonly start: () => void;
    readonly stop: () => void;
    // One pass; `start` arms the timers that run it. A call while a pass still runs joins that pass. Exposed for tests.
    readonly tick: (now?: number) => Promise<void>;
    // Something a hold waits on may have changed (a hold recorded, a turn settled, a land, a setting, an account, a
    // reading): a pass soon, merged with any other nudge before it runs (workload/nudged-pass.ts). A spent allowance's
    // hold is read against the records at every pass (held-verdict.ts), so news of an account is a nudge like any other.
    readonly nudge: () => void;
}

// The attempt budget spends in under an hour; past this a resume is worse than staying dead.
const OUTAGE_STALE_AFTER_MS = 60 * 60_000;

/* HOW LONG A TURN WAITS FOR THE INTERNET. The provider's hour does not fit: nothing is spent while there is no connection,
   and what cut it is mostly a night or a weekend away from the computer. Three days cover a line that drops on Friday
   evening and is back on Monday morning (about 64 hours) with some to spare. Past that the request is likelier overtaken
   than still wanted: the repository moved, somebody did it by hand, and a turn that starts then spends the allowance and
   changes files unasked. So it is left for a press, whole. (2026-12-28) */
const OFFLINE_STALE_AFTER_MS = 72 * 60 * 60_000;
const OFFLINE_GAVE_UP = "There was no internet connection for three days, so this turn was not picked up by itself. Continue carries it on.";

// How often the pass looks for the connection while a turn waits for it. The link to the edge coming back wakes the pass
// sooner (resume-nudges.ts); this is for a sandbox without one.
export const INTERNET_LOOK_MS = 15_000;

/* The turns that waited for the connection go within half a minute of its return, each at its own moment of it, read off its
   conversation's id so a pass that runs again, or a daemon that restarted, finds the same one. The provider's own wait
   lets one turn through per window and the rest behind its success, which suits a provider nobody knows to be back; here
   the connection is known to be, and twenty turns in single file would take twenty first answers. */
export const INTERNET_SPREAD_MS = 30_000;
export const goesOnceBack = (conversationId: string, backSince: number): number => backSince + (Number.parseInt(fnvDigest(conversationId), 36) % INTERNET_SPREAD_MS);

// A ladder that stops without a word reads as one still climbing, so it says so and names the count it spent.
const STOP_LADDER_GAVE_UP = `This turn was picked back up ${RETRY_LADDER_TRIES} times and got nowhere each time, so nothing more is sent automatically. Send again to carry on.`;

// When the next rung would fire for a conversation whose ladder has spent `tries`, or undefined once it is spent. Asked
// by the failure frame, which runs a moment before the hold is recorded, so it passes its own `now` as the rung's
// origin and states the very instant the pass will then act on. Keeps every piece of ladder arithmetic in this module.
export const stopResumeAt = (tries: number, now: number = Date.now()): number | undefined => stopRungAt(now, tries);

// Fire it or give up with the card's words, once `armedBy`'s policy is armed; undefined waits.
type Verdict = { readonly armedBy?: TurnBreak; readonly gaveUp?: string } | undefined;

// When a hold is due or given up, what a landed give-up leaves (dropped, or the ladder stood down), and how it fires.
interface Rung {
    readonly verdict: (held: HeldRecord, now: number) => Verdict;
    // The next instant this hold's verdict may change by the clock alone (epoch ms), for the pass to be woken at it.
    readonly nextAt?: (held: HeldRecord, now: number) => number | undefined;
    readonly spent: "resume-dropped" | "ladder-spent";
    readonly fire: (services: Services, held: HeldRecord, now: number) => Promise<void>;
}

// A held turn's re-run, the sandbox's own, logged once it starts; a refusal names why it did not.
const rerun = async (services: Services, held: HeldTurn, turn = rerunOf(services, held)): Promise<StartedRun | BeginRefusal> => {
    const started = await services.turns.start(turn);
    const { conversationId } = held.input;
    const { agent, harness } = withRuntimeDefaults(turn);
    const said = {
        conversationId,
        reason: held.reason,
        ...opt("previousRun", held.run),
        provider: agent,
        harness,
        ...opt("model", turn.model),
        ...opt("account", turn.account),
        ...opt("sessionId", turn.sessionId),
    };
    if (typeof started === "string") {
        services.logger.info({ ...said, refusal: started }, "held turn re-run not started: the conversation refused it");
    } else {
        services.logger.info({ ...said, run: started.id }, "held turn re-run fired");
    }
    return started;
};

// The hold's one dispatch; a ladder rung spends a try. The stamp names the record judged, and the actor refuses it unless
// that very record is still held and the conversation is free (onHeldFired), so neither a copy since superseded nor a
// start sure to be refused spends it. It ends the booking the card stated (`next`), so the re-run is a turn on its way
// until it begins (conversation-holdings.ts), or the card reads its old ending, in Attention, while the start takes.
const dispatch =
    (ladder: boolean) =>
    async (services: Services, held: HeldRecord): Promise<void> => {
        await fireBooking(services, held, rerunOf(services, held), ladder);
    };

const fireBooking = async (services: Services, held: HeldRecord, turn: ConversationTurn, ladder: boolean): Promise<boolean> => {
    const { conversationId } = turn;
    return carryingOn(services.conversations, conversationId, "held-rerun", async () => {
        if (!services.conversations.send(conversationId, { kind: "held-fired", ladder, judged: held }).reply) {
            return false;
        }
        return typeof (await rerun(services, held, turn)) !== "string";
    });
};

// An outage's dispatch, `taken` run once the hold is its own. Dropped with it: a turn on its way from the drop, which takes
// the card's `resuming` with it (held-decide.ts onDropped), until the re-run begins.
const fireDropped = async (services: Services, held: HeldRecord, taken: () => void = () => {}): Promise<void> => {
    const { conversationId } = held.input;
    await carryingOn(services.conversations, conversationId, "held-rerun", async () => {
        if (services.conversations.send(conversationId, { kind: "held-fired", ladder: false, judged: held }).reply) {
            taken();
            services.conversations.send(conversationId, { kind: "resume-dropped" });
            await rerun(services, held);
        }
    });
};

// A door hold has no rung: whether a turn goes past the wall that stopped it is a person's call, not a clock's. The one
// door a moment's wait clears by itself, low memory, is let go on its own answer once there is room (releaseRoomHolds).
// A refused credential's goes its own way, its minute counted from when its run is over (holds/auth-hold.ts).
const RUNGS: { readonly [R in HeldReason]?: Rung } = {
    // Offered to the shared breaker oldest first: firing moves its clock, so the rest on the same provider wait.
    outage: {
        verdict: (held, now) => {
            if (now - held.recordedAt > OUTAGE_STALE_AFTER_MS) {
                return {
                    gaveUp: `${heldProvider(held)} was down when this turn ran and the hour it had to come back has passed: send again to pick it up.`,
                };
            }
            return outageRetryDue(heldProvider(held), now) ? { armedBy: "outage" } : undefined;
        },
        // The breaker's next window, while it has attempts left; past them only the hour's give-up is still to come.
        nextAt: (held, now) => {
            const staleAt = held.recordedAt + OUTAGE_STALE_AFTER_MS + 1;
            const retryAt = outageRetryAt(held);
            return retryAt === undefined || retryAt <= now ? staleAt : Math.min(retryAt, staleAt);
        },
        spent: "resume-dropped",
        // Counted at dispatch, so the breaker's window closes even if starting conflicts.
        fire: (services, held, now) => fireDropped(services, held, () => outageRetryFired(heldProvider(held), now)),
    },
    // A bounded ladder, since it fires repeatedly: spent, it stands down and says so, leaving the hold for a press. A hold
    // for a press alone (a turn that reached its own ceiling, held-turn.ts pressOnly) is never on it, whatever the answer:
    // re-run by a clock, it is the runaway the ceiling exists to stop. Nor is a memory kill: it goes by room (room-holds.ts).
    stopped: {
        verdict: (held, now) => {
            if (!climbsLadder(held)) {
                return undefined;
            }
            const dueAt = stopRungAt(held.recordedAt, held.tries);
            if (dueAt === undefined) {
                return { armedBy: "stopped", gaveUp: STOP_LADDER_GAVE_UP };
            }
            return dueAt <= now ? { armedBy: "stopped" } : undefined;
        },
        nextAt: (held) => (climbsLadder(held) ? stopRungAt(held.recordedAt, held.tries) : undefined),
        spent: "ladder-spent",
        fire: dispatch(true),
    },
    // The daemon's own remedy, fired at once and on no policy: a press or a clock would only resume the overflowed session.
    // At once for real since the pass is nudged by the hold being recorded (createTurnResumeScheduler, 2026-10-20); it
    // used to wait for the next five-second beat.
    overflow: { verdict: () => ({}), spent: "resume-dropped", fire: dispatch(false) },
    // A spent allowance's has no rung here: it goes by the rule its card states (runLimitHold). Nor has one held for the
    // internet connection rather than for its provider (runOfflineHold).
};

/* NOTHING THE PASS SENDS GOES INTO AN ALLOWANCE THE RECORDS CALL SPENT. Every hold the pass fires is sent with nobody
   pressing anything, so each first asks the allowance wall in front of the account it would go on (allowance-gate.ts
   wallAhead, by the one verdict in serviceability.ts), here at the one place the pass sends: a spent allowance's through
   its verdict (held-verdict.ts), every other wall's through the gate below. Until this, only the instant stored on a hold
   stood between it and the provider, judged once when the refusal or a pick made it: a pick that judged a spent account
   open stored "now", and the next beat sent two conversations' turns to be refused within seconds (2026-10-19). A
   person's press still always goes (fireHeldResume): they may know what the records do not. A refused credential's
   re-mint is not held: its minute is for the sign-in, and a spent allowance behind it is answered as its own wall. */

// Says once per hold that the pass is holding it behind a wall, not every beat it stays there.
const heldBehind = (services: Services, told: WeakSet<HeldRecord>, conversationId: string, held: HeldRecord, until: number): void => {
    if (told.has(held)) {
        return;
    }
    told.add(held);
    services.logger.info(
        { conversationId, reason: held.reason, account: held.onto?.account ?? held.input.account, until: new Date(until).toISOString() },
        "resume pass: a held turn was due, but the records call the allowance it would go on spent, so it waits for the reopen",
    );
};

// A due re-run with the fan-out budget's leave for it. Siblings refused together were each booked onto the account that was
// then the best, which may carry only some of them: the rest go onto another with room rather than wait beside it.
const claimRerun = async (
    services: Services,
    conversationId: string,
    { held, booking, routing }: HeldVerdict,
): Promise<{ readonly turn: ConversationTurn; readonly claim: Awaited<ReturnType<typeof claimChildResume>> }> => {
    const turn = rerunOf(services, held, routing);
    const claim = await claimChildResume(services, turn);
    if (claim.go || routing === undefined || booking?.moving === undefined) {
        return { turn, claim };
    }
    const account = await moveDestinationOf(services, { conversationId, provider: routing.agent, harness: routing.harness, model: turn.model, refused: booking.moving });
    if (account === undefined) {
        return { turn, claim };
    }
    const elsewhere = rerunOf(services, held, { ...routing, account });
    return { turn: elsewhere, claim: await claimChildResume(services, elsewhere) };
};

// A spent allowance's hold: read against the records, and fired where its verdict says it goes now (held-verdict.ts).
// One whose refusal's own instant has come while the reading still holds it later says so once.
const runLimitHold = async (services: Services, conversationId: string, held: HeldRecord, now: number, pass: PassNotes): Promise<"waiting" | void> => {
    const verdict = await heldVerdict(services, conversationId, held, now);
    const booking = verdict?.booking;
    // Read even where a person booked it for a time of their own, since the card states the reopen by the reading; it goes
    // at that time (releaseBooked), not here.
    if (verdict === undefined || booking === undefined || personTimed(services, conversationId)) {
        return;
    }
    if (booking.at <= now) {
        const { turn, claim } = await claimRerun(services, conversationId, verdict);
        if (!claim.go) {
            // Leave this booking unfired. A reading, a turn ending or the pass's backstop asks again.
            rerunWaitsForRoom(services, conversationId);
            return "waiting";
        }
        let started = false;
        try {
            started = await fireBooking(services, verdict.held, { ...turn, ...opt("account", claim.account) }, false);
        } finally {
            claim.finish?.(started);
        }
        return;
    }
    const refused = held.reason === "limit" ? held.reopensAt : undefined;
    if (refused !== undefined && sendableAt(refused) <= now) {
        heldBehind(services, pass.told, conversationId, verdict.held, booking.at);
    }
    pass.due(booking.at);
};

// Whether a person booked this held turn's Continue: then it goes at the time they chose, and no clock of the pass's sends it.
const personTimed = (services: Pick<Services, "conversations">, conversationId: string): boolean =>
    continueBooked(services.conversations.queued(conversationId));

// What one pass carries from hold to hold: the holds already said to wait behind a wall, what it learned of each refused
// credential's (runAuthHold), and where it reports the instants it knows something falls due, which arm its next run.
interface PassNotes {
    readonly told: WeakSet<HeldRecord>;
    readonly auth: AuthWatches;
    readonly due: DueAt;
}

// A given-up hold tells the card first; what it leaves waits until that lands, for a turn still unwinding.
const giveUp = async (
    services: Services,
    conversationId: string,
    held: HeldRecord,
    { reason, spent }: { readonly reason: string; readonly spent: Rung["spent"] },
    now: number,
): Promise<void> => {
    if (!stillHeld(services, held)) {
        return;
    }
    if (await services.conversations.send(conversationId, { kind: "resume-abandoned", reason }, now).settled) {
        if (!stillHeld(services, held)) {
            return;
        }
        services.conversations.send(conversationId, { kind: spent });
        services.logger.warn({ conversationId, reason: held.reason }, "resume pass gave up the held turn, the request is settled as failed");
    }
};

// A turn held for the internet connection: sent again once it is back, at its own moment of that half minute, and left for a
// press past its limit. Where the conversation's answer is to wait for that press anyway, nobody asks whether it is back.
const runOfflineHold = async (services: Services, conversationId: string, held: HeldRecord, now: number, pass: PassNotes): Promise<void> => {
    if (!breakArmed(await breakPolicyFor(services, conversationId, "outage"))) {
        return;
    }
    if (now - held.recordedAt > OFFLINE_STALE_AFTER_MS) {
        // Stood down rather than dropped, as a spent ladder is: often the connection was gone before the model read a word
        // of the request, and only the hold still has it for the press.
        await giveUp(services, conversationId, held, { reason: OFFLINE_GAVE_UP, spent: "ladder-spent" }, now);
        return;
    }
    const internet = await internetNow(now);
    const backSince = internetBackSince();
    if (internet !== "online" || backSince === undefined) {
        pass.due(now + INTERNET_LOOK_MS);
        return;
    }
    const goesAt = goesOnceBack(conversationId, backSince);
    if (goesAt > now) {
        pass.due(goesAt);
        return;
    }
    // The provider has failed a turn since the connection came back, so this one waits on its breaker with the others.
    if (providerOutage(heldProvider(held)) !== undefined) {
        services.conversations.send(conversationId, { kind: "held-offline", judged: held, offline: false }, now);
        return;
    }
    if (!(await heldForAllowance(services, conversationId, held, now, pass))) {
        await fireDropped(services, held);
    }
};

// Whether the allowance a due hold would go on is spent: then it waits for the reopen, said once.
const heldForAllowance = async (services: Services, conversationId: string, held: HeldRecord, now: number, pass: PassNotes): Promise<boolean> => {
    const until = await spentUntil(services, held.input, now);
    if (until === undefined) {
        return false;
    }
    heldBehind(services, pass.told, conversationId, held, until);
    pass.due(until);
    return true;
};

/* AN OUTAGE'S TRY IS ASKED ABOUT BEFORE IT GOES. A provider can be down as the connection drops, and a link that died is up
   for its first seconds (internet.ts); either way the turn was held for the provider, and every try sent offline is one
   the provider never saw. Six of them were a night's worth of waiting, spent in 38 minutes. Answers whether it now waits
   for the connection instead. */
const heldForInternet = async (services: Services, conversationId: string, held: HeldRecord, now: number): Promise<boolean> => {
    const provider = heldProvider(held);
    if (held.reason !== "outage" || (await onLocalServer(services, provider)) || (await internetNow(now)) !== "gone") {
        return false;
    }
    forgetProviderFailures(provider);
    services.logger.info({ conversationId, provider }, "resume pass: there is no internet connection, so a turn held for its provider waits for that instead");
    return services.conversations.send(conversationId, { kind: "held-offline", judged: held, offline: true }, now).reply;
};

const runRung = async (services: Services, conversationId: string, held: HeldRecord, now: number, pass: PassNotes): Promise<"waiting" | void> => {
    if (droppedForHalt(services, conversationId, held)) {
        return;
    }
    if (held.reason === "limit") {
        return runLimitHold(services, conversationId, held, now, pass);
    }
    if (held.reason === "auth") {
        await runAuthHold(services, conversationId, held, now, pass, {
            rerun: (judged) => rerun(services, judged),
            giveUp: (reason) => giveUp(services, conversationId, held, { reason, spent: "resume-dropped" }, now),
        });
        return;
    }
    const rung = RUNGS[held.reason];
    // An overflowed session's remedy is the daemon's own and nobody's to time; every other wall's clock gives way.
    if (held.fired || rung === undefined || (held.reason !== "overflow" && personTimed(services, conversationId))) {
        return;
    }
    if (held.reason === "outage" && held.offline === true) {
        return runOfflineHold(services, conversationId, held, now, pass);
    }
    const nextAt = rung.nextAt?.(held, now);
    if (nextAt !== undefined && nextAt > now) {
        pass.due(nextAt);
    }
    const verdict = rung.verdict(held, now);
    if (verdict === undefined) {
        return;
    }
    if (verdict.armedBy !== undefined && !breakArmed(await breakPolicyFor(services, conversationId, verdict.armedBy))) {
        return;
    }
    if (verdict.gaveUp === undefined) {
        if (!(await heldForAllowance(services, conversationId, held, now, pass)) && !(await heldForInternet(services, conversationId, held, now))) {
            await rung.fire(services, held, now);
        }
        return;
    }
    await giveUp(services, conversationId, held, { reason: verdict.gaveUp, spent: rung.spent }, now);
};

// Whether the sandbox's own words wait on a window that has now reopened: admission held them while it was shut
// (turn-admission.ts), and nothing else would send them where the answer to the limit is to wait for a press.
// Reports the reopen of a window still shut, where such words wait for it, so the pass is woken at that instant.
// The window is the one the hold's verdict last read (limit-booking.ts heldReopen), so it opens when the hold could go.
const wakesReopened = (services: Services, conversationId: string, held: HeldRecord, now: number, due: DueAt): boolean => {
    const reopensAt = heldReopen(held);
    if (reopensAt === undefined || personTimed(services, conversationId) || !waitingOf(services.conversations.queued(conversationId)).some((item) => item.voice !== "person")) {
        return false;
    }
    if (windowShut(held, now)) {
        due(sendableAt(reopensAt));
        return false;
    }
    return true;
};

// The backstop between passes no event or known instant woke (2026-10-20): every hold the pass fires is woken by the event
// that made it due or a timer at its instant, so this beat catches what both missed, only while a hold is (holdsAnything).
const RESUME_BACKSTOP_MS = 30_000;

// One pass over every held turn, oldest first; snapshotted, since every rung stamps or drops the records it walks.
// One pass at a time (nudgedPass): a nudge or a timer that comes round while the last pass still runs joins it instead of
// walking the same records underneath it. A rung reads a policy before it stamps its record, and a second pass walking a
// stale snapshot could fire the same hold twice; a send let go waits on a version commit, and must not be let go again.
export const createTurnResumeScheduler = (services: Services, backstopMs = RESUME_BACKSTOP_MS): TurnResumeScheduler => {
    // The holds already said to be waiting behind a spent allowance (heldBehind), each said once.
    const toldBehind = new WeakSet<HeldRecord>();
    // What the pass learned of each refused credential's hold (runAuthHold), kept while that very record is held.
    const authWatches: AuthWatches = new WeakMap();
    const privacyTries: PrivacyTries = new Map();

    const pass = async (now: number, due: DueAt): Promise<void> => {
        const notes: PassNotes = { told: toldBehind, auth: authWatches, due };
        for (const { conversationId, record } of services.conversations.stranded()) {
            // Per conversation, so one record that throws leaves the rest of the pass to run.
            try {
                const waiting = await runRung(services, conversationId, record, now, notes);
                // After the rung, so a resend it just fired goes first and hears them as it runs.
                // The hold as the rung left it: its verdict may have read a later window onto it.
                if (waiting !== "waiting" && wakesReopened(services, conversationId, services.conversations.state(conversationId)?.resume.held ?? record, now, due)) {
                    await services.turns.drain(conversationId);
                }
                await keepStandingTrue(services, conversationId, now);
            } catch (error) {
                services.logger.error({ err: error, conversationId, reason: record.reason }, "resume pass: a held turn could not be resumed, the pass goes on to the next");
            }
        }
        await releaseBooked(services, now, due);
        try {
            await releaseRoomHolds(services, now, due, (held) => dispatch(false)(services, held));
        } catch (error) {
            services.logger.error({ err: error }, "resume pass: a low-memory hold could not be let go, the next pass tries again");
        }
        try {
            await releaseKeyHolds(services, async (held, routing) => {
                await fireBooking(services, held, rerunOf(services, held, routing), false);
            });
        } catch (error) {
            services.logger.error({ err: error }, "resume pass: what a refused API key held could not be sent on its sign-in, the next pass tries again");
        }
        try {
            await releasePrivacyHolds(services, privacyTries, (held) => dispatch(false)(services, held));
        } catch (error) {
            services.logger.error({ err: error }, "resume pass: what the privacy shield held could not be let go, the next pass tries again");
        }
        try {
            await releaseAccountHolds(services);
        } catch (error) {
            services.logger.error({ err: error }, "resume pass: an account refusal's words could not be let go, the next pass tries again");
        }
    };
    const passes = nudgedPass(pass, {
        backstopMs,
        backstopWhile: () => holdsAnything(services.conversations),
        failed: (error) => services.logger.error({ err: error }, "resume pass failed, the next one tries again"),
    });

    return {
        tick: passes.run,
        nudge: passes.nudge,
        start: passes.start,
        stop: passes.stop,
    };
};

// Reads the registry, not the journalled turn: the registry holds the account and provider that served this
// conversation; the turn itself may carry no account. Blank here would let a reattached tab bind its own pick and retire
// this session.
const sessionAccount = (services: Services, conversationId: string): { account?: string; provider?: string } => {
    const profile = services.agents.entry(conversationId)?.profile;
    return { ...opt("account", profile?.account), ...opt("provider", profile?.provider) };
};

// Restores parked requests verbatim under their original request ids, via a placeholder turn on the ordinary start path
// that carries on the parked run itself (carriedRun). The answer's turn starts on the journalled session only after the
// placeholder fully unwinds and releases the mutex. Answers the refusal when no placeholder could start (an archived
// conversation, a live turn already holding it).
const rehydrateParkedTurn = async (services: Services, entry: JournalledTurn, drawn: readonly TranscriptRow[] | undefined): Promise<string | undefined> => {
    const conversationId = entry.turn.conversationId;
    const requests = entry.parked ?? [];
    const sessionId = entry.sessionId ?? entry.turn.sessionId;
    // Set before the placeholder returns, read after its run unwinds; a closure since the pump owns the generator.
    let followUp: (AgentTurn & { conversationId: string }) | undefined;
    // Unlike resumedTurn (which repeats the original prompt), this turn's prompt is the user's answer itself: a message of
    // its own, so it leaves the prompt's id behind, which names the parked run's opening row and nothing else.
    const { messageId: _prompt, ...asked } = entry.turn;
    const resumed = (answer: string, mode?: AgentTurn["permissionMode"]): ConversationTurn => ({
        ...asked,
        prompt: withResumeNote(answer, resumeNoteWith(RESUME_NOTES.answered, RESTART_LOSSES)),
        resume: "answered",
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(mode !== undefined ? { permissionMode: mode } : {}),
    });
    // Maps an answered request to the turn that runs next; undefined is the quiet ending live behaviour has too (a
    // dismissed question or a bare permission deny already ends the turn without one).
    const settlementOf = (request: ParkedRequest, reply: AgentReply): (AgentTurn & { conversationId: string }) | undefined => {
        if (request.kind === "plan" && reply.kind === "plan") {
            // Approval runs in POST_PLAN_MODE as a live approval would; rejection returns to plan mode with the
            // feedback, framed as the live gate frames it, so notes that read like consent are never leave to execute.
            return reply.approve ? resumed(planApproval(reply.feedback), POST_PLAN_MODE) : resumed(planRevision(reply.feedback), "plan");
        }
        if (request.kind === "question" && reply.kind === "question") {
            return reply.cancelled === true || reply.answers === undefined ? undefined : resumed(formatAnswers(request.questions, reply, services.workspace.root));
        }
        if (request.kind === "permission" && reply.kind === "permission") {
            const { words, grant } = permissionAnswer(request, reply);
            if (grant) {
                services.conversations.send(conversationId, { kind: "grant-restored", tool: request.toolName, always: reply.decision === "always" });
            }
            return words === undefined ? undefined : resumed(words);
        }
        return request.kind === "page_ask" && reply.kind === "page_ask" ? resumed(pageWords(request, reply)) : undefined;
    };
    // Who a card put back is addressed to, where that is the owner, as its live raiser had it.
    const owner = services.auth === undefined ? undefined : await services.ownerEmail();
    const placeholder: TurnStarter["stream"] = async function* (input) {
        // Skips the real-turn setup a tool-less placeholder doesn't need (worktree ensure, sync, naming, checkpoint);
        // the resumed turn that follows does all of that at its own start.
        const record = services.agents.entry(conversationId);
        const began = await services.conversations.send(conversationId, {
            kind: "begin",
            turn: {
                conversationId,
                isolated: record?.placement.kind === "worktree",
                prompt: input.prompt,
                profile: profileOf(input),
                ...(input.title !== undefined ? { title: input.title } : {}),
                ...(input.origin !== undefined ? { origin: input.origin } : {}),
            },
        }).settled;
        if (began !== "begun") {
            yield* refusedBegin(began);
            return;
        }
        // Every frame folds into the conversation's actor, lighting `awaiting` and the fleet's attention flag.
        const see = (event: AgentEvent): AgentEvent => {
            services.conversations.send(conversationId, { kind: "frame", frame: event });
            return event;
        };
        const controller = new AbortController();
        // Abort freezes every request cancelled, as a live stop does; there is no steering queue here.
        services.conversations.registerTurn(conversationId, { abort: () => controller.abort() });
        try {
            // Session frame first, rebinding to the partial work; without it a second restart rehydrates with no
            // session.
            if (sessionId !== undefined) {
                yield see({ kind: "session", sessionId, ...sessionAccount(services, conversationId) });
            }
            // Waiters go up before their frames go out, so a reply racing the replay can't land in the gap and 404.
            const raised = requests.map((request) => ({ request, outcome: restoreParkedCard(services.cards, request, conversationId, owner).wait(controller.signal) }));
            for (const { request } of raised) {
                yield see(request);
            }
            const winner = await Promise.race(raised.map(async ({ request, outcome }) => ({ request, ...(await outcome) })));
            // One answer settles the turn; the rest freeze cancelled and the resumed turn re-asks what it still needs.
            controller.abort();
            for (const { outcome } of raised) {
                yield see((await outcome).resolved);
            }
            // A resolved frame with a reply is the user's settlement; without one it's just the abort's stand-in.
            if (winner.resolved.reply !== undefined) {
                followUp = settlementOf(winner.request, winner.reply);
                if (followUp !== undefined) {
                    // Moves the mode as the live gate does, so an attached window's mode chip follows the turn out of
                    // planning.
                    if (winner.request.kind === "plan" && winner.reply.kind === "plan" && winner.reply.approve) {
                        yield see({ kind: "mode", mode: POST_PLAN_MODE });
                    }
                    // Keep the request in Resuming until the resumed turn begins.
                    services.conversations.send(conversationId, { kind: "resume-promised" });
                }
            }
            yield see({ kind: "done" });
        } finally {
            await services.conversations.send(conversationId, { kind: "settle" }).settled;
        }
    };
    // Rehydration spends nothing, and is the sandbox's own; attempts pass through so the journal stays honest about what ran.
    const run = await startConversationTurn(services, placeholder, withRuntimeDefaults(entry.turn), {
        attempts: entry.attempts,
        continues: carriedRun(services, entry, drawn),
    });
    if (typeof run === "string") {
        // A live turn already owns the conversation, superseding the park as a hand retry would; or nobody reopened it.
        return run;
    }
    const { agent, harness } = withRuntimeDefaults(entry.turn);
    const carried = entry.run?.id === run.id;
    services.logger.info(
        {
            conversationId,
            run: run.id,
            ...opt("previousRun", entry.run?.id),
            rows: drawn?.length ?? 0,
            requests: requests.length,
            ...opt("sessionId", sessionId),
            provider: agent,
            harness,
            ...opt("model", entry.turn.model),
            startedAt: entry.startedAt,
        },
        carried
            ? "parked turn carried on after the restart under its own run id: its rows were kept and its cards raised again, nothing runs until they are answered"
            : "parked turn re-opened after the restart under a new run id: its journal entry held no run, so it opens on its prompt again with its cards raised",
    );
    // Detached: the handoff waits out the whole run, and a request may sit unanswered for days without blocking boot.
    void (async () => {
        // On the record first: the answer's turn writes its own rows, and they belong under the work they answer.
        await run.waitUntilRecorded();
        if (followUp === undefined) {
            return;
        }
        // The answer to a restored card is a person's, which reopens the conversation should it have been archived since.
        await services.agents.clearArchived([conversationId]);
        const started = await services.turns.start(followUp);
        if (typeof started !== "string") {
            services.logger.info({ conversationId }, "parked turn resumed: the user's answer continues its session");
            return;
        }
        if (started !== "busy") {
            services.logger.warn({ conversationId, refusal: started }, "parked turn's answer not delivered: the conversation refused it");
            return;
        }
        // A starter that does not wait behind the promised resume took the conversation first (an automation's fire, a
        // re-run, a fix press). The answer is still the person's words, so it goes where theirs would: into that turn
        // where it takes words, else behind it in the queue, rather than nowhere.
        const said = await services.turns.say({ turn: followUp, voice: "person" });
        if ("delivered" in said) {
            services.logger.info(
                { conversationId, delivered: said.delivered },
                "parked turn's answer went to the turn that took the conversation first, or waits behind it",
            );
        } else {
            services.logger.warn({ conversationId, said }, "parked turn's answer not delivered: the conversation took nothing");
        }
    })().catch((error: unknown) => services.logger.error({ err: error, conversationId }, "parked turn's answer failed to resume it"));
    return undefined;
};

// A parked turn whose cards could not be put back: the refusal or the error is spent as an attempt, so one that can
// never come back (its conversation archived, say) stops being tried at every boot once the cap is reached, and then
// stands on the record as interrupted, with the reason in the log (2026-10-05).
const parkedNotRestored = async (services: Services, entry: JournalledTurn, reason: string, drawn: readonly TranscriptRow[] | undefined): Promise<void> => {
    const { conversationId } = entry.turn;
    if (!parkedRestoreSpent({ ...entry, attempts: entry.attempts + 1 })) {
        await spendAttempt(services, entry);
        services.logger.warn({ conversationId, reason, attempts: entry.attempts + 1 }, "parked turn not restored this boot, tried again at the next");
        return;
    }
    await settleParked(services, entry, reason, drawn);
};

// Puts a parked turn's cards back, or, once it has failed to come back as often as it may, gives it up.
export const restoreParked = async (services: Services, entry: JournalledTurn): Promise<void> => {
    // What it drew before it asked, and after: its run's log, else what the entry carried while its card was up.
    const drawn = await drawnOf(services, entry);
    if (parkedRestoreSpent(entry)) {
        await settleParked(services, entry, "spent", drawn);
        return;
    }
    const refused = await rehydrateParkedTurn(services, entry, drawn).catch((error: unknown) => {
        services.logger.error({ err: error, conversationId: entry.turn.conversationId }, "parked turn failed to rehydrate");
        return errorMessage(error);
    });
    if (refused !== undefined) {
        await parkedNotRestored(services, entry, refused, drawn);
    }
};

// Gives a parked turn up for good: its cards are not coming back, and its conversation's record says it was cut.
const settleParked = async (services: Services, entry: JournalledTurn, reason: string, drawn: readonly TranscriptRow[] | undefined): Promise<void> => {
    const { conversationId } = entry.turn;
    // The rows it had drawn; the provider's store is asked only without them.
    const recorded = await recordInterruptedTurn(services, entry.turn, entry.sessionId ?? entry.turn.sessionId, entry.startedAt, {
        drawn,
        run: entry.run?.id,
    })
        // a record that could not be written is the warning's `recorded: false` below; the turn is
        // given up either way.
        .catch(() => false);
    if (recorded) {
        await dropRunLog(services, entry);
    }
    await consumeEntry(services, entry);
    recordInterrupted(services, entry, `its cards could not be put back (${reason}), given up`, Date.now());
    services.logger.warn(
        { conversationId, reason, attempts: entry.attempts, recorded, ...opt("previousRun", entry.run?.id) },
        "parked turn given up: its cards could not be put back after every try, so it stands on the record as interrupted",
    );
};

// A cut turn with no card up: written down from what it drew (its run's log, else the provider's own store), then run
// again under the boot's policy, or left standing as interrupted.
export const recordOrRerun = async (
    services: Services,
    entry: JournalledTurn,
    { resume, resumedWhy, cost }: { readonly resume: RestartResume; readonly resumedWhy: string; readonly cost: string | undefined },
    now: number,
): Promise<void> => {
    const drawn = await drawnOf(services, entry);
    const recordedAs = { drawn, run: entry.run?.id };
    const { spent, stale } = resumeBars(entry, now, anotherRerunEarned(entry, drawn, resume, previousRun()));
    // A restart memory caused holds its turns for the memory release, whatever the restart answer (memory-restart.ts).
    if (resume.memory !== undefined && !spent && !stale) {
        await holdCutForMemory(services, entry, resume.memory, recordedAs, now);
        return;
    }
    if (!resume.resume || spent || stale) {
        // Recorded from the provider's own session store before the entry clears, so a failed write keeps the
        // journal instead of losing the turn. Uses the journal's session id, not the registry's, which may still
        // point at the prior turn.
        const recovered = await recordInterruptedTurn(services, entry.turn, entry.sessionId ?? entry.turn.sessionId, entry.startedAt, recordedAs);
        if (!recovered) {
            services.logger.warn(
                { conversationId: entry.turn.conversationId },
                "interrupted turn transcript could not be recovered; journal entry was retained",
            );
            return;
        }
        await dropRunLog(services, entry);
        await consumeEntry(services, entry);
        const why = notResumedWhy(resume, spent, entry.attempts);
        recordInterrupted(services, entry, `not resumed: ${why}`, now);
        services.logger.info(
            { ...cutTurnFields(services, entry), why, spent, stale, policy: resume },
            "interrupted turn not resumed: the interruption stands on the record",
        );
        return;
    }
    // The cut turn never settled, so nothing recorded it, and the re-run's prompt carries the restart note, which
    // records a notice where the user's bubble would be: written here, before the re-run, or the message is gone
    // from the record (and from the receipts seeded off it). A failed write keeps the entry, attempt unspent.
    if (!(await recordInterruptedTurn(services, entry.turn, entry.sessionId ?? entry.turn.sessionId, entry.startedAt, { resuming: true, ...recordedAs }))) {
        services.logger.warn(
            { conversationId: entry.turn.conversationId },
            "interrupted turn transcript could not be written before its re-run; journal entry was retained",
        );
        return;
    }
    await dropRunLog(services, entry);
    // The attempt is spent on disk before the turn restarts; this write has to survive the death it guards against.
    await spendAttempt(services, entry);
    // What was said into it while it ran rides the re-run's note, since its session may never have taken it in.
    await restartCutTurn(services, entry, { why: resumedWhy, cost, said: saidMidTurn(drawn) }, now);
};

// Why a cut turn stays on the record rather than running again, in the words its line and its ledger row carry: the
// boot's policy first, then the turn's own bars.
const notResumedWhy = (resume: RestartResume, spent: boolean, attempts: number): string => {
    if (!resume.resume) {
        return notResumedReason(resume);
    }
    return spent ? rerunsSpentWhy(attempts) : "it is older than a re-run is wanted";
};

// What every line about a journalled turn a restart cut says of it: which conversation, the run it was, the session it
// ran in, and where it ran.
const cutTurnFields = (services: Services, entry: JournalledTurn): Record<string, unknown> => {
    const { agent, harness, account, model, conversationId } = withRuntimeDefaults(entry.turn);
    return {
        conversationId,
        ...opt("previousRun", entry.run?.id),
        ...opt("sessionId", entry.sessionId ?? entry.turn.sessionId),
        provider: agent,
        harness,
        ...opt("model", model),
        ...opt("account", account ?? services.agents.entry(conversationId)?.profile.account),
        attempts: entry.attempts + 1,
    };
};

/* A CUT TURN RUNS AGAIN ON WHAT ITS ACCOUNT HAS LEFT, AND THE LINE SAYS WHAT THAT IS. A restart once re-ran a turn on a
   Codex allowance spent on every account, and its loop retried the refusals for 2h42m with nothing in the log between
   "restart auto-resume fired" and the refusal (2026-10-11); another re-ran three subagents onto one, and two sat on the
   translator's Retry-After for what would have been 3h48m (2026-10-13). The re-run starts as any turn does, and a turn
   the sandbox starts onto an allowance its records call spent is held at the door (spent-door.ts): nothing is sent, and
   the hold is the one a refusal would have left, booked for the reopening and said on its card. The fleet's reading
   rides the line either way, so the log says which it was. */
const restartCutTurn = async (
    services: Services,
    entry: JournalledTurn,
    { why, cost, said }: { readonly why: string; readonly cost: string | undefined; readonly said?: string | undefined },
    now: number,
): Promise<void> => {
    const turn = restartTurnOf(entry, [cost, said].filter((part) => part !== undefined).join("\n"));
    const fields = cutTurnFields(services, entry);
    const { agent, model } = withRuntimeDefaults(turn);
    const spent = await spentRung(services, { provider: agent, model: model ?? "" }, now);
    const headroom = spent === undefined ? { headroom: "not known spent" } : { headroom: "spent", spent: spent.reason, ...opt("reopensAt", spent.reopensAt) };
    const started = await services.turns.start(turn, { attempts: entry.attempts + 1 });
    if (typeof started === "string") {
        recordInterrupted(services, entry, `its re-run was refused (${started})`, now);
        services.logger.info({ ...fields, why, ...headroom, refusal: started }, "restart auto-resume not started: the conversation refused the re-run");
        return;
    }
    recordInterrupted(services, entry, `re-run as run ${started.id}`, now);
    const line = { ...fields, run: started.id, why, ...headroom };
    if (spent === undefined) {
        services.logger.info(line, "restart auto-resume fired: the turn the restart cut runs again under a new run id");
        return;
    }
    services.logger.info(line, "restart auto-resume on an allowance the fleet reads as spent: the re-run is held at the door until it reopens");
};

// Uses resumedTurn's own rules for the prompt and session; the journal just renames the fields a failure record uses.
const restartTurnOf = (entry: JournalledTurn, tail: string): ConversationTurn =>
    resumedTurn(
        { input: entry.turn, sessionId: entry.sessionId },
        // The journal's session is the one this run reported, so a runtime took the request in.
        { reason: "restart", tail: tail === "" ? undefined : tail, ...retiredNote(entry.turn, entry.sessionId !== undefined) },
    );

// What the restart this boot follows cost, once the boot marker has said how the previous run ended; undefined before.
export const restartCostNow = (): string | undefined => {
    const run = previousRun();
    return run === undefined ? undefined : restartCost(run, scratchPutBack());
};
