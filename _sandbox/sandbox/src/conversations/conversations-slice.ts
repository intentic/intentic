import { join } from "node:path";
import { politeGit } from "@intentic/base/git";
import { IN_MEMORY } from "@intentic/base/sqlite";
import type { Logger } from "pino";
import { sqliteTurnCheckpoints, type TurnCheckpoints } from "../store/journals/turn-checkpoints.js";
import { filePromptRecord, type PromptRecord } from "../store/journals/prompt-record.js";
import { sqliteTurnJournal, type TurnJournal, turnJournalRows } from "../store/journals/turn-journal.js";
import { sqliteWatchJournal, type WatchJournal } from "../store/journals/watch-journal.js";
import type { Services } from "../composition.js";
import type { TurnEngine } from "../seams/turn-engine.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { conversationUnits, type ConversationUnits } from "../store/conversation-units.js";
import { type ConversationsDb, conversationsInMemory, openConversationsDb } from "../store/conversations-db.js";
import { type OpenedConversationsDb, openConversationsDbAtBoot, reportRemade } from "../store/conversations-db-recovery.js";
import { listLostConversations } from "../store/conversations-listed-again.js";
import { rebuilt } from "../seams/rebuilt-parts.js";
import type { DatabasesIn } from "../store/evolution/sqlite-migrations.js";
import type { PerfTracker } from "../system/resources/perf.js";
import type { WorkspaceScopeDeps } from "../workspace/layout/workspace-scope.js";
import type { WorkspacePaths } from "../workspace/workspace.js";
import type { ConversationActors } from "./actor/conversation-actors.js";
import { type AwayAnswers, type ParkedCards, parkedCards } from "./actor/parked-cards.js";
import { grantsStanding, supervisorIn } from "../roles/standing-answer.js";
import type { WallAnswersSource } from "./actor/wall-answers.js";
import type { AutoApproveSource } from "./registry/auto-approve-marks.js";
import { createLandedPresences } from "./land/landed-presence.js";
import { type AgentOrigins, createAgentOrigins } from "./land/origins.js";
import { createLandStandings } from "./land/standing.js";
import { createFilesInFlight, type FilesInFlight, parentOpening, parentTouching } from "./files-in-flight.js";
import { unlandedPaths } from "./land/branch/unlanded-paths.js";
import { type AgentsRegistry, createFleet } from "./registry/agents-registry.js";
import { type ComposerDrafts, registryDrafts } from "./drafts/composer-drafts.js";
import { nothingPending, sqliteAgentsStore } from "./registry/agents-store.js";
import { createExpiryTracker } from "./registry/expiry.js";
import { createTurnIsolation, type TurnIsolation } from "./worktrees/isolation.js";
import { type AgentWorktrees, createAgentWorktrees } from "./worktrees/worktrees.js";
import { profileTraits } from "../system/boot/profile.js";
import { type BranchCheckouts, createBranchCheckouts } from "./worktrees/branches/branch-checkouts.js";

