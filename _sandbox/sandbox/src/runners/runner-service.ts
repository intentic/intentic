import { errorMessage } from "@intentic/base/errors";
import { narrate } from "@intentic/base/async";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { AgentHarnessSchema, AgentProviderSchema } from "@intentic/sandbox-contract/schemas/agent";
import {
    type RunnerAttach,
    type RunnerCommandAttach,
    type RunnerCommandFrame,
    type RunnerNixOutcome,
    type RunnerSync,
    type RunnerSyncLine,
    type RunnerTurn,
    runnerGitUrl,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { runnerContract } from "@intentic/sandbox-contract/contracts/runner.contract";
import type { InferContractRouterInputs } from "@orpc/contract";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import { adoptDefinitionSettings } from "../definition/apply-definition.js";
import { parseDefinitionToml } from "../definition/definition.js";
import { createMainLineFollower, type MainLineFollower } from "./mirror/main-line-follower.js";
import type { SyncNow } from "./mirror/sync-progress.js";
import { gitEnv, pushToParent, type RunnerSyncDeps, type SyncSay, syncFromParent } from "./runner-sync.js";
import { createRunnerCommands, type RunningCommands } from "./runner-command.js";
import { materializeFiles } from "./files/runner-files.js";
import { opt, present } from "../opt.js";
import type { ConversationTurn } from "../seams/turn-starter.js";
import { machineFacts } from "./machine-facts.js";
import { createNixCatchUp } from "../environment/nix/nix-catch-up.js";
import { nixDeclarationRefusal } from "../environment/nix/nix-declaration.js";
import { holdTurnGrowth, type TurnGrowthDeps } from "./held-turns/turn-growth.js";
import { forParent } from "./held-turns/parent-frames.js";
import { growthBookAt } from "../system/resources/storage/disk-room/job-growth.js";
import type { RemoteTurns } from "./held-turns/remote-turns.js";
import type { RunnerIdentity } from "./runner-identity.js";
import { keepRunnerPresentation } from "./naming/runner-presentation.js";
import { fileDispatchedChild } from "./held-turns/dispatched-child-notes.js";
import { filePresentationStore } from "../system/presentation/presentation-store.js";
import { runnerFeed } from "./live/runner-live-doors.js";
import { type RunnerCardStops, runnerLiveDeps } from "./live/runner-live-wiring.js";
import { type FileDoorDeps, listArtifactsDoor, listOutputsDoor, readArtifactDoor, readPageDoor, readPageMediaDoor } from "./files/runner-file-doors.js";
import { createReferenceShelfDoor } from "./refs/reference-shelf.js";
import { callerFromRunner } from "./runner-reply-callers.js";
import { adoptRules } from "./runner-rules.js";

type ContractInput<K extends keyof typeof runnerContract> = InferContractRouterInputs<typeof runnerContract>[K];

// The oRPC server on the socket this runner dialled out (the host router's inversion). Everything here is a thin
// adapter onto machinery this daemon already has: a turn, its answers and its steers go through the TurnStarter port,
// the same doors a local turn takes; a sync is stock git against the parent's door. A remote turn behaves like a local
// one because it is the same code.

// Turns a sync's callback lines into a stream via the shared `narrate` pump, each with the work it reports
// (RunnerSyncWork) in its frame, and what the sync is doing right now beside them, marked as passing (RunnerSyncLineSchema).
const narrated = (run: (say: SyncSay, now: SyncNow) => Promise<void>): AsyncGenerator<RunnerSyncLine> =>
    narrate(
        (onLine) =>
            run(
                (line, work) => onLine(line, opt("work", work)),
                (doing) => onLine(doing, { progress: true }),
            ),
        (outcome): RunnerSyncLine => (outcome.ok ? { kind: "done", ok: true } : { kind: "done", ok: false, detail: outcome.error }),
    );

// Translates a dispatched turn into this daemon's own; an unknown provider/harness or an escaping attachment path
// is refused, not thrown.
export const turnOf = (input: RunnerTurn): { turn?: ConversationTurn; refusal?: string } => {
    const provider = AgentProviderSchema.safeParse(input.provider);
    const harness = AgentHarnessSchema.safeParse(input.harness);
    if (!provider.success || !harness.success) {
        return {
            refusal: `this runner's build does not know the ${provider.success ? "harness" : "provider"} "${provider.success ? input.harness : input.provider}" — update the runner.`,
        };
    }
    const {
        provider: _provider,
        branch: _branch,
        principalChain: _principalChain,
        attachments: _inline,
        childNote: _childNote,
        resultSchema: _resultSchema,
        spawnDepth: _spawnDepth,
        relaySpend: _relaySpend,
        postures: _postures,
        ...behavior
    } = input;
    return {
        turn: {
            ...present(behavior),
            ...opt(
                "postures",
                input.postures === undefined
                    ? undefined
                    : present({ ...input.postures, avoidAccounts: input.postures.avoidAccounts === undefined ? undefined : [...input.postures.avoidAccounts] }),
            ),
            conversationId: input.conversationId,
            prompt: input.prompt,
            isolated: true,
            agent: provider.data,
            harness: harness.data,
            // The parent lands, never this mirror; work stays on the branch regardless of the runner's own settings, and of
            // whose child it is here (land-target.ts recordedTargetOf).
            autoLand: false,
            dispatched: true,
            ...opt("attachments", input.attachments?.length ? input.attachments.map((file) => file.path) : undefined),
            // A spawned child's branch, kept by the parent on its own parent's newest work: opened as it came and pinned
            // there (worktree-placement.ts), never rebased onto this runner's main line, which that work may not stand on
            // yet (`pinned-turns`).
            ...opt("worktreeBase", input.worktreeBase?.length === 0 ? undefined : input.worktreeBase),
        },
    };
};

// What a dispatch for a conversation that still has a turn running here answers, without touching that turn.
async function* stillRunning(): AsyncGenerator<AgentEvent> {
    yield {
        kind: "error",
        code: "agent-busy",
        message: "This conversation's previous turn is still running on the runner. Wait for it to finish, or stop it.",
        own: true,
    };
    yield { kind: "done" };
}

async function* refusedPull(): AsyncGenerator<RunnerSyncLine> {
    yield { kind: "done", ok: false, code: "busy", detail: "this conversation's previous turn is still running on the runner, so its checkout was left alone" };
}

// What a turn here measures its checkouts with as it ends (turn-growth.ts).
const turnGrowthDeps = (services: Services): TurnGrowthDeps => ({
    growth: growthBookAt(services.config.historyRoot),
    repos: (conversationId) => {
        const placement = services.agents.entry(conversationId)?.placement;
        return placement?.kind === "worktree" ? placement.repos.map((entry) => entry.repo) : [];
    },
    worktreeDir: (conversationId, repo) => services.agentWorktrees.worktreeDir(conversationId, repo),
    logger: services.logger,
});

// The turn runs held (remote-turns.ts), not pulled through this socket: it carries on to its end if the parent goes,
// and the parent reads on with `attachTurn` once it is back. This stream is only its first follower.
export async function* runHeldTurn(services: Services, input: RunnerTurn): AsyncGenerator<AgentEvent> {
    const { turn, refusal } = turnOf(input);
    if (turn === undefined) {
        yield { kind: "error", message: refusal ?? "the dispatched turn could not be translated" };
        yield { kind: "done" };
        return;
    }
    if (services.remoteTurns.held(input.conversationId).state === "live") {
        yield* stillRunning();
        return;
    }
    // Only an accepted turn may replace the conversation's limits: a busy or invalid dispatch must not re-scope the
    // turn that is already running and spending credentials here.
    services.runnerParent.current?.principalChains?.set(input.conversationId, input.principalChain);
    // Read as the turn is planned (child-preamble.ts, harness-servers.ts): this runner has no record of the child.
    fileDispatchedChild(services.conversations, input);
    // Held before anything is awaited: a parent whose stream died here asks `heldTurn` next, and a turn not held yet reads
    // as one that never arrived, which it sends again (runner-relay.ts `unsent`) while this one runs too.
    const followed = services.remoteTurns.start(input.conversationId, async function* (signal) {
        // A path resolving outside the workspace is an attempt, not an attachment: the whole turn is refused, said in the
        // turn as its failure (remote-turns.ts pump), so the parent ends it on the runner's reason.
        await materializeFiles(services.workspace.root, input.attachments);
        // What its checkout is promised stands until the turn's builds are measured in it (turn-growth.ts).
        const grown = holdTurnGrowth(turnGrowthDeps(services), input.conversationId);
        try {
            // The reclaim of this runner's quiet checkouts may be putting this one away (runners/reclaim/runner-reclaim.ts).
            await services.conversations.untilLetGo(input.conversationId);
            // The parent's own `begin` already judged who sent it; this mirror reopens for whatever the parent dispatched.
            await services.agents.clearArchived([input.conversationId]);
            yield* forParent(input, services.turns.stream(turn, signal));
        } finally {
            // Measured after the turn, never holding up its end: a big checkout takes du a while.
            void grown();
        }
    });
    if (followed === undefined) {
        yield* stillRunning();
        return;
    }
    yield* followed;
}

// A pull resets the conversation's checkout, so it waits for the turn still working in it; the parent collects that turn
// first (runner-dispatch.ts), and anything else it never received is kept before the reset (runner-sync.ts). A push
// waits for a turn that said `done` to finish unwinding, and once delivered the turn is let go.
export const syncHeld = (
    remoteTurns: Pick<RemoteTurns, "held" | "settle" | "delivered">,
    deps: RunnerSyncDeps,
    identity: RunnerIdentity,
    input: RunnerSync,
    // What this runner fetches of its own accord, which waits while a turn's pull is on the link.
    follower?: Pick<MainLineFollower, "besides">,
): AsyncGenerator<RunnerSyncLine> => {
    if (input.op === "pull") {
        return remoteTurns.held(input.conversationId).state === "live"
            ? refusedPull()
            : narrated((say, now) => {
                  const pull = (): Promise<void> => syncFromParent(deps, identity, input, say, now);
                  return follower === undefined ? pull() : follower.besides(pull);
              });
    }
    return narrated(async (onLine) => {
        await remoteTurns.settle(input.conversationId);
        // A turn still running here (the parent stopped following it, or its link dropped) is mid-write: its leftovers
        // wait for a push after it ends, which the parent's next dispatch makes as it collects the turn.
        const leftovers = remoteTurns.held(input.conversationId).state !== "live";
        await pushToParent(deps, identity, input, onLine, { leftovers });
        remoteTurns.delivered(input.conversationId);
    });
};

const followHeld = (remoteTurns: RemoteTurns, input: RunnerAttach): AsyncGenerator<AgentEvent> => {
    const followed = remoteTurns.follow(input.conversationId, input.after);
    if (followed === undefined) {
        throw new ORPCError("NOT_FOUND", { message: `this runner holds no turn for ${input.conversationId}: it restarted since, or never ran one` });
    }
    return followed;
};

// A held offloaded run's frames from where the parent was (runner-command.ts).
const followCommand = (commands: RunningCommands, input: RunnerCommandAttach, signal: AbortSignal | undefined): AsyncGenerator<RunnerCommandFrame> => {
    const followed = commands.attach(input, signal);
    if (followed === undefined) {
        throw new ORPCError("NOT_FOUND", { message: `this runner holds no run ${input.runId}: it restarted since, or let the run go once nobody followed it` });
    }
    return followed;
};

const ackCommand = (commands: RunningCommands, runId: string) => {
    commands.ack(runId);
    return { ok: true } as const;
};

// Applied by the same function a local answer takes, so a question closes identically wherever it runs. `caller` was
// verified by the parent, and reaches identity-restricted cards unchanged, a gate's ask among them. The files an answer
// attaches are written first, at the paths it names (runner-files.ts).
export const replyHere = async (services: Services, input: ContractInput<"reply">): Promise<{ applied: boolean; standingConversationId?: string; refused?: string }> => {
    const { files, caller, ...reply } = input;
    await materializeFiles(services.workspace.root, files);
    // Read before resolving removes the card. This is the registry's exact eligibility check, not a guess from the reply:
    // hard rules and cards addressed to a named person cannot accidentally create a parent-wide conversation grant.
    const standingConversationId = reply.kind === "permission" && reply.decision === "everything" ? services.cards.standingFor(reply.requestId) : undefined;
    const outcome = await services.turns.reply(reply, callerFromRunner(caller));
    if (typeof outcome === "object") {
        return { applied: false, refused: outcome.refused };
    }
    const applied = outcome === "settled";
    return { applied, ...opt("standingConversationId", applied ? standingConversationId : undefined) };
};

// Composed here deliberately: the attachment note names absolute paths meaningful only in this workspace. The files it
// names are written first; whose words they are is the parent's to say, the person's unless it says.
export const steerHere = async (services: Services, input: ContractInput<"steer">): Promise<{ applied: boolean; invalid?: string }> => {
    try {
        await materializeFiles(services.workspace.root, input.files);
    } catch (error) {
        return { applied: false, invalid: errorMessage(error) };
    }
    const steered = await services.turns.steer(input.conversationId, {
        text: input.text,
        voice: input.voice ?? "person",
        ...opt("outside", input.outside),
        ...opt("errand", input.errand),
        ...opt("attachments", input.attachments),
        ...opt("mentions", input.mentions),
        ...opt("editorContext", input.editorContext),
    });
    return typeof steered === "object" ? { applied: false, invalid: steered.invalid } : { applied: steered };
};

// Refused whole when a path leaves the folder or no packages.nix is among them, before a file is touched.
export const declareNixHere = async (
    workspaceRoot: string,
    catchUp: ReturnType<typeof createNixCatchUp>,
    input: ContractInput<"declareNix">,
): Promise<RunnerNixOutcome> => {
    const refusal = nixDeclarationRefusal(workspaceRoot, input.files);
    if (refusal !== undefined) {
        throw new ORPCError("BAD_REQUEST", { message: refusal });
    }
    return await catchUp(input);
};

export const createRunnerService = (services: Services, identity: RunnerIdentity, stops?: RunnerCardStops) => {
    const { remoteTurns } = services;
    const deps: RunnerSyncDeps = {
        workspaceRoot: services.workspace.root,
        historyRoot: services.config.historyRoot,
        worktrees: services.agentWorktrees,
        titleOf: (id) => {
            // The card's own title, which a sealed conversation does not show (conversations/seal/seal-family.ts sharedTitleOf).
            const entry = services.agents.entry(id);
            return entry === undefined || entry.seal !== undefined ? undefined : entry.social.title?.text;
        },
        perf: services.perf,
    };
    const follower = createMainLineFollower(deps, identity, services.logger);
    const files: FileDoorDeps = {
        workspaceRoot: services.workspace.root,
        historyRoot: services.config.historyRoot,
        checkoutOf: (id) => services.agentWorktrees.conversationDir(id),
        reposOf: (id) => {
            const placement = services.agents.entry(id)?.placement;
            return placement?.kind === "worktree"
                ? placement.repos.map(({ repo }) => ({ repo, checkout: services.agentWorktrees.worktreeDir(id, repo), main: services.agentWorktrees.mainDir(repo) }))
                : [];
        },
    };
    // Lines the parent offloaded here (settings `offload` on the parent), each in the offload tree of its repo.
    const commands = createRunnerCommands({
        trees: services.offloadTrees,
        gitUrl: (repo) => runnerGitUrl(identity.parentUrl, repo),
        gitEnv: gitEnv(identity),
        queue: services.queueHeavy,
    });

    // The file this machine's `ic sandbox list` reads the runner's name and its parent from (runner-presentation.ts).
    const presentation = filePresentationStore(services.config.historyRoot);

    const live = runnerLiveDeps(services, stops);
    const nixCatchUp = createNixCatchUp({ workspaceRoot: services.workspace.root });
    const referenceShelf = createReferenceShelfDoor(services.workspace.root);

    const os = implement(runnerContract);
    return os.router({
        // Measured on every ask, by the same ruler the parent measures itself with, so its fleet advice compares like with like.
        describe: os.describe.handler(async () => await machineFacts(services.workspace.root, { budget: services.resources, gpuPause: services.gpuPause })),
        ping: os.ping.handler(() => ({ ok: true })),
        syncWorkspace: os.syncWorkspace.handler(({ input }) => syncHeld(remoteTurns, deps, identity, input as RunnerSync, follower)),
        // Where the parent's main lines are now: fetched in the background, before a turn waits for them.
        followMainLines: os.followMainLines.handler(({ input }) => {
            follower.follow(input);
            return { ok: true };
        }),
        runTurn: os.runTurn.handler(({ input }) => runHeldTurn(services, input)),
        attachTurn: os.attachTurn.handler(({ input }) => followHeld(remoteTurns, input)),
        heldTurn: os.heldTurn.handler(({ input }) => remoteTurns.held(input.conversationId)),
        listReferenceShelf: os.listReferenceShelf.handler(async ({ input }) => await referenceShelf.listReferenceShelf(input)),
        readReferenceShelfFile: os.readReferenceShelfFile.handler(({ input }) => referenceShelf.readReferenceShelfFile(input)),
        writeReferenceShelfFile: os.writeReferenceShelfFile.handler(async ({ input }) => await referenceShelf.writeReferenceShelfFile(input)),
        writeReferenceShelfLink: os.writeReferenceShelfLink.handler(async ({ input }) => await referenceShelf.writeReferenceShelfLink(input)),
        removeReferenceShelfEntries: os.removeReferenceShelfEntries.handler(async ({ input }) => await referenceShelf.removeReferenceShelfEntries(input)),
        readPage: os.readPage.handler(({ input }) => readPageDoor(files, input)),
        readArtifact: os.readArtifact.handler(({ input }) => readArtifactDoor(files, input)),
        listArtifacts: os.listArtifacts.handler(({ input }) => listArtifactsDoor(files, input)),
        listOutputs: os.listOutputs.handler(({ input }) => listOutputsDoor(files, input)),
        readPageMedia: os.readPageMedia.handler(({ input }) => readPageMediaDoor(files, input)),
        ackTurn: os.ackTurn.handler(({ input }) => {
            remoteTurns.ack(input.conversationId, input.after);
            return { ok: true };
        }),
        reply: os.reply.handler(({ input }) => replyHere(services, input)),
        editorPresence: os.editorPresence.handler(({ input }) => {
            services.parentPresence.update(input);
            return { ok: true };
        }),
        steer: os.steer.handler(({ input }) => steerHere(services, input)),
        // The parent's settings push (a REPLACE); parsed by the same strict reader as any definition, so a bad field
        // fails named, not half-applied.
        applyDefinition: os.applyDefinition.handler(async ({ input }) => ({
            settings: await adoptDefinitionSettings(services, parseDefinitionToml(input.toml)),
        })),
        followRules: os.followRules.handler(async ({ input }) => {
            await adoptRules(services, input);
            return { ok: true };
        }),
        // What the parent calls this runner and itself, kept where its machine reads a sandbox's name.
        present: os.present.handler(async ({ input }) => {
            await keepRunnerPresentation(presentation, identity, input);
            return { ok: true };
        }),
        // The parent's Nix declaration, which no pull carries: kept, and the profile built from it (runner-nix.ts sends it).
        declareNix: os.declareNix.handler(({ input }) => declareNixHere(services.workspace.root, nixCatchUp, input)),
        estimateTrim: os.estimateTrim.handler(async ({ input }) => ({
            estimate: await services.turns.estimateTrim({ turn: { conversationId: input.conversationId }, sessionId: input.sessionId, ...opt("contextTokens", input.contextTokens) }),
        })),
        nextMessage: os.nextMessage.handler(async ({ input }) => opt("offer", await services.turns.nextMessage(input))),
        checkpoint: os.checkpoint.handler(async ({ input }) => {
            const placement = services.agents.entry(input.conversationId)?.placement;
            const repos = placement?.kind === "worktree" ? placement.repos : [];
            const anchored = repos.length === 0 ? [] : await services.turns.checkpoint(input.conversationId, repos, "Agent: before this steered message");
            return { checkpoint: anchored.length === 0 ? undefined : { kind: "worktree" as const, repos: anchored } };
        }),
        interrupt: os.interrupt.handler(({ input }) => {
            remoteTurns.interrupt(input.conversationId);
            return { ok: true };
        }),
        // Held here past the stream that asks (offload/held-commands.ts): a dropped link leaves the line running.
        runCommand: os.runCommand.handler(({ input, signal }) => commands.run(input, signal)),
        attachCommand: os.attachCommand.handler(({ input, signal }) => followCommand(commands, input, signal)),
        ackCommand: os.ackCommand.handler(({ input }) => ackCommand(commands, input.runId)),
        cancelCommand: os.cancelCommand.handler(({ input }) => {
            commands.cancel(input.runId);
            return { ok: true };
        }),
        // A conversation's live views, for the parent's editor (live/runner-live-doors.ts).
        feed: os.feed.handler(({ signal }) => runnerFeed(live, signal)),
        browsers: os.browsers.handler(() => ({ sessions: live.browsers() })),
        openBrowser: os.openBrowser.handler(({ input }) => live.openBrowser(input.url)),
        closeBrowser: os.closeBrowser.handler(async ({ input }) => {
            await live.closeBrowser(input.name);
            return { ok: true };
        }),
        closeBrowserPage: os.closeBrowserPage.handler(async ({ input }) => {
            await live.closeBrowserPage(input.name, input.pageId);
            return { ok: true };
        }),
        desktop: os.desktop.handler(() => live.desktop()),
        browserTab: os.browserTab.handler(({ input }) => live.browserTab(input)),
        stopJob: os.stopJob.handler(async ({ input }) => ({ stopped: await live.stopJob(input.conversationId, input.jobId) })),
        stopWatching: os.stopWatching.handler(async ({ input }) => ({ stopped: await live.stopWatches(input.conversationId, input.watchId) })),
        vetPort: os.vetPort.handler(async ({ input }) => await live.vetPort(input.port)),
        revoke: os.revoke.handler(async ({ input }) => {
            await live.revoke(input.member);
            return { ok: true };
        }),
    });
};
