import { opt, present } from "../opt.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import type { AgentTurn, RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { isPrivacyRefusal } from "@intentic/sandbox-contract/schemas/privacy-egress";
import { canonicalHarness, providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import {
    missingRunnerCapabilities,
    type RunnerSync,
    type RunnerSyncLine,
    type RunnerSyncWork,
    type RunnerTurn,
    runnerIncomingRef,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { defaultGit } from "@intentic/base/git";
import { whenAborted, within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { mainBranchOf } from "../git/agent-refs.js";
import type { ConversationWorktree,AgentWorktrees } from "../conversations/worktrees/worktrees.js";
import type { Services } from "../composition.js";
import type { RoutedTurn } from "../seams/turn-starter.js";
import type { PrincipalChain, PrincipalChainOf } from "../access/principal-chain.js";
import { discoverRepos, ROOT_REPO } from "../workspace/layout/repo-discovery.js";
import type { RunnerClient, RunnerHub } from "./runner-peer.js";
import { followsRules, type RunnerRulesSource, sendRunnerRules } from "./runner-rules.js";
import { unreachedOn } from "./sign-ins/reach.js";
import { hostAnswering } from "../hosts/host-room.js";
import { forgetRemoteRequest, forgetRemoteRequestsOf, noteRemoteRequest } from "./runner-requests.js";
import { collectHeld, payOwedStop, type RelayContext, type RelayEnd, type RelayFrame, relayTurn, type RunnerLetGo, type RunnerLinkLost, stopRemoteTurn, supersedeOwedStop } from "./held-turns/runner-relay.js";
import { bringPageHome } from "./held-turns/runner-pages.js";
import { bringPicturesHome } from "./held-turns/runner-pictures.js";
import { inlineFiles } from "./files/runner-files.js";
import { sweepArtifactsHome, sweepOutputsHome } from "./held-turns/runner-artifacts.js";
import { workNotice } from "./held-turns/runner-work-notices.js";
import { drainEnded, runnerDraining } from "./fleet/runner-drain.js";
import type { RunnerUpdatedForTurn } from "../system/updates/runner-updates.js";
import { carriedNotice, carriedPrompt, carriesOn } from "./held-turns/runner-carry.js";

// One turn executed on a runner, the parent's side of the dispatch: mirrors the
// isolated arm's local shape, station for station.
// rules: the runner takes this sandbox's settings, privacy shield and guardrails (runner-rules.ts), or gets no turn.
// sync pull: the runner brings its mirror of each repo and the conversation's branch up to date. A spawned child cut from
// its parent's checkout has its branch moved onto the parent's newest work here first, and the runner pins its turn
// there (FollowedLine).
// runTurn: re-yields the frames a local turn would have produced, persisted and published the same way.
// sync push: delivers to refs/runner-incoming/<id> as the turn's `done` arrives, before it is relayed, and again in a
// finally, so an aborted turn still delivers what was pushed. A dropped link mid-turn is read through (runner-relay.ts): the runner finishes the turn either way, and the
// relay reads on from the frame it last had once the runner is back.
// Attachments ride inline (base64): daemon state, not repo content, so the mirror's git sync can't carry them. For the
// same reason a page the turn shows (with its video and audio), and a picture a tool card shows (a screenshot, or a file
// the turn Read from its checkout), are fetched from the runner before their frame is relayed (held-turns/runner-pages.ts,
// held-turns/runner-pictures.ts), and whatever else the turn left in its artifacts folder before its `done`
// (held-turns/runner-artifacts.ts).

// What a dispatch reads of the daemon: the runner's socket, the checkouts it mirrors, and the log.
export interface DispatchServices extends RunnerRulesSource {
    // `state`, for what the runner's hello said it guarantees (RUNNER_CAPABILITIES).
    readonly runnerHub: Pick<RunnerHub, "client" | "reconnected" | "state" | "announce">;
    // The machine each runner runs on and that machine's heartbeats, so a runner gone quiet on an awake machine is told
    // from one asleep with it (held-turns/runner-relay.ts); absent, a dropped runner is waited for up to the hour.
    readonly runners?: Pick<Services["runners"], "list">;
    readonly hostHub?: Pick<Services["hostHub"], "state">;
    // How long a dropped runner may stay away while its machine answers, and at all; the relay's own lines unless a test says.
    readonly runnerDownAfterMs?: number;
    readonly runnerGiveUpAfterMs?: number;
    // Told when the runner drops under the turn and when it is back or given up on: a spawned child's roster record,
    // which its parent's wait reads (agent/run/settle/runner-settlement.ts fills it).
    readonly runnerLink?: (conversationId: string, link: RunnerLinkLost | undefined) => void;
    readonly logger: Services["logger"];
    readonly agentWorktrees: Pick<AgentWorktrees, "mainDir" | "worktreeDir">;
    readonly workspace: Pick<Services["workspace"], "root">;
    // Where this sandbox keeps the key it re-signs a runner's page media with (runner-pages.ts).
    readonly config: Pick<Services["config"], "historyRoot">;
    // How long a turn's `done` waits for its branch; DONE_DELIVERY_MS unless a test says.
    readonly doneDeliveryMs?: number;
    // Brings the runner up to date for a turn its build cannot take (system/updates/runner-updates.ts updateForTurn), saying
    // what it waits for; absent, such a turn is refused at once.
    readonly updateRunner?: (runnerId: string, conversationId: string, signal: AbortSignal | undefined) => AsyncGenerator<"updating", RunnerUpdatedForTurn | undefined>;
    // The exact member, service, role and organisation limits the parent resolved for this dispatched turn.
    readonly principalChain: PrincipalChainOf;
}

// How far before the dispatch a sweep of the runner's artifacts reaches back: a file written as the turn opened, and a
// little latency between the two machines, still count as the turn's.
const SWEEP_SLACK_MS = 60_000;

// How far back the sweep for a collected turn reaches: the runner says nothing of when that turn opened, so as far as it
// keeps one, a day after it ended (held-turns/remote-turns.ts, its retention), and a day before that. The sweep's own
// limits (per file, per turn) bound what such a window can bring, and a file already here byte for byte costs nothing.
const COLLECTED_SWEEP_MS = 2 * 24 * 60 * 60 * 1000;

// How long a turn's `done` waits for its branch: the push queues behind the runner's other git work. Past it `done` goes
// on, and the backstop push in the dispatch's `finally` delivers once the first one is through.
const DONE_DELIVERY_MS = 120_000;

// The status line a turn waiting out its runner's update shows.
const UPDATE_STATUS = "runner-update";
// The one a turn shows while its runner's copy of the workspace is brought level: a first pull, or one after the runner
// was away for days, is minutes over a home link (4.5 on 2026-12-25), which read as a turn doing nothing.
const PULL_STATUS = "runner-pull";

// Asks, when a dropped runner has been away long enough to wonder, whether the machine it runs on still answers.
const hostAnsweringOf = (services: DispatchServices, runnerId: string): RelayContext["hostAnswering"] => {
    const { runners, hostHub } = services;
    if (runners === undefined || hostHub === undefined) {
        return undefined;
    }
    return async () => {
        const host = (await runners.list()).find((runner) => runner.id === runnerId)?.host;
        return hostAnswering(host, (door) => hostHub.state(door).pinged, Date.now());
    };
};

const relayContextOf = (services: DispatchServices, runnerId: string, conversationId: string, signal: AbortSignal | undefined): RelayContext => {
    const { runnerLink } = services;
    return {
        hub: services.runnerHub,
        logger: services.logger,
        runnerId,
        conversationId,
        historyRoot: services.config.historyRoot,
        signal,
        hostAnswering: hostAnsweringOf(services, runnerId),
        downAfterMs: services.runnerDownAfterMs,
        giveUpAfterMs: services.runnerGiveUpAfterMs,
        onLink: runnerLink === undefined ? undefined : (link) => runnerLink(conversationId, link),
    };
};

/** How a turn whose runner could not prepare its workspace ends, nothing having run there: a spawned child placed on the
 *  runner by the sandbox runs here instead on reading it (children.ts). */
export const RUNNER_PREP_FAILED = "Preparing the runner's workspace failed";

// What one sync came to: why it failed, if it did, and the conversation's work it reported handling (RunnerSyncWork).
export interface SyncOutcome {
    readonly failure: string | undefined;
    readonly works: readonly RunnerSyncWork[];
}

// Sync lines go to the log, not the transcript: they are operations plumbing (clone progress, per-repo acks), and the
// transcript's own worktree frame already tells the user where things stand. The work a line reports is the exception,
// said in the conversation by whoever drained it (workNotice).
const drainSync = async (services: Pick<DispatchServices, "logger">, stream: AsyncIterable<RunnerSyncLine>): Promise<SyncOutcome> => {
    const works: RunnerSyncWork[] = [];
    for await (const line of stream) {
        if (line.kind === "line") {
            services.logger.info({ line: line.text }, "runner sync");
            if (line.work !== undefined) {
                works.push(line.work);
            }
            continue;
        }
        return { failure: line.ok ? undefined : (line.detail ?? "the runner's workspace sync failed without saying why"), works };
    }
    return { failure: "the runner's sync stream ended without an outcome — the link likely dropped", works };
};

// The notices a sync's reported work owes the conversation, as turn frames.
const workFrames = (works: readonly RunnerSyncWork[], runnerId: string): AgentEvent[] =>
    works.map((work) => ({ kind: "agent_notice", ...workNotice(work, runnerId) }));

// The files filed here under another name than the turn's own words give them, since theirs was taken: the words went out
// as they were said, before the files came, so what they are called here is said once they have.
const renamedNotices = (placed: ReadonlyMap<string, string>): AgentEvent[] => {
    const renamed = [...placed].filter(([from, to]) => from !== to);
    return renamed.length === 0
        ? []
        : [
              {
                  kind: "agent_notice",
                  level: "info",
                  text: `Another file already had that name here, so what this turn made is filed as: ${renamed.map(([from, to]) => `${to} (it says ${from})`).join(", ")}`,
              },
          ];
};

// What a person can do about a runner on a build that cannot take a turn, closing each such refusal.
const WAYS_ON = "Update it (Devices, its Update button), or move this conversation here to go on in this sandbox.";

/** Whether a turn ended refused for its runner's build, by the refusal's own words: no try on that build changes it, so
 *  the conversation goes on in this sandbox (loops/leave-outdated-runner.ts). */
export const refusedAsOutdated = (failure: string): boolean => failure.startsWith(`${RUNNER_PREP_FAILED}: the runner "`) && failure.endsWith(WAYS_ON);

/** Why a runner cannot take a turn: its hello names no guarantee this sandbox needs (RUNNER_CAPABILITIES), so its sync
 *  may lose the turn's work; undefined when it can. A runner that has not said hello yet is judged by the turn's own
 *  sync. Prefixed like a failed preparation, so a spawned child goes on here by itself (children.ts). */
export const outdatedRunner = (services: { readonly runnerHub: Pick<RunnerHub, "state"> }, runnerId: string): string | undefined => {
    const announced = services.runnerHub.state(runnerId).announced;
    if (announced === undefined || missingRunnerCapabilities(announced.capabilities).length === 0) {
        return undefined;
    }
    return (
        `${RUNNER_PREP_FAILED}: the runner "${runnerId}" runs an older build (${announced.version}), whose sync can lose a turn's uncommitted work, so nothing was sent there.`
    );
};

/** Whether a runner opens a turn sent with `worktreeBase` on the branch as sent and rebases nothing (`pinned-turns`): the
 *  one kind a spawned child cut from its parent's checkout is placed on (agent/run/placement/runner-child-note.ts). */
export const runnerPinsTurns = (services: { readonly runnerHub: Pick<RunnerHub, "state"> }, runnerId: string): boolean =>
    services.runnerHub.state(runnerId).announced?.capabilities?.includes("pinned-turns") === true;

// Fields an older runner silently discarded. Plain turns without them retain the old compatibility path; a turn whose
// behavior depends on one goes only to a build that reconstructs the whole behavioral envelope.
const POLICY_FIELDS = [
    "actsAs",
    "accountPicked",
    "startIn",
    "checkoutPaths",
    "runAs",
    "extension",
    "runRole",
    "job",
    "origin",
    "freshOf",
    "fromBranch",
    "forkOf",
    "startFresh",
    "unattended",
    "safeguardFallback",
    "outsideWake",
    "permissionMode",
    "allowedTools",
    "editorContext",
    "resumeAt",
    "resume",
    "memoryReruns",
    "unseenRuns",
    "postures",
    "due",
    "errand",
] as const satisfies readonly (keyof RoutedTurn)[];

// The mode a build that reads no `permissionMode` runs every turn in (claude-code-runner.ts), and what the composer names
// on an ordinary message.
const MODE_UNASKED: RoutedTurn["permissionMode"] = "bypassPermissions";

const turnNeedsPolicy = (turn: RoutedTurn): boolean =>
    POLICY_FIELDS.some((field) => turn[field] !== undefined && !(field === "permissionMode" && turn[field] === MODE_UNASKED)) ||
    (turn.speaker !== undefined && turn.speaker.kind !== "person");

const takesPolicy = (services: { readonly runnerHub: Pick<RunnerHub, "state"> }, runnerId: string): boolean =>
    services.runnerHub.state(runnerId).announced?.capabilities?.includes("turn-policy") === true;

/**
 * The version of a runner whose build takes no turn of a spawned child, which nobody attends and so always names a
 * policy; undefined where it takes one, or has not said hello. Asked before a child is placed there
 * (agent/subagents/child-placement-live.ts), so it is not started on a turn that is then refused below.
 */
export const tooOldForChild = (services: { readonly runnerHub: Pick<RunnerHub, "state"> }, runnerId: string): string | undefined => {
    const { announced } = services.runnerHub.state(runnerId);
    return announced === undefined || (takesPolicy(services, runnerId) && outdatedRunner(services, runnerId) === undefined) ? undefined : announced.version;
};

/** Why a runner cannot preserve this turn's behavioral contract. Prefixed like a failed preparation, so a spawned child
 *  goes on here instead of silently gaining different permissions or losing its role. */
const unpolicyRunner = (
    services: { readonly runnerHub: Pick<RunnerHub, "state"> },
    runnerId: string,
    turn: RoutedTurn,
): string | undefined => {
    if (!turnNeedsPolicy(turn) || takesPolicy(services, runnerId)) {
        return undefined;
    }
    const version = services.runnerHub.state(runnerId).announced?.version ?? "unknown";
    return (
        `${RUNNER_PREP_FAILED}: the runner "${runnerId}" runs an older build (${version}), which would drop this turn's role, permissions or resume context. ` +
        "Nothing was sent there."
    );
};

const unmemberLimitedRunner = (services: { readonly runnerHub: Pick<RunnerHub, "state"> }, runnerId: string, chain: PrincipalChain): string | undefined => {
    if (chain.kind === "open" || services.runnerHub.state(runnerId).announced?.capabilities?.includes("member-limits") === true) {
        return undefined;
    }
    const version = services.runnerHub.state(runnerId).announced?.version ?? "unknown";
    return `${RUNNER_PREP_FAILED}: the runner "${runnerId}" runs an older build (${version}), which would ignore this turn's member, role or organisation limits. Nothing was sent there.`;
};

/** Why a runner's build cannot run this turn on this sandbox's sign-in (sign-ins/reach.ts), asked again once it is there:
 *  one that had not said hello when the turn began was let through. Undefined when it can. Prefixed like a failed
 *  preparation, so a spawned child goes on here by itself (children.ts). */
const unlentRunner = (
    services: { readonly runnerHub: Pick<RunnerHub, "state"> },
    runnerId: string,
    turn: Pick<RoutedAgentTurn, "agent" | "harness">,
): string | undefined =>
    unreachedOn(services, runnerId, turn) === undefined
        ? undefined
        : `${RUNNER_PREP_FAILED}: the runner "${runnerId}" can't use this sandbox's ${providerLabel(turn.agent)} sign-in on the build it runs, so nothing was sent there.`;

/** What a turn an older build's own privacy shield turned away ends on, in place of that shield's words: they send the
 *  owner to a setting here which that build never hears of. Undefined for every other frame, and for a runner whose shield
 *  is this sandbox's (runner-rules.ts). Prefixed like a failed preparation, so a spawned child goes on here by itself. */
const ownShieldRefusal = (
    services: { readonly runnerHub: Pick<RunnerHub, "state"> },
    runnerId: string,
    turn: Pick<RoutedAgentTurn, "agent">,
    event: AgentEvent,
): AgentEvent | undefined => {
    if (event.kind !== "error" || !isPrivacyRefusal(event.code) || followsRules(services, runnerId)) {
        return undefined;
    }
    const version = services.runnerHub.state(runnerId).announced?.version ?? "unknown";
    return {
        kind: "error",
        code: "runner-unfit",
        message:
            `${RUNNER_PREP_FAILED}: the runner "${runnerId}" runs an older build (${version}) with a privacy shield of its own, which turned ${providerLabel(turn.agent)} away ` +
            `whatever this sandbox's shield says, so nothing was sent. ${WAYS_ON}`,
    };
};

/** Why a runner cannot take a turn of a spawned child that follows its parent's checkout: its build would rebase the
 *  child's branch onto its own main line and hand back the main line's newer commits as the child's work, into the
 *  parent's checkout. Undefined when it pins turns. Prefixed like a failed preparation, so a child the sandbox placed
 *  there goes on here by itself (children.ts). */
const unpinningRunner = (services: { readonly runnerHub: Pick<RunnerHub, "state"> }, runnerId: string): string | undefined => {
    if (runnerPinsTurns(services, runnerId)) {
        return undefined;
    }
    const version = services.runnerHub.state(runnerId).announced?.version ?? "unknown";
    return (
        `${RUNNER_PREP_FAILED}: the runner "${runnerId}" runs an older build (${version}), which would rebase this subagent's branch onto its own main line ` +
        "and hand the main line's newer commits back as the subagent's work, so nothing was sent there."
    );
};

// The runner brought up to date for a turn its build cannot take, or why it was not; undefined where nothing here can
// ask for it, or the turn was stopped as it waited.
async function* broughtUp(
    services: Pick<DispatchServices, "updateRunner">,
    runnerId: string,
    conversationId: string,
    signal: AbortSignal | undefined,
): AsyncGenerator<AgentEvent, RunnerUpdatedForTurn | undefined> {
    const update = services.updateRunner?.(runnerId, conversationId, signal);
    if (update === undefined) {
        return undefined;
    }
    let said = false;
    try {
        for (let step = await update.next(); ; step = await update.next()) {
            if (step.done === true) {
                if (said) {
                    yield { kind: "agent_status", key: UPDATE_STATUS, text: null };
                }
                return step.value;
            }
            if (!said) {
                said = true;
                yield { kind: "agent_status", key: UPDATE_STATUS, text: `Updating the runner "${runnerId}", which this turn needs a newer build of` };
            }
        }
    } finally {
        // A reader gone mid-wait stops the wait too; the update goes on.
        await update.return(undefined);
    }
}

// Repo id, workspace-relative dir ("" for the root), and each repo's own main branch, read from the parent's checkout
// since the parent is the origin.
export const syncRepos = async (services: Pick<DispatchServices, "agentWorktrees">, worktree: Pick<ConversationWorktree, "repos">): Promise<RunnerSync["repos"]> => {
    const repos: { repo: string; dir: string; mainBranch: string }[] = [];
    for (const { repo } of worktree.repos) {
        const mainBranch = (await mainBranchOf(services.agentWorktrees.mainDir(repo), defaultGit).catch(() => undefined)) ?? "main";
        repos.push({ repo, dir: repo === "root" ? "" : repo, mainBranch });
    }
    return repos;
};

// The commit a ref of the parent's repo is at, undefined when it cannot be read (a branch not made yet).
const tipOf = (dir: string, ref: string): Promise<string | undefined> =>
    defaultGit(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).then(
        (out) => out.stdout.trim() || undefined,
        () => undefined,
    );

// A pull with what the parent has as it asks: every repository (RunnerSync `workspaceRepos`), and the commits its main
// lines and the turn's branch are at (`mainTip`, `branchTip`), so a runner whose copy reads them already skips those
// fetches, two per repo on every turn otherwise. Read as each pull goes, never kept: a carried turn's second pull finds
// the branch its first push moved.
const pullOf = async (services: Pick<DispatchServices, "agentWorktrees" | "workspace">, sync: RunnerSync): Promise<RunnerSync> => ({
    ...sync,
    workspaceRepos: [ROOT_REPO, ...(await discoverRepos(services.workspace.root))],
    repos: await Promise.all(
        sync.repos.map(async (entry) => {
            const dir = services.agentWorktrees.mainDir(entry.repo);
            const [mainTip, branchTip] = await Promise.all([tipOf(dir, `refs/heads/${entry.mainBranch}`), tipOf(dir, `refs/heads/${sync.branch}`)]);
            return { ...entry, ...opt("mainTip", mainTip), ...opt("branchTip", branchTip) };
        }),
    ),
});

// Chips and mentions alike: the runner resolves no path of the parent's, so everything the prompt points at ships as
// bytes (runner-files.ts).
// An attachment escaping the workspace is left behind (the turn names it; nothing of it crosses).
const inlineAttachments = async (services: DispatchServices, turn: AgentTurn): Promise<RunnerTurn["attachments"]> =>
    (await inlineFiles(services.workspace.root, services.logger, { mentions: [...(turn.attachments ?? []), ...(turn.mentions ?? [])] })).files;

// Hard-resets each repo whose incoming ref moved, the sanctioned way to move a checked-out branch, so diff, standing
// and land read a runner's work like a local turn's. Best-effort: one repo's failure must not hide another's delivery.
// `applied` holds, per repo, the tip this dispatch already moved the mirror onto.
// Answers whether every repo's delivery reached it.
const advanceMirror = async (services: Pick<DispatchServices, "logger" | "agentWorktrees">, conversationId: string, worktree: Pick<ConversationWorktree, "repos">, applied: Map<string, string>): Promise<boolean> => {
    const incoming = runnerIncomingRef(conversationId);
    let whole = true;
    for (const { repo } of worktree.repos) {
        const main = services.agentWorktrees.mainDir(repo);
        const delivered = await defaultGit(main, ["rev-parse", "--verify", "--quiet", incoming]).then(
            (out) => out.stdout.trim(),
            () => "",
        );
        if (delivered === "") {
            continue;
        }
        const checkout = services.agentWorktrees.worktreeDir(conversationId, repo);
        try {
            // The very tip this dispatch already applied (the turn's `done` delivered it, and this is the backstop's second
            // push) is left as it is: a reset would only throw away whatever moved the mirror on since. Any other tip is
            // applied, a rewind on the runner included: an older tip is the runner's history now, not a stale copy.
            if (applied.get(repo) !== delivered) {
                await defaultGit(checkout, ["reset", "--hard", delivered]);
                applied.set(repo, delivered);
            }
            // Spent: a stale incoming ref must not re-apply on a later turn that pushed nothing for this repo.
            await defaultGit(main, ["update-ref", "-d", incoming]);
        } catch (error) {
            whole = false;
            services.logger.warn({ err: error, repo, id: conversationId }, "runner dispatch: advancing the mirror failed");
        }
    }
    return whole;
};

// What a delivery came to: whether all of it is in the mirror, and the work the push reported.
interface Delivery {
    readonly home: boolean;
    readonly works: readonly RunnerSyncWork[];
}

// The turn's branch back from the runner, over whichever socket it holds now (the one the turn started on may be long
// gone), then the mirror moved onto it; answers with the work the push reported (snapshots an older build set aside,
// sent home). A runner out of reach keeps the branch: the next dispatch on this conversation collects its turn and
// delivers it before pulling (runner-relay.ts collectHeld), and a pull never resets away work it did not deliver
// (runner-sync.ts).
const deliverBranch = async (
    services: Pick<DispatchServices, "runnerHub" | "logger" | "agentWorktrees">,
    runnerId: string,
    sync: RunnerSync,
    worktree: ConversationWorktree,
    applied: Map<string, string>,
): Promise<Delivery> => {
    const client = services.runnerHub.client(runnerId);
    if (client === undefined) {
        services.logger.info({ id: sync.conversationId, runner: runnerId }, "runner dispatch: the runner is out of reach, so its branch comes back with the next turn here");
        return { home: false, works: [] };
    }
    const pushed = await pushHome(services, client, sync, worktree, applied);
    if (pushed.failure !== undefined) {
        services.logger.warn({ id: sync.conversationId, reason: pushed.failure }, "runner dispatch: push after the turn failed");
    }
    return { home: pushed.failure === undefined, works: pushed.works };
};

// The one door of a runner's a push takes.
export interface RunnerSyncDoor {
    readonly syncWorkspace: (sync: RunnerSync) => Promise<AsyncIterable<RunnerSyncLine>>;
}

/** One push from the runner over `client`, then the mirror moved onto what came: what the push came to, a failure to
 *  reach the runner included. */
export const pushHome = async (
    services: Pick<DispatchServices, "logger" | "agentWorktrees">,
    client: RunnerSyncDoor,
    sync: RunnerSync,
    worktree: Pick<ConversationWorktree, "repos">,
    applied: Map<string, string>,
): Promise<SyncOutcome> => {
    let pushed: SyncOutcome;
    try {
        pushed = await drainSync(services, await client.syncWorkspace(sync));
    } catch (error) {
        pushed = { failure: errorMessage(error), works: [] };
    }
    const whole = await advanceMirror(services, sync.conversationId, worktree, applied);
    return whole || pushed.failure !== undefined ? pushed : { ...pushed, failure: "the branch it delivered could not be applied here" };
};

/**
 * What the runner is told about a spawned child with its turn, written by the parent where the child's record is: the
 * note it opens with, on a turn that carries its brief, and the schema its parent asked its result in, on every turn.
 */
export interface DispatchedChild {
    readonly note?: TurnNote;
    readonly resultSchema?: RunnerTurn["resultSchema"];
    // How deep it sits under the spawns above it, on every turn: the runner offers and tells it what a child here is.
    readonly spawnDepth?: RunnerTurn["spawnDepth"];
    // Where a child cut from its parent's checkout sits on it, per repo, once `FollowedLine.follow` moved it: the runner
    // pins the turn there instead of rebasing it onto its main line.
    readonly worktreeBase?: RunnerTurn["worktreeBase"];
}

/**
 * A spawned child cut from its parent's checkout follows that checkout, as a local child's does as its turn opens. Run
 * after whatever the runner held came home and before the pull, so the runner takes the parent's newest work (a sibling
 * landed into it, edits the parent made since) and nothing delivered afterwards resets it away; answers the frames that
 * say where the branch moved. Only a runner that pins turns takes such a turn (runnerPinsTurns).
 */
export interface FollowedLine {
    readonly follow: () => Promise<readonly AgentEvent[]>;
}

// What the runner is handed for this turn: the dispatch's residue, attachments inline.
const runnerTurnOf = async (
    services: DispatchServices,
    input: RoutedTurn,
    branch: string,
    child: (() => Promise<DispatchedChild>) | undefined,
    principalChain: PrincipalChain,
): Promise<RunnerTurn> => {
    const [attachments, told] = await Promise.all([inlineAttachments(services, input), child?.()]);
    const {
        agent,
        harness,
        placement: _placement,
        autoLand: _autoLand,
        attachments: _attachmentPaths,
        unseenRuns: _unseenRuns,
        checkoutPaths: _checkoutPaths,
        postures: _postures,
        ...behavior
    } = input;
    return {
        ...present(behavior),
        ...opt("unseenRuns", input.unseenRuns === undefined ? undefined : [...input.unseenRuns]),
        ...opt("checkoutPaths", input.checkoutPaths === undefined ? undefined : [...input.checkoutPaths]),
        ...opt(
            "postures",
            input.postures === undefined
                ? undefined
                : present({ ...input.postures, avoidAccounts: input.postures.avoidAccounts === undefined ? undefined : [...input.postures.avoidAccounts] }),
        ),
        conversationId: input.conversationId,
        principalChain,
        prompt: input.prompt,
        branch,
        provider: agent,
        // Spelled canonically, so a turn on its provider's default loop reads `native` to the runner. An older build is sent
        // Claude Code turns alone (sign-ins/reach.ts), and those spell `native` or `claude-code`, which every build knows.
        harness: canonicalHarness(agent, harness),
        ...opt("attachments", attachments),
        ...opt("childNote", told?.note),
        ...opt("resultSchema", told?.resultSchema),
        ...opt("spawnDepth", told?.spawnDepth),
        ...opt("worktreeBase", told?.worktreeBase),
        // The runner's running token totals come as `spend` frames, which book a turn its runner's restart cut short
        // (agent/run/settle/runner-spend.ts); a runner older than the field sends none, as before.
        relaySpend: true,
    };
};

// Ties an answer back to where its card came from (runner-requests.ts); `resolved` is the card's last word.
const noteCards = (runnerId: string, conversationId: string) => (event: AgentEvent): readonly AgentEvent[] => {
    const requestId = (event as { requestId?: unknown }).requestId;
    if (typeof requestId === "string" && requestId !== "") {
        if (event.kind === "resolved") {
            forgetRemoteRequest(requestId);
        } else {
            noteRemoteRequest(requestId, { runnerId, conversationId, question: event.kind === "question" });
        }
    }
    return [event];
};

// Everything before the live turn: a stop owed to the runner, the turn it still holds from before (collected, its branch
// and files home first), the guarantees its sync needs, and the pull. Answers with the client the turn runs over, or
// undefined when the turn ends here, what was said about why already yielded.
async function* prepareRunner(at: {
    readonly services: DispatchServices;
    readonly runnerId: string;
    readonly turn: RoutedTurn;
    readonly client: RunnerClient;
    readonly context: RelayContext;
    readonly relayed: RelayFrame;
    readonly applied: Map<string, string>;
    readonly worktree: ConversationWorktree;
    readonly home: Parameters<typeof sweepArtifactsHome>[0];
    readonly sync: (op: "pull" | "push") => RunnerSync;
    readonly line: FollowedLine | undefined;
    readonly principalChain: PrincipalChain;
    // Set once its runner was updated for this turn: a build that still cannot take it is not updated for it again.
    readonly updated?: true;
}): AsyncGenerator<AgentEvent, RunnerClient | undefined> {
    const { services, runnerId, client, context, relayed, applied, worktree, home, sync, line } = at;
    await payOwedStop(context, client);
    // A turn the runner still holds from before (one this sandbox lost) comes home first: a pull would reset it.
    const earlier = yield* collectHeld(context, client, relayed);
    if (earlier.collected) {
        yield* workFrames((await deliverBranch(services, runnerId, sync("push"), worktree, applied)).works, runnerId);
        // Its files too, before the live turn's own window starts after it: its pictures came with their cards, but
        // a PDF, a video or an evidence file it left would otherwise never come home.
        yield* await sweepArtifactsHome(home, COLLECTED_SWEEP_MS);
        yield* await sweepOutputsHome(
            home,
            COLLECTED_SWEEP_MS,
            worktree.repos.map(({ repo }) => ({ repo, checkout: services.agentWorktrees.worktreeDir(sync("pull").conversationId, repo) })),
        );
    }
    if (earlier.end !== undefined && earlier.end.outcome !== "done") {
        return undefined;
    }
    // Checked here, after what the runner held came home and before the pull that would put this turn's work in its
    // hands: a runner without the guarantees its sync needs is updated for it, or refused, not used (RUNNER_CAPABILITIES).
    const outdated =
        outdatedRunner(services, runnerId) ??
        unpolicyRunner(services, runnerId, at.turn) ??
        unmemberLimitedRunner(services, runnerId, at.principalChain) ??
        unlentRunner(services, runnerId, at.turn) ??
        (line === undefined ? undefined : unpinningRunner(services, runnerId));
    if (outdated !== undefined) {
        const brought = at.updated === true ? undefined : yield* broughtUp(services, runnerId, at.turn.conversationId, context.signal);
        if (context.signal?.aborted === true) {
            return undefined;
        }
        const back = services.runnerHub.client(runnerId);
        if (brought?.updated === true && back !== undefined) {
            return yield* prepareRunner({ ...at, client: back, updated: true });
        }
        yield { kind: "error", code: "runner-unfit", message: [outdated, ...(brought?.updated === false ? [brought.why] : []), WAYS_ON].join(" ") };
        return undefined;
    }
    if (line !== undefined) {
        yield* await line.follow();
    }
    const live = services.runnerHub.client(runnerId) ?? client;
    // Before every turn, though they were sent as it connected: one that missed a change would run this turn by the old.
    const unruled = await sendRunnerRules(services, runnerId);
    if (unruled !== undefined) {
        yield {
            kind: "error",
            message:
                `${RUNNER_PREP_FAILED}: the runner "${runnerId}" did not take this sandbox's settings, privacy shield and guardrails (${unruled}), so nothing was sent there. ` +
                "Send again, or move this conversation here to go on in this sandbox.",
        };
        return undefined;
    }
    yield { kind: "agent_status", key: PULL_STATUS, text: `Bringing the workspace on the runner "${runnerId}" up to date` };
    let pulled: SyncOutcome;
    try {
        pulled = await drainSync(services, await live.syncWorkspace(await pullOf(services, sync("pull"))));
    } finally {
        yield { kind: "agent_status", key: PULL_STATUS, text: null };
    }
    yield* workFrames(pulled.works, runnerId);
    if (pulled.failure !== undefined) {
        // Said so whoever placed it can act: the runner's copy is the runner's to repair, and the same task runs here
        // meanwhile (the shinobi-society audit, 2026-11-17: four children failed on a runner with no way on). A spawned
        // child goes on here by itself (children.ts).
        yield {
            kind: "error",
            message: `${RUNNER_PREP_FAILED}: ${pulled.failure}. Nothing ran there. To run this task anyway, run it here, in this sandbox.`,
        };
        return undefined;
    }
    await supersedeOwedStop(context);
    return live;
}

// The turn as it goes on after the runner let go of it: never reached, the same turn again; cut by a restart, the
// restart's note and the request again in the session it ran in, without the brief or the files the session already
// read (a fresh one gets both again). Only a session this dispatch heard the turn open (`reached`) has read them: a
// conversation's earlier session the runner was cut before reaching never saw this turn's files, so they go again.
// Built anew either way, since a followed child's base may have moved since.
const carriedTurn = async (
    services: DispatchServices,
    at: {
        readonly input: RoutedTurn;
        readonly branch: string;
        readonly child: (() => Promise<DispatchedChild>) | undefined;
        readonly letGo: RunnerLetGo;
        readonly sessionId: string | undefined;
        readonly reached: boolean;
        readonly principalChain: PrincipalChain;
    },
): Promise<RunnerTurn> => {
    const { input, branch, child, letGo, sessionId, reached, principalChain } = at;
    if (letGo.kind === "unsent") {
        return runnerTurnOf(services, input, branch, child, principalChain);
    }
    const turn = await runnerTurnOf(services, { ...input, prompt: carriedPrompt(input.prompt), ...opt("sessionId", sessionId) }, branch, child, principalChain);
    if (sessionId === undefined || !reached) {
        return turn;
    }
    // Nor the cut a flagged answer's re-run named: the session has worked on past it since, and cut there again it would
    // lose that work (as turn-resume.ts drops it).
    const { childNote: _read, attachments: _seen, resumeAt: _cut, ...rest } = turn;
    return rest;
};

/**
 * The live turn on the runner, carried on there by itself when the runner comes back without it (RESTART_CARRIES): what
 * it committed brought home, the runner's copy brought level as for any turn, and the turn sent again. Says `done`
 * itself for any turn that ends without it.
 */
async function* runCarryingOn(
    at: Parameters<typeof prepareRunner>[0],
    turnOf: {
        readonly input: RoutedTurn;
        readonly child: (() => Promise<DispatchedChild>) | undefined;
        readonly live: RelayFrame;
        readonly signal: AbortSignal | undefined;
    },
): AsyncGenerator<AgentEvent> {
    const { services, runnerId, context, worktree, applied, sync } = at;
    const { input, child, signal } = turnOf;
    // The session the turn last said it runs in, which a turn the runner's restart cut goes on in, and whether it said so
    // in this dispatch (the session then read this turn's brief and files).
    let sessionId = input.sessionId;
    let reached = false;
    const followed: RelayFrame = (event) => {
        if (event.kind === "session") {
            sessionId = event.sessionId;
            reached = true;
        }
        return turnOf.live(event);
    };
    let client: RunnerClient | undefined = at.client;
    let turn: RunnerTurn | undefined = await runnerTurnOf(services, input, worktree.branch, child, at.principalChain);
    for (let carried = 0; client !== undefined && turn !== undefined; carried += 1) {
        const sent = turn;
        const end: RelayEnd = yield* relayTurn(context, { client, open: (current) => current.runTurn(sent, signal === undefined ? {} : { signal }) }, followed);
        if (end.outcome === "done") {
            return;
        }
        const { letGo } = end;
        if (letGo === undefined || !(await carriesOn(services, letGo, carried, signal))) {
            // The relay said why it stopped following, or the runner's letting go is said here; the turn still closes.
            if (letGo !== undefined) {
                yield { kind: "error", message: letGo.why };
            }
            break;
        }
        services.logger.info({ id: input.conversationId, runner: runnerId, letGo: letGo.kind, carry: carried + 1 }, "runner dispatch: the runner let go of the turn, so it goes on there");
        // What the cut turn committed comes home before anything moves the runner's copy, as a turn sent by hand finds it.
        yield* workFrames((await deliverBranch(services, runnerId, sync("push"), worktree, applied)).works, runnerId);
        yield carriedNotice(runnerId, letGo, carried + 1);
        client = yield* prepareRunner({ ...at, client: end.client ?? client });
        turn = client === undefined ? undefined : await carriedTurn(services, { input, branch: worktree.branch, child, letGo, sessionId, reached, principalChain: at.principalChain });
    }
    yield { kind: "done" };
}

export async function* dispatchRemoteTurn(
    services: DispatchServices,
    input: RoutedTurn,
    runnerId: string,
    worktree: ConversationWorktree,
    signal: AbortSignal | undefined,
    // What a spawned child's turn is sent with, written here where its record is (placement/runner-child-note.ts).
    child?: () => Promise<DispatchedChild>,
    // The parent's checkout such a child follows, where it was cut from one (FollowedLine).
    line?: FollowedLine,
): AsyncGenerator<AgentEvent> {
    // A runner whose update is under way restarts in a moment: the turn waits for it to come back rather than start into
    // the restart (fleet/runner-drain.ts), then reads the socket it came back on.
    if (runnerDraining(runnerId)) {
        yield { kind: "agent_status", key: UPDATE_STATUS, text: `Waiting for the runner "${runnerId}" to come back from its update` };
        await drainEnded(runnerId, signal);
        yield { kind: "agent_status", key: UPDATE_STATUS, text: null };
        if (signal?.aborted === true) {
            yield { kind: "done" };
            return;
        }
    }
    const client = services.runnerHub.client(runnerId);
    if (client === undefined) {
        yield {
            kind: "error",
            message: `The runner "${runnerId}" is offline — its machine is asleep, or the runner container is down. This conversation runs there; wake it, or start a new conversation to work here.`,
        };
        yield { kind: "done" };
        return;
    }
    const { conversationId } = input;
    const repos = await syncRepos(services, worktree);
    const sync = (op: "pull" | "push"): RunnerSync => ({ op, conversationId, branch: worktree.branch, repos });
    const context = relayContextOf(services, runnerId, conversationId, signal);
    const home = { hub: services.runnerHub, logger: services.logger, runnerId, workspaceRoot: services.workspace.root, historyRoot: services.config.historyRoot, conversationId };
    const openedAt = Date.now();
    // The tips this dispatch moved the mirror onto, per repo, and the delivery `done` started, which the backstop waits for.
    const applied = new Map<string, string>();
    let atDone: Promise<void> | undefined;
    const cards = noteCards(runnerId, conversationId);
    // The runner's word that the live turn ended clean with work on its branch and nothing of its own left to wake it: it
    // measures and never lands (runner-service.ts), and says nothing of a turn a job there goes on from. Never relayed as
    // it comes, since where the work goes is this sandbox's to decide and say: passed on last, once the work is here.
    let finished: AgentEvent | undefined;
    const relayed: RelayFrame = async (frame) => {
        if (frame.kind === "landed") {
            return [];
        }
        // A terminal or a browser the turn used is the runner's: the editor opens it through `runners.openView`.
        const event = frame.kind === "terminal" || frame.kind === "browser" ? { ...frame, runner: runnerId } : frame;
        await bringPageHome(home, event);
        return cards(await bringPicturesHome(home, event));
    };
    // The live turn's `done` waits for its branch and for what it left in the runner's artifacts folder: the editor reads
    // Changes, diffs and the checkout's pictures off the mirror the moment the turn ends, and caches what it could not
    // find for the session. The `finally` push stays as the backstop for a turn that never said `done` here.
    const relayedLive: RelayFrame = async (sent) => {
        const event = ownShieldRefusal(services, runnerId, input, sent) ?? sent;
        if (event.kind === "landed") {
            finished = event;
        }
        if (event.kind !== "done") {
            return relayed(event);
        }
        let delivered: readonly RunnerSyncWork[] = [];
        atDone = deliverBranch(services, runnerId, sync("push"), worktree, applied).then(({ works }) => {
            delivered = works;
        });
        await within(atDone, services.doneDeliveryMs ?? DONE_DELIVERY_MS, undefined);
        const placed = new Map<string, string>();
        const notices = await sweepArtifactsHome(home, Date.now() - openedAt + SWEEP_SLACK_MS, undefined, placed);
        const outputNotices = await sweepOutputsHome(
            home,
            Date.now() - openedAt + SWEEP_SLACK_MS,
            worktree.repos.map(({ repo }) => ({ repo, checkout: services.agentWorktrees.worktreeDir(conversationId, repo) })),
        );
        return [...workFrames(delivered, runnerId), ...notices, ...renamedNotices(placed), ...outputNotices, ...(await relayed(event))];
    };

    // Stop must reach the runner explicitly: closing the stream alone races the provider, still spending unseen. A
    // Stop during the sync round trip lands on an already-aborted signal a bare listener misses.
    const unwatchAbort = whenAborted(signal, () => stopRemoteTurn(context));
    // The last push, once the turn has unwound on the runner. Its reported work goes to the log only: the turn already said
    // `done`, and a push reports nothing a pull before this turn had not already sent home and said.
    let last: Promise<Delivery> | undefined;
    const deliverLast = (): Promise<Delivery> => {
        last ??= (async () => {
            await atDone;
            return deliverBranch(services, runnerId, sync("push"), worktree, applied);
        })();
        return last;
    };
    try {
        const principalChain = await services.principalChain(input.conversationId, {
            people: input.owner === undefined ? [] : [input.owner.email],
            services: input.runAs === undefined ? [] : [input.runAs],
            role: { id: input.actsAs },
        });
        const at = { services, runnerId, turn: input, client, context, relayed, applied, worktree, home, sync, line, principalChain };
        const prepared = yield* prepareRunner(at);
        if (prepared === undefined) {
            yield { kind: "done" };
            return;
        }
        yield* runCarryingOn({ ...at, client: prepared }, { input, child, live: relayedLive, signal });
        if ((await deliverLast()).home && finished !== undefined) {
            yield finished;
        }
    } finally {
        unwatchAbort();
        // The turn is over: nothing it raised can still be answered, so a stale id must not outlive it.
        forgetRemoteRequestsOf(conversationId);
        await deliverLast();
    }
}