// The conversations: their registry and actors, turns, parked cards, worktrees, journals and checkpoints.
export interface ConversationsSlice {
    // Fleet registry, one entry per isolated conversation; streamAgent runs turns, /agents lists/lands/discards.
    readonly agents: AgentsRegistry;
    // Every conversation's directory on the history volume; the boot sweep takes the ones no registry row owns.
    readonly conversationUnits: ConversationUnits;
    // The conversations an earlier version had lost from its list and this boot found again (store/conversations-listed-again.ts).
    readonly listedAgain: readonly string[];
    // The database the registry and every row keyed by a conversation live in: as a bundle packs and lands it, and as
    // a person diagnosing one conversation reads it.
    readonly conversationsDb: Pick<ConversationsDb, "snapshot" | "empty" | "adopt" | "rowsOf" | "flushed" | "flushedAfter">;
    // Every door a subsystem starts or drives a turn through: the turn engine's own (agent/run/turn/turn-doors.ts),
    // handed over here so no subsystem imports it.
    readonly turns: TurnStarter;
    // The rest of what the fleet asks of the engine (seams/turn-engine.ts), handed over the same way.
    readonly turnEngine: TurnEngine;
    // One actor per conversation: its turn lifecycle, leases and in-memory records, and the one way it is disposed.
    readonly conversations: ConversationActors;
    // Every card a turn is parked on, held by those actors' conversations; what /agent/reply resolves.
    readonly cards: ParkedCards;
    // Per-conversation worktree compositions on /history/worktrees: create/repair/remove/prune.
    readonly agentWorktrees: AgentWorktrees;
    // The checkouts kept of branches the shared tree is not on, on /history/branches: a branch view's and a branch land's.
    readonly branchCheckouts: BranchCheckouts;
    // What is in flight right now; cleared on settle, so what remains at boot is what the daemon died under.
    readonly turnJournal: TurnJournal;
    // Armed condition watches; a watch's life is between turns, so only a boot-time read survives a recreate.
    readonly watchJournal: WatchJournal;
    // What each message can be restored to: a workspace checkpoint, or an isolated turn's own per-repo commits.
    readonly turnCheckpoints: TurnCheckpoints;
    // The system prompt each conversation's newest turn ran on, which the transcript never shows.
    readonly promptRecord: PromptRecord;
    // Which agent an uncommitted main-tree file came from, derived from the landed shas.
    readonly agentOrigins: AgentOrigins;
    // Builds an isolated turn's mount namespace; probes capability once, then reports unavailable forever.
    readonly turnIsolation: TurnIsolation;
    // Which copy of the workspace a file read means: the shared tree or one conversation's checkout.
    readonly workspaceScope: WorkspaceScopeDeps;
    // Every member's unsent composer words, per conversation; a card's `unsentAt` follows from them.
    readonly drafts: ComposerDrafts;
    // Which files each live conversation changed and has not landed (files-in-flight.ts): what a turn opening or an
    // edit is told about the others changing them, and what `agents ls --touching` answers.
    readonly inFlight: FilesInFlight;
}

export interface ConversationsDeps {
    readonly historyRoot: string;
    readonly databases: DatabasesIn;
    readonly workspace: WorkspacePaths;
    readonly logger: Logger;
    // Worktree ops file into the same tracker the summary line reads.
    readonly perf: PerfTracker;
    // Read when a card parks, long after composing.
    readonly whole: () => Services;
    // The turn engine's doors (agent/run/turn/turn-doors.ts), bound to streamAgent by composition so the fleet does not
    // import the engine.
    readonly turns: TurnStarter;
    readonly turnEngine: TurnEngine;
    // Whether the previous run died without its exit hook (system/boot/boot-marker.ts), passed in by composition so the
    // fleet does not import the system subsystem.
    readonly previousRunDied: () => boolean;
    // What answers a card while the owner is away (agent/away), passed in by composition so the conversations do not import the agent;
    // absent, every card waits for a person.
    readonly away?: AwayAnswers;
    // Replaces a settled card's "waiting on you" push wherever it showed (push.ts `withdraw`), passed in by composition so
    // the conversations do not import the push subsystem.
    readonly cardSettled: (requestId: string, conversationId: string) => void;
}

// What else composing reads of the conversations that no route does: the landing caches' sizes, for the resource series.
export interface ConversationsParts {
    readonly slice: ConversationsSlice;
    readonly metrics: () => Readonly<Record<string, Readonly<Record<string, number>>>>;
}

