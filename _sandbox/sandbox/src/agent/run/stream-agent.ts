import { recordSurroundingsSaid } from "../prompt/surroundings.js";
import { randomUUID } from "node:crypto";
import { anySignal } from "@intentic/base/async";
import { inGitCallerPart, withGitCallerPart } from "@intentic/base/git";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { ContextTrim } from "@intentic/sandbox-contract/schemas/context-trim";
import type { PromptFingerprint } from "@intentic/sandbox-contract/schemas/keep-warm";
import type { SnapshotTurn } from "@intentic/sandbox-contract/schemas/history";
import type { TranscriptRow, TurnNote } from "@intentic/sandbox-contract/events/transcript";
import type { HandedOff, HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { createOutboundSniffer, sniffedCommands } from "../../activity/outbound.js";
import { turnCliEnv } from "./harness/turn-env.js";
import type { Services } from "../../composition.js";
import { REPO_SYNC_NOTE_TITLE, type RepoSync, syncAdvisory, syncWorkspaceRepos } from "../../workspace/layout/sync-repos.js";
import { startAnchor, type TurnPlacement } from "../../conversations/worktrees/isolation.js";
import { withSetupRetry } from "../../workload/namespace-holder.js";
import { retryNote, setupNotes, type SetupRefusal, type SetupSink, withSetupRefusal } from "./placement/setup-refusal.js";
import { fencedRefusal, type IsolationRefusal } from "./placement/fence-refusal.js";
import { warmTouchedCrates } from "../../conversations/worktrees/build-outputs/warm-touched.js";
import { startDomainAnchor } from "../../conversations/worktrees/domain-anchor.js";
import { authRootOf } from "../../state-paths.js";
import { linkSkillsIntoHome } from "../../store/skills/home-skill-links.js";
import { freshStartTaken } from "../../conversations/long-lived/session-rollover.js";
import { type PersistedAgent, worktreeOf } from "../../conversations/registry/agents-store.js";
import { holdDigest, holdToken, servedFor } from "../providers/claude/claude-relay.js";
import { ensureComposedWorktree } from "../context/conversation-context.js";
import { delegationLimits } from "../subagents/starting/limits.js";
import type { LandingHooks } from "../../conversations/land/turn-landing.js";
import { settleLandingInBackground, versionMainTree } from "../../conversations/land/version-landed.js";
import { mainTurnVersion } from "../../conversations/land/saves/main-turn-version.js";
import { resolveConflictNow } from "../../conversations/land/settle/resolve-conflict.js";
import { turnStartIndex } from "../../sessions/turn-transcript.js";
import { type ChildSupervisor, childSupervisor, isSpawnedChild, spawnDepthOf } from "../subagents/children.js";
import { type ScriptRunDoor, scriptRunDoor } from "../subagents/workflows/script-runs.js";
import { runtimeFrames } from "./frames/runtime-frames.js";
import { turnShellEdits } from "../tools/agent-shell-edits.js";
import { withDocuments } from "../tools/produced-documents.js";
import { withShownPicturesKept } from "../tools/shown-pictures.js";
import type { AgentRequest, TurnBase, TurnHooks, TurnSpec } from "../providers/agent-request.js";
import { composeWirePrompt } from "../prompt/turn-preamble.js";
import { applyTrim, trimFrame, type TurnTrimState } from "../prompt/window/context-trim.js";
import { promptDisclosure } from "../prompt/prompt-disclosure.js";
import { briefingOf, type TurnBriefing } from "../prompt/turn-briefing.js";
import type { ConversationTurn, RoutedTurn } from "../../seams/turn-starter.js";
import { type LiveRun, liveRunOf } from "../../conversations/actor/conversation-holdings.js";
import type { RefSnapshot } from "../../conversations/worktrees/stray-work.js";
import { type Held, heldRunOf, type Takeover, TakeoverFailed } from "./held/held.js";
import { believeTokens, heldFor, placementTaken, reclaimingCards, toolsHeld } from "./held/held-turn.js";
import { type AskServices, askDepsOf, toolGrantsOf } from "../../conversations/asks/ask-calls.js";
import { opt } from "../../opt.js";
import { type PreflightClock, preflightClock } from "./turn/preflight-clock.js";
import { type ActiveTurn, SteeringQueue } from "../checkpoints/agent-steering.js";
import { takeCheckpointNote } from "../checkpoints/checkpoint-worktree.js";
import { setupNotesOf } from "../../conversations/worktrees/lifecycle/checkout-hooks.js";
import { withSwitchTold } from "./turn/turn-switch.js";
import type { HeldTurn } from "./turn/holds/held-turn.js";
import { keepableOf, keptWarmOf, noteKeepable } from "./turn/keepable-request.js";
import { endPulse, pulseFrame } from "./turn/turn-pulse.js";
import { mirrorOpensOnParent } from "./placement/runner-child-note.js";
import { dispatchAccountRouted } from "./placement/runner-account.js";
import { askedRunner, openedHereNotice, openingRunner, unfitForRunner } from "./placement/runner-fit.js";
import { editorContextNote } from "./turn/turn-interactions.js";
import { withRuntimeHistory } from "../../sessions/vocabulary/runtime-history.js";
import { handoffStateNote } from "../prompt/handoff-state.js";
import { nameAgentTitle } from "../models/title-namer.js";
import { announceRuntime, earlyStopOf, goesOut, onceSent, setOut } from "./turn/unsent/setting-out.js";
import { sessionToResume, handoffOf, attachmentsOf } from "./turn/turn-preflight-input.js";
import { trimDelivery, type ColdTrimBasis } from "./turn/cold-trim.js";
import { carriedOffOf, handoffWayOf, keptHandoffOf, type Replaced, replaceHeld, withUnsentWords } from "./turn/holds/handoff-way.js";
import { heldAtTheDoor } from "./turn/holds/spent-door.js";
import { spentBeforeSetup } from "./turn/holds/spent-reading.js";
import { roomBeforeSetup } from "./turn/holds/turn-room.js";
import { withProfileLoop } from "./decide/turn-loop.js";
import { type Continuation, continuationInput, continuationOf, continuationTrim, type FreshContinuation, freshContinuationOf } from "./turn/holds/turn-continuation.js";
import { planTurn, type TurnPlan, type TurnExperimentStamps } from "./turn/turn-plan.js";
import { type ErrorFrame, remintFor } from "./frames/classify-failure.js";
import { codedFailure, refusalFrame } from "./frames/error-frames.js";
import { armPlan, privacyTurnRefusal } from "../providers/adapter.js";
import { classified, type FailedTurn } from "./frames/failed-turn.js";
import { decorateFrame, silentEnding, withSilentEnding } from "./frames/frame-decorators.js";
import { recordFrame, settleAnswered, turnActivity } from "./frames/frame-effects.js";
import { createTurnFrames, type TurnFrames } from "./frames/frame-reducers.js";
import { dropIfStopped, endedAfterStop } from "./frames/stop-grace.js";
import { withOwedSpend } from "./settle/owed-spend.js";
import { performSettlement } from "./settle/settle-turn.js";
import { plannedOf, settleProvenTurn } from "./settle/turn-settlement.js";
import {
    cardsFramed,
    conversationIdentity,
    heldBeforeOpening,
    mainTreePlacement,
    type Placement,
    placedTurn,
    refusedBegin,
    runnerPlacement,
    unpairedRunner,
    mainTreeCheckpoint,
} from "./placement/turn-placement.js";
import { type WorktreeRun, worktreePlacement } from "./placement/worktree-placement.js";
import { jailedPlacementOf, turnAccessOf } from "./placement/jail-placement.js";
import { type ReachWatch, reachWatch } from "./placement/turn-reach.js";
import { turnCloser } from "./placement/turn-close.js";
import { standingOn } from "../../conversations/actor/parked-cards.js";
import { AgentDomainRefusedError, agentExecutionScope, assertAgentExecution, withAdmittedAgentExecution, type AgentExecutionAdmission, type AgentExecutionContext } from "../../workload/agent-execution.js";
import { admitUnlessStandby, refusalCodeOf } from "../../system/standby/standby.js";
import { errorMessage } from "@intentic/base/errors";

// One turn from placement to settlement (streamAgent): placed, prepared, run on its provider, folded, settled.

// Whether this turn enters the namespace, asked in one place so three callers can't disagree. A property of the
// runtime: the Claude Code loop, Codex and Cursor enter it (agent-runtimes.ts), each with its own process born there.
const entersNamespace = (input: RoutedTurn): boolean => capabilitiesOf(input.agent, input.harness).isolation === "namespace";

// What the turn was told before the user's own words, filed for the chat to show. The preamble's notes ride the
// message and land in the transcript; the system prompt reaches the model and nothing else, so this file is the only
// place it can be read back. Composed from the request the adapter is about to be handed, and never awaited: a reader
// opens it minutes later, and a turn must not wait on a file to start.
const recordSystemPrompt = (services: Services, input: RoutedTurn, request: AgentRequest): void => {
    const conversationId = input.conversationId;
    // A spawned child files nothing: no chat draws its opening, and the conversation purge only names registry
    // entries, so its record would be written and never reclaimed.
    if (isSpawnedChild(services.conversations, conversationId)) {
        return;
    }
    const capabilities = capabilitiesOf(input.agent, input.harness);
    void services.promptRecord
        .record(conversationId, promptDisclosure({ capabilities, request, at: Date.now() }))
        .catch((error: unknown) => services.logger.warn({ err: error }, "prompt: recording what this turn was told failed"));
};

// A turn turned away before its runtime ran: why, then its end.
function* endedOn(why: AgentEvent): Generator<AgentEvent> {
    yield why;
    yield { kind: "done" };
}

// One agent turn as AgentEvents (`input.agent` picks the adapter); owns the turn's /agent/stop abort and /agent/steer queue.
export async function* streamAgent(services: Services, sent: ConversationTurn, signal: AbortSignal | undefined): AsyncGenerator<AgentEvent> {
    // Read before routing, title helpers, placement, or a remote dispatch. An unreadable policy is not root mode.
    let admission: AgentExecutionAdmission;
    try {
        admission = await admitUnlessStandby(services.agentExecution);
    } catch (error) {
        yield* endedOn({ kind: "error", code: refusalCodeOf(errorMessage(error)), message: errorMessage(error) });
        return;
    }
    let steering: SteeringQueue | undefined;
    try {
        // Routed as it comes in, for a caller that reached the body without the port (a suite, a runner's mirror).
        const input = withRuntimeDefaults(sent);
        // A controller of the turn's own, since /agent/stop ends this turn and not the caller's; the caller's signal still
        // ends it. Linked with anySignal rather than a listener on the caller's, which a caller that outlives the turn
        // would keep for good.
        const controller = new AbortController();
        const turnSignal = anySignal(controller.signal, signal);
        // Steering exists only where the runtime declares it; others register abort alone.
        steering = capabilitiesOf(input.agent, input.harness).steering ? new SteeringQueue() : undefined;
        if (steering !== undefined) {
            heldRunOf(services.conversations, liveRunOf(services.conversations, input.conversationId))?.hearSteers(steering);
        }
        const control: ActiveTurn = { abort: () => controller.abort(), ...(steering !== undefined ? { steering } : {}) };
        yield* runConversationTurn(services, input, admission, turnSignal, control);
    } finally {
        steering?.close();
        services.agentExecution.close(admission);
    }
}

// The runner a conversation runs on: the first request picks it, where its model can run there (runner-fit.ts), and later
// turns follow the registry.
const runnerOf = (services: Services, existing: PersistedAgent | undefined, input: RoutedTurn): string | undefined =>
    existing === undefined ? openingRunner(services, input) : worktreeOf(existing)?.runner;

// A runner is isolated by construction, and so is a conversation that opens here in one's place; otherwise a fresh
// conversation takes the request's placement and later turns follow the registry. The role no longer chooses: every
// caller already asks for isolation now.
const isolatedOf = (existing: PersistedAgent | undefined, input: RoutedTurn, runner: string | undefined): boolean => {
    if (runner !== undefined) {
        return true;
    }
    return existing === undefined ? input.isolated === true || askedRunner(input) !== undefined : existing.placement.kind === "worktree";
};

// Where the conversation's turn runs. The runner and the worktree compose their checkout with the same decision; only
// a local placement runs the turn's body here.
const placementOf = (
    services: Services,
    input: RoutedTurn,
    admission: AgentExecutionAdmission,
    signal: AbortSignal | undefined,
    steering: SteeringQueue | undefined,
    conversation: {
        readonly id: string;
        readonly snapshot: SnapshotTurn;
        readonly runner: string | undefined;
        readonly isolated: boolean;
        readonly coldTrimBasis: ColdTrimBasis | undefined;
    },
): Placement => {
    const { id, snapshot, runner } = conversation;
    const landing: LandingHooks = {
        settleLanding: (conversationId, land) => settleLandingInBackground(services, conversationId, land),
        resolveConflict: (conversationId, conflicts) => void resolveConflictNow(services, conversationId, conflicts),
    };
    if (runner !== undefined) {
        return runnerPlacement(
            services,
            { input, conversationId: id, snapshot, runner, signal },
            {
                ...landing,
                // A spawned child opens on its parent's current work, as a local one does, only on a runner that pins
                // its turn there; any other runner would rebase it onto its own main line (runner-child-note.ts).
                compose: () =>
                    ensureComposedWorktree(services, input, id, input.worktreeBase, entersNamespace(input), { mirror: true, fromParent: mirrorOpensOnParent(services, id, runner) }),
                // On the account its route lands on (runner-account.ts). A failed turn is carried on by this sandbox, never the
                // runner, and the turn is settled here too (runner-settlement.ts).
                dispatch: (worktree) => {
                    goesOut(liveRunOf(services.conversations, id), signal);
                    return dispatchAccountRouted(services, input, runner, worktree, signal);
                },
            },
        );
    }
    // Where the turn's work went besides its branch: installs read at its open, its frames' half at its settle, all noted at close (turn-reach.ts).
    const reach = reachWatch(services, id);
    if (!conversation.isolated) {
        return mainTreePlacement(
            () => runTurn(services, input, admission, signal, undefined, steering, snapshot, reach, conversation.coldTrimBasis),
            reach,
            mainTurnVersion(services, id),
        );
    }
    return worktreePlacement(
        services,
        { input, conversationId: id, snapshot, signal, reach, ...opt("takeover", refsTaken(services, id)) },
        {
            compose: (base, targets) => ensureComposedWorktree(services, input, id, base, entersNamespace(input), { fromParent: true, targets }),
            // A runner's main lines are its parent's: what differs in its copy is its own daemon's, and committed there the
            // rebase would carry it into the conversation's branch, and home with it.
            versionMain: async (repos) => (services.runnerParent.current === undefined ? versionMainTree(services, repos) : []),
            run: (worktree) => runTurn(services, input, admission, signal, worktree, steering, snapshot, reach, conversation.coldTrimBasis),
            ...landing,
        },
    );
};

// What tells the commits of a turn whose agent an earlier daemon started from what stood before it.
const refsTaken = (services: Services, conversationId: string): { readonly refs: RefSnapshot } | undefined => {
    const takeover = heldRunOf(services.conversations, liveRunOf(services.conversations, conversationId))?.takeover;
    return takeover === undefined ? undefined : { refs: new Map(Object.entries(takeover.record.refs ?? {})) };
};

// The placement of a turn that may be held before its workspace is set up, which takes a minute on a busy machine: for
// memory (holds/turn-room.ts), and before that for a spent allowance, which answers in seconds (holds/spent-reading.ts) and
// which no wait for room would help. As it came for a runner, which is this sandbox's only to dispatch to and judges its
// own memory. Held for memory alone in an unprivileged domain, whose turn is placed in one or refused, and going on from a
// trimmed copy of its session, which is cut from the hold it replaces as it is prepared, so one held on its allowance
// before that would resume the whole session instead.
const heldFirst = (
    services: Services,
    input: RoutedTurn,
    admission: AgentExecutionAdmission,
    signal: AbortSignal | undefined,
    runner: string | undefined,
    placement: Placement,
): Placement => {
    const trims = (): boolean => {
        const resume = services.conversations.state(input.conversationId)?.resume;
        return handoffWayOf(input, resume?.held ?? resume?.setAside) === "trim";
    };
    if (runner !== undefined) {
        return placement;
    }
    const roomFirst = roomBeforeSetup(services, input, signal, placement);
    if (admission.mode !== "root" || trims()) {
        return roomFirst;
    }
    return heldBeforeOpening(
        roomFirst,
        () => spentBeforeSetup(services, input, signal),
        (refusal) => runHeldTurn(services, input, admission, signal, refusal),
    );
};

// The fleet-registry lifecycle around every turn: `conversationId` acquires the mutex and publishes frames, and where
// the conversation is placed decides what runs around the turn's own body.
async function* runConversationTurn(
    services: Services,
    input: RoutedTurn,
    admission: AgentExecutionAdmission,
    signal: AbortSignal | undefined,
    control: ActiveTurn,
): AsyncGenerator<AgentEvent> {
    const { steering } = control;
    const { conversationId } = input;
    const takeover = heldRunOf(services.conversations, liveRunOf(services.conversations, conversationId))?.takeover;
    // Placement belongs to the conversation, and a fresh one naming an unpaired runner is refused before it exists.
    const existing = services.agents.entry(conversationId);
    const asked = askedRunner(input);
    if (existing === undefined && asked !== undefined && !(await services.runners.enrolled(asked))) {
        yield* endedOn({ kind: "error", message: unpairedRunner(asked), own: true });
        return;
    }
    const runner = runnerOf(services, existing, input);
    const unfit = runner === undefined ? undefined : unfitForRunner(services, input, runner);
    if (unfit !== undefined) {
        yield* endedOn({ kind: "error", code: "runner-unfit", message: unfit, own: true });
        return;
    }
    // A runner calls its provider from its own machine, past this sandbox's privacy shield: while the shield masks, only
    // a trusted provider may run there.
    const unshieldedRunner =
        runner === undefined ? undefined : await services.privacyShield.refusal({ provider: input.agent, conversationId, route: "runner" });
    if (unshieldedRunner !== undefined) {
        yield* endedOn(refusalFrame(privacyTurnRefusal(unshieldedRunner), false));
        return;
    }
    // A fenced conversation runs only inside the sandbox its fence builds here (isolationOf); a runner is told nothing
    // of the fence and would run the turn over its whole copy of the workspace. Refused, either half of the latch.
    if (runner !== undefined && (existing?.identity.areas ?? input.areas) !== undefined) {
        yield* endedOn({
            kind: "error",
            message: "This conversation is limited to some folders of the workspace, and a runner cannot keep it to them yet. Run it here instead.",
            own: true,
        });
        return;
    }
    const isolated = isolatedOf(existing, input, runner);
    // begin starts fresh turn readings; retain the last measured cache clock, including keep-warm refreshes.
    const coldTrimBasis = services.conversations.state(conversationId)?.turn;
    const begin = services.conversations.send(conversationId, {
        kind: "begin",
        turn: { ...conversationIdentity(input, conversationId, { isolated, runner }), ...opt("pickSeen", input.pick?.at) },
    });
    // The turn's stop and steering are lent in the same breath its begin is granted, and never to a turn refused: lent
    // first, a refused turn took them from the live one and cleared them as it unwound, so that one could no longer be
    // stopped or steered.
    if (begin.reply === "begun") {
        services.conversations.registerTurn(conversationId, control);
    }
    const began = await begin.settled;
    if (began !== "begun") {
        if (began === "archived") {
            services.logger.info({ conversationId }, "turn not begun: the conversation is archived, and only a person reopens it");
        }
        yield* refusedBegin(began);
        return;
    }
    const run = liveRunOf(services.conversations, conversationId);
    const stoppedEarly = signal?.aborted === true;
    if (stoppedEarly) {
        // The stop was said to a conversation with no turn to mark, so its card and queue are told of it now.
        services.conversations.send(conversationId, { kind: "stop", ending: earlyStopOf(run) });
    }
    if (takeover !== undefined && personSteered(run)) {
        services.conversations.send(conversationId, { kind: "person-steered" });
    }
    // Acquire before dispatch and worktree composition, not after the helper's asynchronous gates: the title owns
    // its view independently until its whole detached call settles, even if this turn closes admission first.
    // A plain workspace placement refuses unprivileged execution until a helper-domain placement exists.
    // A spawned child is named by its parent's words already (its spawn's description): no side call names it (2026-12-01),
    // nor a turn stopped before it began. Asked once the turn's own request has left: its words go nowhere before that.
    (stoppedEarly || takeover !== undefined || spawnDepthOf(services.conversations, conversationId) > 0 ? Promise.resolve() : withAdmittedAgentExecution(services.agentExecution, admission, { localCwd: services.workspace.root },
        (execution) => onceSent(run, () => nameAgentTitle(services, execution, conversationId, input.prompt)),
    )).catch((error: unknown) => services.logger.warn({ err: error }, "agents: title naming failed"));
    // Read once above the placement, so every placement checkpoints under the same index.
    const snapshot: SnapshotTurn = { conversationId, index: await turnStartIndex(services, input) };
    const placement = placementOf(services, input, admission, signal, steering, { id: conversationId, snapshot, runner, isolated, coldTrimBasis });
    const placed = placedTurn(
        services.conversations,
        conversationId,
        cardsFramed(takeover === undefined ? heldFirst(services, input, admission, signal, runner, placement) : placement, services.cards),
        turnCloser(services, conversationId, steering, signal),
        input.unattended === true,
    );
    // Its opening was said when it opened, by the daemon before this one.
    if (takeover !== undefined) {
        yield* placed;
        return;
    }
    // Said on the first turn alone: the window that sent it names the runner it had picked on every later one too.
    const openedHere = runner === undefined && (existing?.totals.turns ?? 0) === 0 ? openedHereNotice(services, input) : undefined;
    if (openedHere !== undefined) {
        yield openedHere;
    }
    // Told first what it switched to since the turn before, `existing` being the record before begin rewrote it.
    yield* withSwitchTold(services, conversationId, existing, input, placed);
}

// Whether a person spoke into a turn as it ran, by the rows an earlier daemon drew of it.
const personSteered = (run: Pick<LiveRun, "rows"> | undefined): boolean => run?.rows.some((row, at) => at > 0 && row.role === "user" && row.speaker?.kind !== "sandbox") === true;

const HANDOFF_STATUS = "handoff";

// What a fresh session is told beside the transcript: the tree, the proof, the checklist, only for a turn seeded from the record.
const handoffNoteFor = async (
    services: Services,
    input: RoutedTurn,
    history: readonly unknown[],
    held: HeldTurn | undefined,
): Promise<TurnNote | undefined> =>
    history.length === 0
        ? undefined
        : handoffStateNote(services, {
              conversationId: input.conversationId,
              standing: held?.standing,
              checklist: held?.checklist,
              retiredSessionId: held?.sessionId ?? services.agents.entry(input.conversationId)?.sessionId,
          });

// In unprivileged mode every turn runs in an agent domain, a main-tree turn as much as an isolated one; what cannot be
// placed in one is refused, never run as root instead. Only Claude Code so far: the other runtimes keep their homes and
// logins in the auth root, which the domain masks, and Cursor's turn host and the shared servers are not domain-placed.
const domainIsolationOf = async (
    services: Services,
    input: RoutedTurn,
    worktree: WorktreeRun | undefined,
    localCwd: string,
    sshSocket: string | undefined,
): Promise<TurnPlacement | { readonly refused: string }> => {
    if (worktree?.fence !== undefined) {
        return {
            refused: "This conversation is limited to some folders of the workspace, and the unprivileged agent domain cannot hold such a conversation yet. Set the agent domain back to root to run it.",
        };
    }
    if (capabilitiesOf(input.agent, input.harness).runtime !== "claude-code") {
        return {
            refused: "Only Claude Code runs inside the unprivileged agent domain so far. Switch this conversation to a Claude model, or set the agent domain back to root.",
        };
    }
    if (!(await services.turnIsolation.available())) {
        return {
            refused: "This sandbox cannot build namespaces (it has no CAP_SYS_ADMIN), so the unprivileged agent domain cannot run here. Set the agent domain back to root, or recreate the sandbox with it.",
        };
    }
    const plan = await services.turnIsolation.planFor(localCwd, undefined);
    const anchor = await withSetupRetry(
        () =>
            startDomainAnchor({
                plan,
                historyRoot: services.config.historyRoot,
                authRoot: authRootOf(services.config),
                conversationId: input.conversationId,
                sshSocket,
                logger: services.logger,
            }),
        { onRetry: retryNote(services, input) },
    );
    return { plan, anchor };
};

// Built only for the runtime that enters the namespace; others stay cwd'd, told so in the prompt instead.
const isolationOf = async (
    services: Services,
    input: RoutedTurn,
    mode: AgentExecutionAdmission["mode"],
    worktree: WorktreeRun | undefined,
    localCwd: string,
    cliEnv: Readonly<Record<string, string>>,
    sink: SetupSink,
): Promise<TurnPlacement | undefined | { readonly refused: string } | IsolationRefusal> => {
    const notes = setupNotes(services, input, sink);
    if (mode === "unprivileged") {
        return domainIsolationOf(services, input, worktree, localCwd, cliEnv["SSH_AUTH_SOCK"]);
    }
    if (worktree?.fence !== undefined) {
        const refused = await fencedRefusal(services, input);
        if (refused !== undefined) {
            return refused;
        }
        const plan = await services.turnIsolation.planFor(localCwd, worktree.fence);
        const access = await turnAccessOf(services, input);
        return { plan, anchor: await startAnchor(plan, notes), ...opt("access", access) };
    }
    // While conversations can be private, every other turn too, main tree and worktree alike (jail-placement.ts).
    const jailed = await jailedPlacementOf(services, input, localCwd, cliEnv["SSH_AUTH_SOCK"], notes);
    if (jailed !== undefined) {
        return jailed;
    }
    if (worktree === undefined || !entersNamespace(input)) {
        return undefined;
    }
    const plan = await services.turnIsolation.planFor(localCwd, undefined);
    if (!(await services.turnIsolation.available())) {
        return { plan };
    }
    return { plan, anchor: await startAnchor(plan, notes) };
};

// What a conversation turn's gates ask of its actor as they go: whether a person has steered it, whether a card
// restored after a restart already granted a tool, and how a command asks a person.
const actorAsks = (services: AskServices, conversationId: string): Pick<TurnHooks, "steered" | "restoredGrant" | "toolGrants" | "commandCards"> => ({
    steered: () => services.conversations.state(conversationId)?.steered === true,
    restoredGrant: (tool) => services.conversations.send(conversationId, { kind: "grant-taken", tool }).reply,
    toolGrants: toolGrantsOf(services, conversationId),
    commandCards: { conversationId, ...askDepsOf(() => services) },
});

// The request every arm builds on: the words as the model reads them, where it runs, the knobs the turn named, and
// what its conversation's actor answers live.
const baseRequestOf = (
    services: AskServices & Pick<Services, "cards">,
    input: RoutedTurn,
    turn: {
        readonly execution: AgentExecutionContext;
        readonly history: readonly TranscriptRow[];
        readonly cwd: string;
        readonly isolation: TurnPlacement | undefined;
        readonly signal: AbortSignal | undefined;
        readonly cliEnv: Record<string, string>;
        readonly resumed: string | undefined;
    },
): TurnBase => {
    // Editor context attaches to THIS message, so it folds in before the older history preamble wraps it.
    const prompt = input.editorContext !== undefined ? `${input.prompt}\n\n${editorContextNote(input.editorContext)}` : input.prompt;
    return {
        execution: turn.execution,
        spec: {
            prompt: turn.history.length > 0 ? withRuntimeHistory(prompt, turn.history, input.conversationId) : prompt,
            cwd: turn.cwd,
            // Which agent the children this turn spawns belong to.
            conversationId: input.conversationId,
            spawnDepth: spawnDepthOf(services.conversations, input.conversationId),
            ...opt("isolation", turn.isolation),
            ...opt("sessionId", turn.resumed),
            // Only onto the session it was cut from: a session the runtime no longer holds opened fresh instead.
            ...opt("resumeAt", turn.resumed !== undefined && turn.resumed === input.sessionId ? input.resumeAt : undefined),
            ...opt("model", input.model),
            ...opt("effort", input.effort),
            // Rides the same path as `effort`: through turn-plan's own gates, not straight to an adapter.
            ...opt("fast", input.fast),
        },
        policy: {
            ...opt("permissionMode", input.permissionMode),
            ...opt("allowedTools", input.allowedTools),
            // Nobody at a composer when it started: told to the judge and the prompt, never a reason to refuse a card.
            // Lost when the request was split into groups on 2026-09-23 and wired back on 2026-09-30.
            ...opt("unattended", input.unattended === true ? true : undefined),
            ...opt("safeguardFallback", input.safeguardFallback === true ? true : undefined),
        },
        tools: Object.keys(turn.cliEnv).length > 0 ? { cliEnv: turn.cliEnv } : {},
        hooks: {
            // A card this turn raises without naming its conversation is still one that conversation's standing yes answers.
            cards: standingOn(services.cards, input.conversationId),
            ...actorAsks(services, input.conversationId),
        },
        signal: turn.signal ?? new AbortController().signal,
    };
};

// The children and workflow runs this turn may start: none behind an outside wake, or at the delegation depth (limits.ts
// SUBAGENT_DEPTH, child-gates.ts depthGate), where every spawn is refused, so a child that deep is offered no tool that
// spawns or steers children and is not told it may.
export const maySpawn = (actors: Pick<Services["conversations"], "holdings">, input: Pick<RoutedTurn, "conversationId" | "outsideWake">, depthLimit: number): boolean =>
    input.outsideWake === undefined && spawnDepthOf(actors, input.conversationId) < depthLimit;
const childrenOf = (services: Services, input: RoutedTurn, depthLimit: number): ChildSupervisor | undefined =>
    maySpawn(services.conversations, input, depthLimit) ? childSupervisor(services, { conversationId: input.conversationId, lane: { provider: input.agent, model: input.model, ...opt("effort", input.effort) } }) : undefined;
const workflowsOf = (services: Services, input: RoutedTurn, cwd: string, depthLimit: number): ScriptRunDoor | undefined =>
    maySpawn(services.conversations, input, depthLimit) ? scriptRunDoor(services, { conversationId: input.conversationId, cwd }) : undefined;

// Everything a turn resolves before it can be planned: where it runs, the session it resumes and what a fresh one is
// told, the request every arm builds on, the readings its frames fold into, and the repo sync already under way.
interface Preflight {
    readonly context: Parameters<typeof planTurn>[2];
    readonly isolation: TurnPlacement | undefined;
    readonly effectiveCwd: string;
    readonly frames: TurnFrames;
    // What a fresh session is told beside the record: a summary, where the hand-off asked for one, then the measured state.
    readonly handoffNotes: readonly TurnNote[];
    // How a spent allowance's held turn continued, where a person had a choice of ways (agent/providers/limit-handoff.ts).
    readonly handedOff: HandedOff | undefined;
    // How the conversation went on in a fresh session instead of its old one (holds/turn-continuation.ts).
    readonly freshStart: Continuation["freshStart"];
    // How many of the conversation's layers its placement set aside to come up (layer-repair.ts), for the chat's notice.
    readonly repaired: number | undefined;
    readonly coldTrimStamps: TurnExperimentStamps;
    readonly repoSync: Promise<RepoSync[]> | undefined;
    readonly carriedOff: boolean;
}

const preflight = async (
    services: Services,
    input: RoutedTurn,
    executionScope: ReturnType<typeof agentExecutionScope>,
    signal: AbortSignal | undefined,
    worktree: WorktreeRun | undefined,
    steering: SteeringQueue | undefined,
    clock: PreflightClock,
    coldTrimBasis: ColdTrimBasis | undefined,
    replaced: Replaced,
    rollover: FreshContinuation | undefined,
): Promise<Preflight | { readonly refused: string } | IsolationRefusal | SetupRefusal> => {
    const { held, way } = replaced;
    // The apps' state as the turn found it, snapshotted while the rest of the setup runs (app-state/app-state.ts).
    const appStateBefore = services.appState.beforeTurn(input.conversationId);
    // Shared with the boot-time condition-watch restore, so a drifted second copy can't quietly stop working.
    const cliEnv = await turnCliEnv(services, input.conversationId);
    clock.mark("env");
    const attachments = await attachmentsOf(services.workspace.root, input);
    if ("refused" in attachments) {
        return attachments;
    }
    // Before the turn's namespace takes its view of the image's skills: every workspace skill reads there too
    // (home-skill-links.ts). Best-effort: a turn without the links still has each skill where it lives.
    try {
        await linkSkillsIntoHome(services.config.builtInSkillsDir, services.workspace.root);
    } catch (error) {
        services.logger.warn({ err: error }, "skills: could not link the workspace's skills into the image's folder");
    }
    // Two paths: `localCwd` is the daemon's tree; `effectiveCwd` is the root as the agent sees it.
    const localCwd = worktree?.cwd ?? services.workspace.root;
    // What the placement did by itself on the way up (its one repair), said by the turn once it is placed.
    const sink: SetupSink = {};
    const placed = await withSetupRefusal(services, input, () => isolationOf(services, input, executionScope.mode, worktree, localCwd, cliEnv, sink));
    if (placed !== undefined && "refused" in placed) {
        return placed;
    }
    const isolation = placed;
    // Ownership begins immediately on acquisition, before probes, history, settings or planning can fail.
    const execution = executionScope.acquire({ localCwd, ...opt("isolation", isolation) });
    clock.mark("isolation");
    signal?.throwIfAborted();
    const effectiveCwd = execution.cwd;
    // Kicked off early to overlap setup; opposite the pre-turn rebase, into the user's checkout.
    const repoSync =
        worktree !== undefined
            ? undefined
            : syncWorkspaceRepos(services, 60_000).catch((error: unknown) => {
                  services.logger.warn({ err: error }, "repo sync failed");
                  return [];
              });
    const settings = await services.perf.track("turn.plan.settings", {}, () => services.sandboxSettings.get());
    // A trimmed hand-off resumes a copy of the session; a summary or a fresh start opens a fresh one instead.
    const trim = await continuationTrim(services, input, settings, held, coldTrimBasis, way, rollover);
    const turnInput = continuationInput(trim.turn, way, rollover);
    // Asks the runtime's store whether it still holds the named session: a session id is a claim, not a fact.
    const resumed = await sessionToResume(services, turnInput, execution);
    const delivery = trimDelivery(trim, resumed);
    const record = await handoffOf(services, turnInput, resumed);
    // A new topic opens on nothing that was said before it.
    const topic = rollover?.why === "topic";
    const history = topic ? [] : record;
    // What is TRUE beside what was said, measured by the sandbox; rides the request as one more note.
    const handoffNote = await handoffNoteFor(services, input, history, held);
    const going = await continuationOf(services, execution, { input, history, ...opt("leaving", topic ? record : undefined), held, way, rollover, resumed, delivery, signal, localCwd });
    clock.mark("history");
    const base = baseRequestOf(services, turnInput, { execution, history, cwd: effectiveCwd, isolation, signal, cliEnv, resumed });
    const frames = createTurnFrames(effectiveCwd, resumed, Date.now(), turnShellEdits(localCwd, effectiveCwd, services, input));
    const context = {
        base,
        attachmentPaths: attachments.paths,
        localCwd,
        effectiveCwd,
        cliEnv,
        steering,
        settings,
        ...opt("resync", worktree?.resync),
        ...opt("catchUp", worktree?.catchUp),
        ...opt("children", childrenOf(services, input, delegationLimits(services.conversations).depth)),
        ...opt("workflows", workflowsOf(services, input, localCwd, delegationLimits(services.conversations).depth)),
    };
    await appStateBefore;
    clock.mark("app-state");
    return {
        context,
        isolation,
        effectiveCwd,
        frames,
        handoffNotes: [...setupNotesOf(input.conversationId), ...going.notes, ...(handoffNote === undefined ? [] : [handoffNote])],
        handedOff: going.handedOff,
        freshStart: going.freshStart,
        coldTrimStamps: going.stamps,
        repoSync,
        carriedOff: carriedOffOf(input, held),
        repaired: sink.repaired,
    };
};

// What the message grew before reaching the model, and what the model's window would not let it grow. Both, together,
// because they are one disclosure asked from two sides: an empty note list is not one, and a shed note has no message
// to be drawn beside, so the trim frame is the only place its absence can be said.
//
// The trim speaks on every turn it applies rather than once per conversation. A turn forty messages down that ran thin
// without saying so is the failure this exists to stop, and switching to a larger model simply stops the line.
function* preambleDisclosure(notes: readonly TurnNote[], trim: ContextTrim | undefined): Generator<AgentEvent> {
    if (notes.length > 0) {
        yield { kind: "preamble", notes: [...notes] };
    }
    if (trim?.window !== undefined) { // peers released before harness profiles require the window (agent-events.ts)
        yield { kind: "context_trim", ...trim, window: trim.window };
    }
}

// The message's final note list, and the one frame naming what the window kept out of it. Together, because the two
// notes assembled here (the repo-sync advisory, the hand-off state) reach the window LAST and must face the same one
// the rest already did — the hand-off note is the largest of them — and because the reader is owed one list rather
// than planning's followed by this one's.
const sentNotes = (
    assembled: readonly TurnNote[],
    briefing: TurnBriefing,
    trim: TurnTrimState | undefined,
): { readonly notes: TurnNote[]; readonly trim: ContextTrim | undefined } => {
    // Through the card's briefing once more: these two missed the filter in planning, and the frame below must name
    // exactly what was sent rather than what was assembled.
    const { notes, state } = applyTrim(trim, briefing.keep([...assembled]));
    return { notes, trim: trimFrame(state) };
};

type PlannedTurn = Extract<TurnPlan, { readonly ok: true }>;

// The request as the runtime gets it. The repo-sync advisory goes first among its notes, as the first thing a turn
// should know, and the checkpoint note right after it, since both say what changed in the checkout before the turn; the
// hand-off's measured state goes last, beside the envelope and the words it describes; and the wire prompt is composed
// from the list the window let through, which is the list the preamble discloses.
const wireOf = (
    plan: PlannedTurn,
    advisory: string | undefined,
    checkpoint: TurnNote | undefined,
    handoffNotes: readonly TurnNote[],
): { readonly request: AgentRequest; readonly notes: TurnNote[]; readonly trim: ContextTrim | undefined } => {
    const planned = plan.request.spec;
    const leading: TurnNote[] = [
        ...(advisory === undefined ? [] : [{ title: REPO_SYNC_NOTE_TITLE, text: advisory }]),
        ...(checkpoint === undefined ? [] : [checkpoint]),
    ];
    const spec: TurnSpec = leading.length === 0 ? planned : { ...planned, notes: [...leading, ...(planned.notes ?? [])] };
    const { notes, trim } = sentNotes([...(spec.notes ?? []), ...handoffNotes], plan.briefing, plan.contextTrim);
    return { request: { ...plan.request, spec: { ...spec, prompt: composeWirePrompt(notes, spec.prompt) } }, notes, trim };
};

// A planned turn, ready to run: the plan, the request as the runtime gets it, and where it runs.
interface PreparedTurn {
    // The turn as the model is asked it (withUnsentWords), which a failure holds, so a press sends all of it again.
    readonly asked: RoutedTurn;
    readonly plan: PlannedTurn;
    readonly request: AgentRequest;
    readonly isolation: TurnPlacement | undefined;
    readonly effectiveCwd: string;
    readonly frames: TurnFrames;
    readonly carriedOff: boolean;
    readonly keptHandoff: HandoffOffer | undefined;
    // Held before its workspace was set up: whatever tree it would have run in, it left nothing to snapshot there.
    readonly unplaced?: true;
}

// Preflight, then the plan, then the notes the message grew and the checkpoint it can be rewound to; a refusal at any
// gate ends the turn here with its frame and `done`.
async function* prepareTurn(
    services: Services,
    input: RoutedTurn,
    executionScope: ReturnType<typeof agentExecutionScope>,
    signal: AbortSignal | undefined,
    worktree: WorktreeRun | undefined,
    steering: SteeringQueue | undefined,
    turn: SnapshotTurn,
    coldTrimBasis: ColdTrimBasis | undefined,
): AsyncGenerator<AgentEvent, PreparedTurn | undefined> {
    const clock = preflightClock();
    const replaced = replaceHeld(services, input);
    // A long-lived session grown past its budget, or a message that asks, starts fresh rather than re-reading its whole session.
    const rollover = await freshContinuationOf(services, input, coldTrimBasis, replaced.way !== undefined);
    // A summary hand-off asks a model before the turn's own does, which takes a while on a long conversation: said.
    const summarizing = replaced.way === "summary" || rollover?.summarize === true;
    const run = liveRunOf(services.conversations, input.conversationId);
    if (summarizing) {
        goesOut(run, signal);
        yield {
            kind: "agent_status",
            key: HANDOFF_STATUS,
            text:
                rollover === undefined
                    ? "Writing a summary of the conversation for the hand-off…"
                    : rollover.why === "topic"
                      ? "Starting a new topic: reading your standing preferences…"
                      : "Starting a fresh session: writing a summary of the conversation…",
        };
    }
    // A person's words the held turn never got to the model go first (handoff-way.ts), on the loop its profile picks (turn-loop.ts).
    const asked = await withProfileLoop(services, withUnsentWords(input, replaced.held));
    const ready = await preflight(services, asked, executionScope, signal, worktree, steering, clock, coldTrimBasis, replaced, rollover);
    if (summarizing) {
        yield { kind: "agent_status", key: HANDOFF_STATUS, text: null };
    }
    if ("refused" in ready) {
        yield* endedOn(refusalFrame("code" in ready ? { code: ready.code, message: ready.refused } : { message: ready.refused }, input.unattended === true));
        return undefined;
    }
    if (ready.handedOff !== undefined) {
        yield { kind: "handoff", ...ready.handedOff };
    }
    if (ready.freshStart !== undefined) {
        await freshStartTaken(services, input.conversationId);
        yield { kind: "fresh_start", ...ready.freshStart.event };
    }
    if (ready.repaired !== undefined) {
        yield { kind: "workspace_repaired", layers: ready.repaired };
    }
    signal?.throwIfAborted();
    const planned = await planTurn(services, asked, ready.context);
    const plan = planned.ok ? { ...planned, experiments: { ...planned.experiments, ...ready.coldTrimStamps } } : planned;
    if (!plan.ok) {
        // The outer preparation scope owns release, including a generator return while disclosing this refusal.
        yield* endedOn(refusalFrame(plan, input.unattended === true));
        return undefined;
    }
    clock.mark("plan");
    dropIfStopped(plan, signal);
    // Fast-forwards repos with a remote before the agent reads them; pulled files count as user-authored.
    const advisory = ready.repoSync === undefined ? undefined : syncAdvisory(await ready.repoSync);
    clock.mark("repoSync");
    // Taken here, after placement anchored the turn: the capture that anchor just made is told in this very prompt.
    const checkpoint = takeCheckpointNote(input.conversationId, run?.departure);
    const wire = wireOf(plan, advisory, checkpoint, ready.handoffNotes);
    yield* preambleDisclosure([...wire.notes, ...(ready.freshStart?.carried ?? [])], wire.trim);
    recordSystemPrompt(services, input, wire.request);
    const { notes, sessionId } = wire.request.spec;
    void onceSent(run, () => recordSurroundingsSaid(services.conversations, input.conversationId, { notes, fresh: sessionId === undefined }));
    // An isolated turn takes no history capture: history covers only the main tree, which it never touches.
    if (worktree === undefined) {
        yield* inGitCallerPart("turn.checkpoint", mainTreeCheckpoint(services, turn));
    }
    clock.mark("snapshot");
    clock.report(services.logger);
    const { isolation, effectiveCwd, frames, carriedOff } = ready;
    return { asked, plan, request: wire.request, isolation, effectiveCwd, frames, carriedOff, keptHandoff: keptHandoffOf(replaced) };
}

// A turn whose agent an earlier daemon started (run/held), planned again so its tools, gates and cards answer as they did.
// Nothing of its opening is done again: what the agent was told, and what stood before it, is as it was.
const prepareTakenOver = async (
    services: Services,
    input: RoutedTurn,
    executionScope: ReturnType<typeof agentExecutionScope>,
    signal: AbortSignal | undefined,
    worktree: WorktreeRun | undefined,
    steering: SteeringQueue | undefined,
    held: Held,
    takeover: Takeover,
): Promise<PreparedTurn> => {
    const { record } = takeover;
    const cliEnv = await turnCliEnv(services, input.conversationId);
    const localCwd = worktree?.cwd ?? services.workspace.root;
    const isolation = await placementTaken(services, localCwd, worktree !== undefined, takeover);
    const execution = executionScope.acquire({ localCwd, ...opt("isolation", isolation) });
    const effectiveCwd = execution.cwd;
    const settings = await services.sandboxSettings.get();
    const asked = await withProfileLoop(services, input);
    const base = baseRequestOf(services, asked, { execution, history: [], cwd: effectiveCwd, isolation, signal, cliEnv, resumed: record.resumed });
    const depth = delegationLimits(services.conversations).depth;
    const shellEdits = turnShellEdits(localCwd, effectiveCwd, services, input);
    // On the account its agent runs on, which nothing it was refused since can change under it.
    const plan = await planTurn(services, { ...asked, accountPicked: true, ...opt("account", record.account) }, {
        base: { ...base, hooks: { ...base.hooks, cards: reclaimingCards(base.hooks.cards, takeover.parked) } },
        takenOver: true,
        attachmentPaths: [],
        localCwd,
        effectiveCwd,
        cliEnv,
        steering,
        settings,
        ...opt("resync", worktree?.resync),
        ...opt("catchUp", worktree?.catchUp),
        ...opt("children", childrenOf(services, input, depth)),
        ...opt("workflows", workflowsOf(services, input, localCwd, depth)),
    });
    if (!plan.ok || plan.account !== record.account) {
        held.giveUp();
        throw new TakeoverFailed(plan.ok ? "its account is not the one this turn would run on" : plan.message);
    }
    dropIfStopped(plan, signal);
    believeTokens(services, plan.request, input.conversationId, held, takeover);
    return {
        asked,
        plan,
        request: plan.request,
        isolation,
        effectiveCwd,
        frames: createTurnFrames(effectiveCwd, record.resumed, Date.now(), async (since) => (held.replaying ? [] : shellEdits(since))),
        carriedOff: false,
        keptHandoff: undefined,
    };
};

// What a running turn knows about itself, which each failure of it is decided on (frames/failed-turn.ts).
interface TurnState extends FailedTurn {
    readonly request: AgentRequest;
    readonly frames: TurnFrames;
}

// A stored Claude account's token is stood in for by the account's current one while the turn runs
// (privacy/gateway/current-credential.ts). Execution ownership lives in the outer preparation scope, not here: that
// scope also closes on preflight/planning failure and generator return before a runtime ever starts.
const holdTurn = (credential: AgentRequest["credential"]): (() => void) => (credential.kind === "claude-oauth" ? holdToken(credential.token) : () => {});

// One agent turn's body, on the main tree or inside an isolated worktree; the cwd override is the one binding point
// every adapter and session store follows. Prepared and planned, then every frame through the pipeline (suppressed if
// the turn was stopped, folded into the readings, its writes made, its failure classified or its stamps applied), then
// settled from the readings.
async function* runTurn(
    services: Services,
    input: RoutedTurn,
    admission: AgentExecutionAdmission,
    signal: AbortSignal | undefined,
    worktree: WorktreeRun | undefined,
    steering: SteeringQueue | undefined,
    // Which conversation message this turn answers, for its checkpoint.
    turn: SnapshotTurn,
    // Takes the frames' half of where the work went; its placement reads the rest as the turn closes.
    reach: ReachWatch,
    coldTrimBasis: ColdTrimBasis | undefined,
): AsyncGenerator<AgentEvent> {
    const executionScope = agentExecutionScope(services.agentExecution, admission);
    try {
        const held = heldRunOf(services.conversations, liveRunOf(services.conversations, input.conversationId));
        const prepared =
            held?.takeover === undefined
                ? yield* inGitCallerPart("turn.preflight", prepareTurn(services, input, executionScope, signal, worktree, steering, turn, coldTrimBasis))
                : await prepareTakenOver(services, input, executionScope, signal, worktree, steering, held, held.takeover);
        if (prepared === undefined) {
            return;
        }
        yield* runPreparedTurn(services, prepared.asked, signal, worktree, prepared, reach);
    } catch (error) {
        if (!(error instanceof AgentDomainRefusedError)) { throw error; }
        // Log once per refusal with the structured check that failed, so a repeating role/startIn mismatch is diagnosable.
        services.logger.warn({ err: error, conversationId: input.conversationId, check: error.check, startIn: input.startIn }, "agent-domain-refused: turn refused before it ran");
        yield* endedOn(refusalFrame({ code: error.code, message: error.message }, input.unattended === true));
    } finally {
        executionScope.dispose();
    }
}

// The body of a turn held before its workspace was set up (holds/spent-reading.ts): the refusal alone, through the frames,
// the hold and the settlement a turn held at the door has (turn-plan.ts), so its card, its booking and its re-run are
// theirs. It stands in the main checkout, which it neither reads nor writes. The session is the one the turn named, as
// the last turn left it; one going on by a summary has left that session.
async function* runHeldTurn(
    services: Services,
    input: RoutedTurn,
    admission: AgentExecutionAdmission,
    signal: AbortSignal | undefined,
    refusal: ErrorFrame,
): AsyncGenerator<AgentEvent> {
    const cwd = services.workspace.root;
    const executionScope = agentExecutionScope(services.agentExecution, admission);
    try {
        const execution = executionScope.acquire({ localCwd: cwd });
        const replaced = replaceHeld(services, input);
        const asked = await withProfileLoop(services, withUnsentWords(input, replaced.held));
        const resumed = replaced.way === "summary" ? undefined : asked.sessionId;
        const base = baseRequestOf(services, asked, { execution, history: [], cwd, isolation: undefined, signal, cliEnv: {}, resumed });
        // The held loop sends nothing, so the container's credential (which spends nothing) is what it carries.
        const armed = armPlan(heldAtTheDoor(refusal), { ...base, credential: { kind: "container" } });
        const plan: PlannedTurn = { ...armed, briefing: briefingOf(undefined), experiments: {}, door: true };
        yield* runPreparedTurn(
            services,
            asked,
            signal,
            undefined,
            {
                asked,
                plan,
                request: armed.request,
                isolation: undefined,
                effectiveCwd: cwd,
                frames: createTurnFrames(cwd, resumed),
                carriedOff: carriedOffOf(asked, replaced.held),
                keptHandoff: keptHandoffOf(replaced),
                unplaced: true,
            },
            { framed: () => {} },
        );
    } finally {
        executionScope.dispose();
    }
}

async function* runPreparedTurn(
    services: Services,
    input: RoutedTurn,
    signal: AbortSignal | undefined,
    worktree: WorktreeRun | undefined,
    prepared: PreparedTurn,
    reach: Pick<ReachWatch, "framed">,
): AsyncGenerator<AgentEvent> {
    const { plan, request, isolation, effectiveCwd, frames, carriedOff, keptHandoff } = prepared;
    assertAgentExecution(request.execution, request.spec);
    const provider = input.agent;
    const account = plan.account;
    const attribution = { ...opt("account", account), ...opt("actor", input.actor) };
    const run = liveRunOf(services.conversations, input.conversationId);
    const holding = heldRunOf(services.conversations, run);
    const takeover = holding?.takeover;
    const replaying = (): boolean => holding?.replaying === true;
    // This turn's identity in the activity log, minted here so its events join as one row.
    const turnId = takeover?.record.turnId ?? randomUUID();
    // Tees every frame past the activity sniffer: an extension's outward command (`whatsapp send`) is only visible here.
    const sniffer = createOutboundSniffer(
        takeover === undefined ? services : { logger: services.logger, activity: { ...services.activity, append: async (row) => (replaying() ? undefined : services.activity.append(row)) } },
        turnId,
        await sniffedCommands(services),
    );
    // A checkout of its own is given a Cargo workspace's build once the turn touches that workspace.
    const warmCrates = worktree === undefined ? undefined : warmTouchedCrates(services, worktree.id);
    const record = turnActivity(services, { input, provider, turnId, attribution, sessionId: () => frames.readings().sessionId });
    const minted = remintFor(input, account, request);
    const state: TurnState = {
        input,
        turnId,
        run: run?.id,
        provider,
        model: request.spec.model,
        account,
        attribution,
        request,
        // The token the turn's requests last went with, not the one it started on: the gateway sends the account's
        // current token in its place (claude-relay.ts), so a refusal after a rotation refused that one.
        remint: () => (minted === undefined ? undefined : { ...minted, refusedToken: servedFor(minted.refusedToken) }),
        frames,
        carriedOff,
        keptHandoff,
        door: plan.door === true,
    };
    const aborted = (): boolean => signal?.aborted === true;
    const silent = (): string | undefined => silentEnding(frames, aborted());
    await setOut(run, request, () => frames.readings().sessionId);
    dropIfStopped(plan, signal);
    if (takeover === undefined) {
        record({ type: "turn.started", content: input.prompt.slice(0, 2_000) });
    }
    const startedAt = takeover === undefined ? Date.now() : (run?.startedAt ?? Date.now());
    announceRuntime(services, state, run, startedAt);
    const held = await heldFor(services, { held: holding, input, turnId, account, request, isolation, refs: worktree?.refs, door: plan.door === true || plan.unheld === true });
    const spec: TurnSpec = held === undefined ? request.spec : { ...request.spec, held };
    const release = holdTurn(request.credential);
    const releaseEarlier = takeover?.record.tokens.oauth === undefined ? undefined : holdDigest(takeover.record.tokens.oauth);
    // The prefix this turn's requests were built from, as the CLI announced it; what a cache refresh must match.
    let fingerprint: PromptFingerprint | undefined;
    try {
        // A stopped runtime that never winds down is walked away from, so the stop frees the conversation.
        const stoppable = endedAfterStop(runtimeFrames(services, input, plan.run(spec, toolsHeld(held, request.tools)), request.spec.timeouts), signal, () =>
            services.logger.warn(
                { conversationId: input.conversationId, provider, harness: input.harness, turnId },
                "turn stopped: the runtime did not wind down within its grace, so the turn ended without it",
            ),
        );
        const runtime = withShownPicturesKept(services, input.conversationId, withOwedSpend(stoppable), replaying);
        const documents = withDocuments(services, { worktree, effectiveCwd }, runtime, takeover === undefined ? undefined : { drawn: replaying, cutAt: takeover.cutAt });
        for await (const raw of withSilentEnding(documents, silent)) {
            pulseFrame(services.logger, input.conversationId, raw);
            // An abort is not a failure, said once here: every adapter reports it like a real death.
            if (raw.kind === "error" && aborted()) {
                continue;
            }
            // Every runtime's failure is read for its words at this one door (codedFailure), whichever loop said it.
            const event = keptWarmOf(services, input.conversationId, raw.kind === "error" ? codedFailure(raw) : raw);
            fingerprint = event.kind === "init" ? (event.prompt ?? fingerprint) : fingerprint;
            sniffer.observe(event);
            const answeredAt = frames.note(event);
            // What the daemon before did with a frame it drew is done.
            if (!replaying()) {
                warmCrates?.(event);
                settleAnswered(services, provider, account, request.spec.model, answeredAt);
                recordFrame(services, event, { provider, account, record });
            }
            yield event.kind === "error"
                ? await classified(services, event, state)
                : decorateFrame(event, { attribution, provider, oauth: request.credential.kind === "claude-oauth", spawned: (request.spec.spawnDepth ?? 0) > 0 });
        }
    } finally {
        release();
        releaseEarlier?.();
        endPulse(input.conversationId, turnId);
        const spawned = isSpawnedChild(services.conversations, input.conversationId);
        noteKeepable(services, input.conversationId, keepableOf(services, { input, request, account, sessionId: frames.readings().sessionId, fingerprint, spawned }));
        const settlement = await settleProvenTurn(services, {
            ...state,
            aborted: aborted(),
            isolated: worktree !== undefined || prepared.unplaced === true,
            spawnedChild: spawned,
            isolation,
            ...plannedOf(plan),
            startedAt,
        });
        if (holding?.writtenElsewhere !== true) {
            await holding?.settling();
            withGitCallerPart("turn.settle", () => performSettlement(services, settlement, { record, flush: sniffer.flush, reach: reach.framed }));
        }
    }
}