// The card registry every turn parks on. The conversation-wide yes answered on any permission card and the auto-approve
// mark, which the conversations it starts follow (roles/standing-answer.ts), read from the ledger as each card
// parks; a settled card's "waiting on you" push replaced wherever it showed (push.ts `withdraw`); and
// what answers an agent's own question while the owner is away (agent/away).
const sliceCards = (
    { conversations, agents }: { readonly conversations: ConversationActors; readonly agents: Pick<AgentsRegistry, "entry"> },
    { whole, logger, cardSettled }: Pick<ConversationsDeps, "whole" | "logger" | "cardSettled">,
    away: AwayAnswers | undefined,
): ParkedCards =>
    parkedCards(
        conversations,
        grantsStanding(
            () => whole().grants,
            supervisorIn((id) => agents.entry(id)),
            (cause) => logger.warn({ err: cause }, "grants: a standing answer could not be read or kept"),
        ),
        (requestId, conversationId) => {
            if (conversationId !== undefined) {
                cardSettled(requestId, conversationId);
                whole().events.publish("card.settled", { conversationId, requestId });
            }
        },
        // Each card raised, answered and cancelled, so whether one ever reached a person is on file.
        (fields, message) => logger.info(fields, message),
        away,
    );

// What the registry follows from outside it to project a card, each read once it loads and again as it changes: the
// sandbox's answers to the walls a card's `next` is derived by (wall-answers.ts), and the auto-approve marks a card wears
// (registry/auto-approve-marks.ts).
const cardSources = ({ whole, logger }: Pick<ConversationsDeps, "whole" | "logger">) => ({
    settings: {
        get: () =>
            whole()
                .sandboxSettings.get()
                .catch((error: Error) => {
                    logger.warn({ err: error }, "agents: the sandbox's answers to a spent allowance and to low memory could not be read, cards keep the last ones");
                    return undefined;
                }),
        onSet: (listener) => whole().sandboxSettings.onSet(listener),
    } satisfies WallAnswersSource,
    marks: { read: () => whole().grants.read(), onChange: (listener) => whole().grants.onChange(listener) } satisfies AutoApproveSource,
});

// The database on the volume, held in memory with a thread of its own to write it (store/memory/memory-database.ts) where
// that part is switched on, and on its file otherwise. A volume that refused even a new file has nothing to write to.
// Loaded into memory it is checked every time: damage carried in with it would be served from there and never found again.
const openedDatabase = ({ historyRoot, previousRunDied, logger, perf }: Pick<ConversationsDeps, "historyRoot" | "previousRunDied" | "logger" | "perf">): OpenedConversationsDb & { readonly listedAgain: readonly string[] } => {
    const inMemory = rebuilt("store-thread");
    const opened = openConversationsDbAtBoot({ historyRoot, check: inMemory || previousRunDied(), logger });
    if (opened.recovery?.kind === "memory") {
        return { ...opened, listedAgain: [] };
    }
    const listedAgain = listLostConversations({ historyRoot, db: opened.db, settled: nothingPending, logger, now: Date.now });
    if (!inMemory) {
        return { ...opened, listedAgain };
    }
    const db = conversationsInMemory(opened.db, {
        logger,
        wrote: (ms, bytes) => perf.record("store.write", ms, { bytes }),
        damaged: (aside, reason) => reportRemade(opened.db.path, aside, reason),
    });
    return { ...opened, db, listedAgain };
};

// Builds the conversations slice: one database for the registry and everything keyed by a conversation, so a fact
// spanning its tables is one write.
export const createConversationsSlice = ({ historyRoot, databases, workspace, logger, perf, whole, turns, turnEngine, previousRunDied, cardSettled, away }: ConversationsDeps): ConversationsParts => {
    // Opened so a missing or damaged file never keeps the daemon from coming up: set aside, salvaged or made again,
    // logged and reported (store/conversations-db-recovery.ts). Checked up front only after a run that died unannounced.
    const { db: conversationsDb, recovery, listedAgain } =
        databases === "memory" ? { db: openConversationsDb(IN_MEMORY), recovery: undefined, listedAgain: [] } : openedDatabase({ historyRoot, previousRunDied, logger, perf });
    const agentsStore = sqliteAgentsStore(conversationsDb, logger);
    // A database made again this boot, or kept in memory, does not name the directories on the volume, so the orphan sweep
    // holds off.
    const units = conversationUnits(historyRoot, { has: agentsStore.has, any: agentsStore.any, recreated: databases === "memory" || recovery !== undefined });
    // Shared by the turn path and worktree creation so both read one capability probe.
    const turnIsolation = createTurnIsolation({
        root: workspace.root,
        historyRoot,
        logger,
    });
    // Built before the registry, which derives a card's land standing through it rather than a stored verdict.
    const agentWorktrees = createAgentWorktrees(
        {
            workspace,
            worktreesRoot: join(historyRoot, "worktrees"),
            historyRoot,
            isolation: turnIsolation,
            logger,
            perf,
            // Read when a repo joins, long after composing: where the profile moves git dirs off /work at boot.
            relocateGitDirs: () => profileTraits(whole().config).relocateGitDirs,
            // A runner's disk is lent, and its machine wants it back.
            spares: { kept: () => whole().runnerParent.current === undefined },
        },
        // Demoted: a worktree ensure is bulk agent-plane IO that must lose to the daemon's own loop under contention.
        politeGit,
    );
    const branchCheckouts = createBranchCheckouts({ historyRoot, worktrees: agentWorktrees, logger }, politeGit);
    // The Changes scan and the turns share one registry; one tracker serves both landing readers' query.
    const landingExpiry = createExpiryTracker();
    const landedPresences = createLandedPresences(agentWorktrees, logger, landingExpiry);
    const { agents, conversations } = createFleet(
        { agents: agentsStore, journal: turnJournalRows(conversationsDb), transaction: conversationsDb.transaction, flushed: conversationsDb.flushed, units },
        createLandStandings(agentWorktrees),
        landedPresences,
        cardSources({ whole, logger }),
    );
    // A conversation's card says since when anybody holds a draft for it (drafts/composer-drafts.ts).
    const drafts = registryDrafts(historyRoot, agents, (error, conversationId) =>
        logger.warn({ err: error, conversationId }, "drafts: the card could not be told it holds unsent words"),
    );
    // Its attribution caches report into the resource series, like the presences above.
    const agentOrigins = createAgentOrigins({ agents, logger, expiry: landingExpiry });
    return {
        metrics: () => ({
            agentOrigins: agentOrigins.metrics(),
            landedPresences: landedPresences.metrics(),
            landingExpiry: landingExpiry.metrics(),
        }),
        slice: {
            agents,
            conversationUnits: units,
            listedAgain,
            conversationsDb,
            turns,
            turnEngine,
            conversations,
            cards: sliceCards({ conversations, agents }, { whole, logger, cardSettled }, away),
            agentWorktrees,
            branchCheckouts,
            turnJournal: sqliteTurnJournal(conversationsDb),
            // Beside the turn journal, for the same reason: it must outlive a container recreate.
            watchJournal: sqliteWatchJournal(conversationsDb),
            // One instance: the transcript reader holds it too, and a second would answer from a file the first passed.
            turnCheckpoints: sqliteTurnCheckpoints(conversationsDb),
            // Beside the transcript in the conversation's unit: what a conversation is told outlives a container recreate
            // the same way what it said does.
            promptRecord: filePromptRecord(historyRoot),
            agentOrigins,
            drafts,
            // Read with polite git, as the worktrees are: a reading is bulk agent-plane IO, never the daemon's own loop.
            inFlight: createFilesInFlight({
                agents,
                read: (entry) => unlandedPaths(agentWorktrees, entry, politeGit),
                logger,
                remoteTouching: async (id, path) => {
                    const fleet = whole().runnerParent.current?.fleet;
                    return fleet === undefined ? [] : await parentTouching(fleet, id, path);
                },
                remoteOpening: async (id) => {
                    const fleet = whole().runnerParent.current?.fleet;
                    return fleet === undefined ? [] : await parentOpening(fleet, id);
                },
            }),
            turnIsolation,
            workspaceScope: {
                main: workspace.root,
                entry: (id) => agents.entry(id),
                worktreeDir: (id) => agentWorktrees.conversationDir(id),
                branches: branchCheckouts,
            },
        },
    };
};
