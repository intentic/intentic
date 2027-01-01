import { opt } from "./opt.js";
import { OPENCODE_GEMINI_PROVIDER } from "@intentic/sandbox-contract/models/provider-specs";
import { queueWhole } from "./agent/tools/agent-terminals.js";
import { join } from "node:path";
import { portSlotsFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { capabilityCtx } from "./capabilities/capability.js";
import { wakeLocalModel as wakeLocalModelServer } from "./capabilities/handlers/localmodel.handler.js";
import { LOCAL_MODEL_WAKE_MS } from "./endpoints/local-model-idle.js";
import { createInvariantRegistry, type InvariantRegistry } from "./invariants/invariants.js";
import { registerDaemonInvariants } from "./invariants/register.js";
import type { Logger } from "pino";
import { createAcpAgent } from "./runtimes/acp/acp-agent.js";
import { probeAcpAgent } from "./runtimes/acp/acp-probe.js";
import { PROVIDER_MODULES, RUNTIME_ADAPTERS } from "./runtimes/runtime-table.js";
import { createAcpConnections } from "./runtimes/acp/acp-connection.js";
import { createPiAgent } from "./runtimes/pi/pi-agent.js";
import { piSpawner } from "./runtimes/pi/pi-rpc.js";
import { createPiVersionProbe, probePiAgent } from "./runtimes/pi/pi-probe.js";
import { type ActivityStore, openActivity } from "./activity/activity-store.js";
import { type AuditService, auditServiceOf } from "./audit/audit-service.js";
import { cliProxyAuthDir, cliProxyConfigPath, cliProxyManagementKey, cliProxyManagementUrl, createCliProxyClient, openCodeGeminiReach, translatorRunning } from "./agent/providers/translator.js";
import { fileWorkflowRunsStore, fileWorkflowsStore, workflowRunsDocument, workflowsDocument } from "./workflows/workflows-store.js";
import { fileRolesStore, rolesDocument, type RolesStore } from "./roles/roles-store.js";
import { deriveBytes } from "./derived/derived-blob.js";
import { deriveText, readDerivedText } from "./derived/derived-text.js";
import { createBrowserRouters } from "./browser/tools/backend/browser-prepare.js";
import type { BrowserRouterFactory } from "./browser/tools/browser-router.js";
import { desktopServersOf } from "./desktop/desktop-tools.js";
import { desktopEnv } from "./desktop/program-windows.js";
import { closeBrowserSession, closeBrowserSessionsFor, idleBrowserSessionNames, runningBrowserOwners } from "./browser/sessions/browser-sessions.js";
import { endLeftBrowsers } from "./browser/sessions/sharing/running-browsers.js";
import { environmentSourcesOf } from "./environment-composers.js";
import type { EnvironmentSources } from "./seams/environment-sources.js";

import { accountUsageDocument, fileAccountUsageStore } from "./usage/account-usage.js";
import { fileAnswerWatch, providerAnswersDocument } from "./usage/drift/answer-vocabulary.js";
import { createHeadroomService } from "./usage/headroom.js";
import { headroomFiles } from "./usage/headroom-files.js";
import { filePeerTools, type PeerToolMemory } from "./peers/peer-tool-memory.js";
import { askPresentation } from "./system/platform-client.js";
import { daemonPresentation, type PresentationMirror } from "./system/presentation/presentation-mirror.js";
import type { Config } from "./env.config.js";
import { keepCodeCounts } from "./git/changes/code-counts.js";
import { createOpenCodeService } from "./runtimes/opencode/opencode.js";
import { openCodeRouteEntries } from "./runtimes/opencode/hosted/opencode-routes.js";
import { createOpenCodeAgent, createOpenCodeRunner } from "./runtimes/opencode/opencode-agent.js";
import { claudeHeadroom, type ClaudeSlice, createClaudeSlice } from "./runtimes/claude/claude-provider.js";
import { type CodexSlice, createCodexSlice } from "./runtimes/codex/codex-provider.js";
import type { LentStore, LentStores } from "./runners/sign-ins/lent-stores.js";
import { lent } from "./runners/sign-ins/parent-sign-ins.js";
import { createCursorSlice, type CursorSlice } from "./runtimes/cursor/cursor-provider.js";
import { createDevinSlice, type DevinSlice } from "./runtimes/devin/devin-provider.js";
import { createGeminiSlice, type GeminiSlice } from "./runtimes/gemini/gemini-provider.js";
import { createGrokSlice, grokHeadroom, type GrokSlice } from "./runtimes/grok/grok-provider.js";
import { createMintedSlice, type MintedSlice } from "./runtimes/minted/minted-provider.js";
import { mintedHeadroom } from "./runtimes/minted/minted-usage.js";
import { createKimiSlice, type KimiSlice } from "./runtimes/kimi/kimi-provider.js";
import { codexRolloutRemover } from "./runtimes/codex/codex-sessions.js";
import { createPanelUpstreamResolver, panelListeners, type PanelUpstreamResolver } from "./panels/panel-upstream.js";
import { discoverRepos } from "./workspace/layout/repo-discovery.js";
import { filePushStore, pushDocument, type PushStore } from "./push/push-store.js";
import { createPushSender } from "./push/push.js";
import { createPacedSender, type PacedSender } from "./push/pace/pace.js";
import { createPortForwards } from "./ports/port-forwards.js";
import { scanPortsWith } from "./ports/owned-ports.js";
import { transcriptSearchMetrics } from "./sessions/search/transcript-search.js";
import { askDepsOf } from "./conversations/asks/ask-calls.js";
import { type SafetyPolicyStore, commandPolicyLines, fileSafetyPolicyStore } from "./safety/safety-policy-store.js";
import { conversationOf, type Grant, type Grants, grantsAt } from "./grants/grants.js";
import { fileSandboxSettingsStore, type SandboxSettingsStore, settingsDocument } from "./settings/settings-store.js";
import { agentDomainPolicyDocument, fileAgentDomainPolicy, type AgentDomainPolicyStore } from "./workload/domain/agent-domain-policy.js";
import { createAgentExecutionService, type AgentExecutionService } from "./workload/agent-execution.js";
import { forgetRunDir } from "./conversations/worktrees/domain-anchor.js";
import { type DriftSweep, createDriftSweep } from "./environment/drift-sweep.js";
import { fileRuntimeInstallsStore, runtimeInstallsDocument, type RuntimeInstallsStore } from "./environment/runtime-installs.js";
import { agentSessionName } from "@intentic/sandbox-contract/session-names";
import { turnStandingOf } from "./conversations/actor/turn-standing.js";
import { isOver } from "./conversations/registry/archive.js";
import { turnNotice, turnRunOf } from "./conversations/actor/conversation-holdings.js";
import { automationsListen } from "./automations/announced-events.js";
import { clearTurnTaint } from "./guard/turn-taint.js";
import { awaitingResolved } from "./push/notifications.js";
import { pushNews } from "./push/news-push.js";
import { awaitedOf, FINISHED_STANDS_MS, type NewsDesk, openNewsDesk } from "./conversations/news/news-desk.js";
import { rosterReader } from "./auth/members/member-caller.js";
import { editorVisits, lastLooked, presentMembers } from "./system/presence.js";
import { STOP_WAIT_MS } from "./agent/run/frames/stop-grace.js";
import { stopRevoked } from "./conversations/people/stop-revoked.js";
import { mentionsOfRun } from "./conversations/people/take-part.js";
import { takeBackPaired } from "./hosts/enrollment/take-back.js";
import { notifyAwaiting } from "./push/awaiting-detail.js";
import { createDomainEvents, type DomainEvents } from "./seams/domain-events.js";
import { type Announcer, createAnnouncer } from "./system/boot/announce.js";
import { readPlatformRow, rememberPlatformRow } from "./store/platform/platform-row.js";
import type { DatabasesIn } from "./store/evolution/sqlite-migrations.js";
import { createOrgPolicyHolder, type OrgPolicyHolder } from "./org/org-policy.js";
import { fileOrgJoined, orgJoinedDocument, type OrgJoined } from "./org/org-ownership.js";
import { type OrgAskSend, platformOrgAsk, platformOrgPolicyFetch } from "./system/org-policy-fetch.js";
import { createOrgPins, type OrgPins } from "./compliance/org-pins.js";
import { type ReachReporter, createReachReporter } from "./system/listeners/reach-report.js";
import { type BootTracker, createBootTracker } from "./system/boot/boot.js";
import { rebuilt } from "./seams/rebuilt-parts.js";
import { DAEMON_OWNER } from "./seams/workload-stamp.js";
import { createResourceReaper, type ResourceReaper } from "./system/boot/reaper.js";
import { inLogContext, openLogFiles } from "./logger.js";
import { inGitCallerPart } from "@intentic/base/git";
import { type JailReason, jailMayRun } from "./agent/run/placement/jail-placement.js";
import { streamAgent } from "./agent/run/stream-agent.js";
import { drainBehindTurns, turnDoors } from "./agent/run/turn/turn-doors.js";
import type { TurnEngine } from "./seams/turn-engine.js";
import { askRoleModel, roleModelIsSet } from "./agent/models/role-model.js";
import { cancelFamily, familyOf } from "./agent/subagents/family/child-cancel.js";
import { cancelWatchersFor } from "./agent/verification/watchers.js";
import { createPerfTracker, type PerfTracker } from "./system/resources/perf.js";
import { panePids } from "./terminal/terminal-session.js";
import { type SandboxInfo, sandboxInfoOf } from "./environment/sandbox-info.js";
import { internalTools } from "./agent/tools/agent-tools.js";
import { endConversationJails, jailedJobProcesses, reviewJailedJobs } from "./agent/tools/jobs/jailed/jailed-jobs.js";
import { backgroundJobSessions, keptJobDirs } from "./agent/tools/jobs/background-jobs.js";
import { conversationBusy } from "./agent/run/turn/turn-liveness.js";
import { createTurnMounts, TURN_MOUNT_BASE, type TurnMounts } from "./agent/tools/turn-mounts.js";
import type { ExtensionHost } from "./capabilities/extension-inventory/installed-extensions.js";

import { authRootOf, statePath } from "./state-paths.js";
import { membersDocument } from "./auth/auth.js";
import { createAuthSlice, type AuthSlice } from "./auth/auth-slice.js";
import { createPcDownloads, type PcDownloads } from "./app-state/homes/pc-downloads.js";
import { homeDir } from "./system/home-dir.js";
import { type AgentToolsMember, createCapabilitiesSlice, type CapabilitiesSlice } from "./capabilities/capabilities-slice.js";
import { secretHostSources } from "./capabilities/secret-host-sources.js";
import { createSecretsSlice, principalsOfAuth, type SecretsSlice } from "./secrets/secrets-slice.js";
import { accessRosterOf } from "./access/invariant.js";
import { type BrokerDeps, type BrokerSlice, createBrokerSlice } from "./capabilities/broker/broker-slice.js";
import { createPrivacySlice, type PrivacySlice } from "./privacy/privacy-slice.js";
import { createExtensionsSlice, type ExtensionsSlice } from "./extensions/extensions-slice.js";
import { type AutomationsSlice, createAutomationsSlice } from "./automations/automations-slice.js";
import type { LoopsSlice, WorkflowsMembers } from "./loops/loops-slice.js";
import { type CiSlice, createCiSlice } from "./ci/ci-slice.js";
import { createDepsSlice, type DepsSlice, type QueueMembers } from "./workspace/deps/deps-slice.js";
import { createResourcesSlice, type ResourcesSlice } from "./system/resources/resources-slice.js";
import { createProvidersSlice, type ProvidersSlice } from "./agent/providers/providers-slice.js";
import { previousRunDied } from "./system/boot/restarts/boot-marker.js";
import { createConversationsSlice, type ConversationsSlice } from "./conversations/conversations-slice.js";
import { sandboxAwayAnswers } from "./agent/away/away-answers.js";
import { createWorkspaceSlice, type DerivedMembers, type WorkspaceSlice } from "./workspace/workspace-slice.js";
import { createSessionsSlice, type SessionsSlice } from "./sessions/sessions-slice.js";
import { createPreviewKeeper, withPreviewHolders } from "./processes/dev-previews.js";
import { createProcessesSlice, type PortsMembers, type ProcessesSlice } from "./processes/processes-slice.js";
import { buildLeafSlices, type LeafMembers, leafTeardown } from "./bootstrap/slices/slice-registry.js";

// Wired once at boot for the route factories; a module should Pick only the seams it uses, not take Services whole,
// unless it orchestrates most of the daemon.
// One interface; each provider extends it with its own area declared beside its code, so adding a provider needs only
// an extends clause and a spread.
export interface Services
    extends
        ClaudeSlice,
        CodexSlice,
        CursorSlice,
        DevinSlice,
        GrokSlice,
        GeminiSlice,
        KimiSlice,
        MintedSlice,
        AuthSlice,
        CapabilitiesSlice,
        SecretsSlice,
        BrokerSlice,
        PrivacySlice,
        ExtensionsSlice,
        AutomationsSlice,
        // The loops half is a leaf slice; workflows/ builds the other half, bridged below.
        Pick<LoopsSlice, WorkflowsMembers>,
        CiSlice,
        DepsSlice,
        ResourcesSlice,
        ProvidersSlice,
        ConversationsSlice,
        WorkspaceSlice,
        SessionsSlice,
        ProcessesSlice,
        LeafMembers {
    readonly config: Config;
    readonly logger: Logger;
    // Sink for the browser's own reports; undefined when there's nowhere to write, and the route says so.
    readonly clientLogger: Logger | undefined;
    // Where the boot chain lives; app.ts holds every data route on it, and /events streams its progress.
    readonly boot: BootTracker;
    // Promises the daemon makes to itself, checked while running, reported and never thrown; read by diagnostics.
    readonly invariants: InvariantRegistry;
    // Platform registration; main starts/stops it, /health reports its state, the one link the container can probe.
    readonly announcer: Announcer;
    // The Downloads folder of the PC this sandbox came with, while its owner is alone here; the boot starts it.
    readonly pcDownloads: PcDownloads;
    // The organisation policy this sandbox enforces, if one holds it (org/org-policy.ts); app.ts refuses what it locks.
    readonly orgPolicy: OrgPolicyHolder;
    // Whether its owner gave this sandbox to that organisation, whose admins then run it (org/org-ownership.ts).
    readonly orgJoined: OrgJoined;
    // Puts an ask before the organisation's admins on the platform, or takes one back (org/org.routes.ts, needs).
    readonly orgAsk: OrgAskSend;
    // Whether this sandbox's public address answers; the announcer proves it started, this proves it's reachable.
    readonly reach: ReachReporter;
    // Makes a turn's browser router, which the turn then mounts.
    readonly browserRouters: BrowserRouterFactory;
    // What a conversation's last turn was granted, for the owner's-browser door's account redirect (webext-peer.ts).
    readonly turnGranted: (conversationId: string) => readonly string[] | undefined;
    // The sandbox's own desktop as a turn mounts it, beside its browsers; a seam here rather than an import in
    // agent/tools/turn-tools.ts, since the desktop builds on the browser stack's display and the browser reaches the agent.
    readonly desktopServers: typeof desktopServersOf;
    // Where the overlay's contributed fragments come from (capabilities, extensions, connected providers): a port the
    // environment reads, since every composer of them sits above environment/.
    readonly environmentSources: EnvironmentSources;
    // Why a git the daemon runs unjailed in a checkout must run none of the repository's hooks, or undefined when they run:
    // a jailed turn may have written them (jail-placement.ts jailMayRun). A port, since git/ and capabilities/ sit below agent/.
    readonly repoHooksOff: () => Promise<JailReason | undefined>;
    // Agent capability probes, owned by their runtimes and passed to capabilities/ through these ports.
    readonly probeAcpAgent: typeof probeAcpAgent;
    readonly probePiAgent: typeof probePiAgent;
    // The version of the Pi an endpoint turn would run, given what is installed; undefined for none or one too old (pi-probe.ts).
    readonly piVersion: ReturnType<typeof createPiVersionProbe>;
    // Every live turn's MCP mounts, reached at /mcp/<name> with the turn's own bearer.
    readonly turnMounts: TurnMounts;
    // This sandbox's identity for the Connections card; undefined means /info returns {} (loopback/test).
    readonly info: SandboxInfo | undefined;
    // The owner's name and logo for this sandbox, and its own copy for a client reaching it with the platform down
    // (system/presentation/presentation-mirror.ts): an export asks through `forExport`, GET /system/presentation reads it.
    readonly presentation: PresentationMirror;
    // Named roles this sandbox shows outside; the turn path reads it to decide what a wake may act through.
    readonly roles: RolesStore;
    // Every yes somebody gave that still stands, for one conversation or the whole sandbox (grants/grants.ts).
    readonly grants: Grants;
    // Named parts of the workspace; every path fence resolves through it, for people and for the turns they start.
    // Activity log, outside /work: inbound wakes, sniffed calls, voice sessions, failures.
    readonly activity: ActivityStore;
    // The audit trail (historyRoot/audit/): hash-chained, segmented by month, pruned by `settings.audit`, forwarded to the
    // owner's collector. `audit.record(event)` is the door every module records through (audit/audit-service.ts).
    readonly audit: AuditService;
    // Per-sandbox agent settings; streamAgent reads it to gate per-turn behavior and the owner's rule table.
    readonly sandboxSettings: SandboxSettingsStore;
    // Off the agent-writable workspace; unreadable policies refuse execution rather than reverting to root.
    readonly agentDomainPolicy: AgentDomainPolicyStore;
    // Daemon-issued admission and independently releasable invocation handles; placement alone grants no execution.
    readonly agentExecution: AgentExecutionService;
    // Safety policy the judge is handed, a document; what it decided is the log beside it (safety/safety-slice.ts).
    readonly safetyPolicy: SafetyPolicyStore;
    // Runtime-install ledger: tools sessions installed at runtime, read by the Environment card and drift sweep.
    readonly runtimeInstalls: RuntimeInstallsStore;
    // Environment drift sweep: probes what the container has beyond the image, drafts steps for recurring installs.
    readonly driftSweep: DriftSweep;
    // Push state: this sandbox's VAPID keypair plus one channel per device; outside agent reach, can forge a push.
    readonly push: PushStore;
    // Sends push notifications; notifyIfAway is suppressed while someone is actively watching, notify always fires.
    readonly pushSender: PacedSender;
    // What turns and the fleet announce; `wireReactions` below subscribes what reacts to it.
    readonly events: DomainEvents;
    // Decides what of the fleet is news, for every window's sound and every phone's push (conversations/news/news-desk.ts).
    readonly newsDesk: NewsDesk;
    // Everything a stopped conversation holds (processes, terminals, browsers, temp), reclaimed on its own clock.
    readonly reaper: ResourceReaper;
    // What a panel's preview hostname actually serves; the panels list only advertises a URL where it answers.
    readonly panelUpstreamOf: PanelUpstreamResolver;
}

// The provider areas, each built by its own directory, and what they share: the translator, OpenCode, and quota headroom.
// A store of sign-ins as this daemon's turns read it (runners/sign-ins/lent-stores.ts): its own, or its parent's on a runner.
const lending =
    (whole: () => Services) =>
    <S extends LentStore, T extends LentStores[S]>(name: S, own: T): T =>
        lent(name, own, () => whole().runnerParent.current?.signIns);

const createProviderAreas = (config: Config, logger: Logger, authRoot: string, whole: () => Services) => {
    // Hoisted: the turn stream and the translator client both read and record into this same file.
    const accountUsage = fileAccountUsageStore(join(config.historyRoot, accountUsageDocument.path));
    const answers = fileAnswerWatch(join(config.historyRoot, providerAnswersDocument.path), logger);
    // On a runner every store of sign-ins below answers from its parent, which it enrolls with after this is built.
    const lend = lending(whole);
    const cliProxy = lend("translator", createCliProxyClient({
        managementUrl: cliProxyManagementUrl(config),
        managementKey: cliProxyManagementKey(),
        configPath: cliProxyConfigPath(config),
        // The credential store the proxy reads, so the connection list survives a proxy that isn't answering yet.
        authDir: cliProxyAuthDir(authRoot),
        refusedPath: join(authRoot, "translator-refused-models.json"),
        planModelsPath: join(authRoot, "translator-plan-models.json"),
        // Beside the credentials: each entry carries Google's sign-in continuation page for that account.
        verificationPath: join(authRoot, "translator-verification.json"),
        usageStore: accountUsage,
        answers,
        running: translatorRunning,
        logger,
    }));
    // OpenCode and the Gemini area reference each other; safe since the model read runs lazily, after returning.
    // oxlint-disable-next-line prefer-const -- The config closure reads this binding before assignment.
    let gemini!: GeminiSlice;
    const openCode = createOpenCodeService(authRoot, {
        // Where a non-isolated conversation runs, the one directory whose permission watcher is worth opening at boot.
        workspaceRoot: config.workspaceRoot,
        // Read at each server boot: the privacy shield's gateway for each provider, while the shield is not off.
        route: (provider, upstream) => whole().privacyShield.baseUrlFor({ provider, upstream }),
        // Every other provider's route OpenCode could host now, written into the server's config at spawn.
        routes: () => openCodeRouteEntries(whole()),
        // OpenCode's shell runs through the daemon's script, its socket beside it (runtimes/opencode/shell/opencode-shell.ts).
        shellDir: join(authRoot, "opencode-shell"),
        ...(rebuilt("held-agents") && rebuilt("held-engines") ? { held: { logger, door: `http://127.0.0.1:${String(config.sandbox.port)}` } } : {}),
        ...(config.translator.url === ""
            ? {}
            : {
                  gemini: {
                      ...openCodeGeminiReach(config, () => whole().translatorGateway.baseUrlFor("gemini")),
                      // Each row's id, input modalities and reasoning tiers: what the server registers per model.
                      models: async () => (await gemini.geminiModels.models()).models,
                  },
              }),
    });
    gemini = createGeminiSlice({ config, authRoot, cliProxy, lent: (own) => lend("gemini", own), geminiAgent: createOpenCodeAgent(createOpenCodeRunner(openCode), OPENCODE_GEMINI_PROVIDER) });
    const claude = createClaudeSlice({
        config,
        logger,
        authRoot,
        workspaceRoot: config.workspaceRoot,
    });
    const cursor = createCursorSlice({ authRoot, logger, lent: (own) => lend("cursor", own) });
    // The ACP pool serves Grok Build's turns, its model list and its usage, read when first asked as Devin's is.
    const grok = createGrokSlice({
        cliProxy,
        authRoot,
        logger,
        acpConnections: () => whole().acpConnections,
        borrowing: { lent: (own) => lend("grokBuild", own), commandFor: (account) => whole().parentAccess.commandFor("grokBuild", account) },
        grokAgent: createOpenCodeAgent(createOpenCodeRunner(openCode)),
    });
    const minted = createMintedSlice({ authRoot, logger, lent: (provider, own) => lend(provider, own) });
    // Every way 'what each account has left' can be polled. Where nothing is published (Cursor, Devin), the refusals on file are the whole measurement.
    const headroom = createHeadroomService({
        store: accountUsage,
        ...headroomFiles(config.historyRoot),
        sources: [claudeHeadroom(claude, answers), ...grokHeadroom(grok, openCode, answers), mintedHeadroom(minted, answers), cliProxy.headroom],
        logger,
    });
    return {
        shared: { accountUsage, cliProxy, openCode, authRoot, headroom },
        // Spread whole into Services; their members' docs live on the area interfaces, beside the code.
        areas: {
            ...claude,
            ...createCodexSlice({ config, authRoot, translator: cliProxy }),
            ...cursor,
            // The ACP pool serves Devin's turns and its model list; built after these slices, so read when first asked.
            ...createDevinSlice({ authRoot, logger, lent: (own) => lend("devin", own), acpConnections: () => whole().acpConnections }),
            ...grok,
            ...gemini,
            ...createKimiSlice({ cliProxy, authRoot, logger, acpConnections: () => whole().acpConnections }),
            ...minted,
        },
    };
};

// The providers slice over the areas' shared parts: every native provider's module and every runtime's adapter, named
// here since each runtime imports agent/.
const providersSliceOf = (
    shared: ReturnType<typeof createProviderAreas>["shared"],
    deps: Pick<Parameters<typeof createProvidersSlice>[0], "historyRoot" | "conversations" | "whole" | "acpConnections">,
): ProvidersSlice => {
    const slice = createProvidersSlice({
        ...shared,
        ...deps,
        providerModules: PROVIDER_MODULES,
        adapters: RUNTIME_ADAPTERS,
        acpAgent: createAcpAgent(deps.acpConnections),
        // Pi sessions sit beside other AI-provider state under authRoot, so a stable dir keeps them resumable.
        piAgent: createPiAgent(piSpawner(join(shared.authRoot, "pi", "sessions"))),
        // A wake needs the finished Services to build a capability context, and the only caller is a turn.
        wakeLocalModel: async (id) => wakeLocalModelServer(capabilityCtx(deps.whole()), id, LOCAL_MODEL_WAKE_MS),
    });
    return { ...slice, endpointModels: lending(deps.whole)("endpointModels", slice.endpointModels) };
};

// Reaper keys to the same three facts as everything else: whose work, whether it's live, whether it's ours.
const createReaper = ({
    conversations,
    agents,
    events,
    logger,
    whole,
}: Pick<Services, "conversations" | "agents" | "events" | "logger"> & {
    readonly whole: () => Pick<Services, "resources" | "sshAgent" | "principalChain" | "members" | "ownerEmail">;
}): ResourceReaper =>
    createResourceReaper({
        browsers: {
            runningOwners: runningBrowserOwners,
            idleNames: idleBrowserSessionNames,
            close: closeBrowserSession,
            closeLeft: endLeftBrowsers,
            closeFor: closeBrowserSessionsFor,
        },
        browserUnderPressure: async () => {
            const { reading, freeBytes, stallLimitPercent, stallSustainedLimitPercent, agents: agentRoom } = await whole().resources.snapshot();
            if ((reading.stallSustainedPercent ?? 0) >= stallSustainedLimitPercent || reading.stallPercent >= stallLimitPercent) {
                return true;
            }
            if (agentRoom?.fit === 0) {
                return true;
            }
            return (
                freeBytes !== undefined &&
                reading.limitBytes !== undefined &&
                freeBytes < Math.max(2 * 1024 ** 3, reading.limitBytes * 0.2)
            );
        },
        ownerLive: (owner) => owner === DAEMON_OWNER || conversationBusy(conversations, owner),
        // A watch keeps the conversation for its wake; its finished turn's processes go regardless (2026-10-05).
        processOwnerLive: (owner) => owner === DAEMON_OWNER || conversations.turnInFlight(owner),
        ownerKnown: (owner) => agents.entry(owner) !== undefined,
        ownerGone: (owner) => isOver(agents, owner),
        liveSessionNames: () =>
            new Set([
                ...conversations.liveSessionIds().flatMap((sessionId) => agentSessionName(sessionId) ?? []),
                // A session still holding a background job, whose whole point is to outlive the turn that started it:
                // without this the terminal sweep would kill the pane ten minutes after the conversation stopped, and
                // the wake armed on the job would time out instead of firing (agent/tools/jobs/background-jobs.ts).
                ...backgroundJobSessions(conversations),
            ]),
        // A conversation's managed dev preview outlives its turn as a pane's process does (processes/dev-previews.ts).
        panePids: withPreviewHolders(panePids, createPreviewKeeper({ logger })),
        keptJobDirs,
        // A jail outlives its turn for a job in it only while its conversation may reach what the jail holds, asked first.
        jailedJobs: async () => {
            const { principalChain, members, ownerEmail } = whole();
            await reviewJailedJobs({ conversations, agents, logger, principalChain, members, ownerEmail });
            return jailedJobProcesses(conversations);
        },
        // Its ssh agent socket, which a finished conversation's jobs may still dial until they are ended here, and the jails
        // its jobs run in, one a restart left standing included.
        onForcedReap: (owner) => {
            void whole().sshAgent.forget(owner);
            void endConversationJails(conversations, owner).catch((error: unknown) => logger.warn({ err: error, owner }, "reaper: a conversation's jail could not be ended"));
        },
        onOwnerStopped: (listener) => events.subscribe("run.settled", (settled) => listener(settled.conversationId)),
        onWorkBegan: (listener) => events.subscribe("run.began", (began) => listener(began.conversationId)),
        logger,
    });

// Slice members a slice builder leaves out, each because the builder importing it would close a cycle between
// subsystems (daemon-boundaries): the builder's Omit<…> type names them, and this Pick of the same names is checked
// against it, so leaving one out fails to compile.
type BridgedMembers = DerivedMembers | PortsMembers | QueueMembers | WorkflowsMembers | AgentToolsMember;
// The hand-ordered core every leaf slice is built from (bootstrap/slices/slice-registry.ts): the slices built below in the
// order their dependencies ask for, and the members bridged beside them. A leaf picks what it reads of it, so one that
// reaches past it fails to compile.
export type CoreKeys =
    | keyof WorkspaceSlice
    | keyof AuthSlice
    | keyof ConversationsSlice
    | keyof ProcessesSlice
    | keyof DepsSlice
    | keyof CapabilitiesSlice
    | keyof SecretsSlice
    | keyof BrokerSlice
    | keyof ExtensionsSlice
    | keyof SessionsSlice
    | keyof ProvidersSlice
    | BridgedMembers;

export interface CompositionCore extends Pick<Services, CoreKeys> {
    readonly config: Config;
    readonly logger: Logger;
    readonly authRoot: string;
    readonly guardrailsPins: OrgPins["guardrails"];
    readonly databases: DatabasesIn;
    readonly perf: PerfTracker;
    readonly peerTools: PeerToolMemory;
    // The finished services, read only when a member is called, never while a slice is being built.
    readonly whole: () => Services;
}

const createBridgedMembers = (deps: Pick<Services, "config" | "workspace" | "heavyCommands">): Pick<Services, BridgedMembers> => {
    const { config, workspace } = deps;
    return {
        // WorkspaceSlice: derived/ imports workspace/ back.
        derived: { read: readDerivedText, derive: deriveText, deriveBytes },
        // ProcessesSlice: ports/ reaches processes/ back through system/. Slot names are salted with the connect token so
        // a port's hostname can't be guessed from the sandbox id.
        portForwards: createPortForwards(portSlotsFromToken(config.connectToken)),
        scanPorts: scanPortsWith(),
        // DepsSlice: the heavy queue is agent/'s terminal lane.
        queueHeavy: queueWhole(deps.heavyCommands.read),
        // LoopsSlice: workflows/ imports loops/ back.
        workflows: fileWorkflowsStore(join(workspace.root, workflowsDocument.path)),
        workflowRuns: fileWorkflowRunsStore(join(workspace.root, workflowRunsDocument.path)),
        // CapabilitiesSlice: agent/ imports capabilities/ back.
        tools: internalTools(config.intenticAgentTools),
    };
};

// The members Services declares itself, which no slice owns: what the daemon is, and the stores and services beside
// the slices.
const createDaemonMembers = (
    clientLogger: Logger | undefined,
    deps: Pick<
        Services,
        | "config"
        | "logger"
        | "workspace"
        | "capabilities"
        | "conversations"
        | "runtimeInstalls"
        | "processes"
        | "serviceProcesses"
        | "deviceTunnels"
        | "scanPorts"
        | "grants"
        | "orgPolicy"
        | "orgJoined"
        | "orgAsk"
    > &
        Pick<AuthSlice, "ownDomain" | "platformIdentityKey" | "platformHybridKey"> & { readonly manifestHost: ExtensionHost },
) => {
    const { config, logger, workspace, conversations, runtimeInstalls, processes, serviceProcesses, grants } = deps;
    // Born converged: main() closes the gate, so a test or host-internal preview build has nothing to wait for.
    const boot = createBootTracker(logger, { byArea: rebuilt("boot-areas") });
    const presentation = daemonPresentation(config, () => askPresentation(config), logger);
    return {
        config,
        logger,
        // The browser's own reports, in their own file.
        clientLogger,
        boot,
        announcer: createAnnouncer(config, logger, {
            identityKey: deps.platformIdentityKey.learn,
            identityKeyPq: deps.platformHybridKey.learn,
            platformId: (id) => void rememberPlatformRow(config.historyRoot, id).catch((error: Error) => logger.warn({ err: error }, "announce: the platform's id for this sandbox was not kept")),
            ownDomain: (domain) => void deps.ownDomain.learn(domain).catch((error: Error) => logger.warn({ err: error }, "announce: the owner's domain was not kept")),
            ...presentation.listeners,
        }),
        orgPolicy: deps.orgPolicy,
        orgJoined: deps.orgJoined,
        orgAsk: deps.orgAsk,
        reach: createReachReporter(config, logger, () => boot),
        turnGranted: (conversationId: string) => turnStandingOf(conversations, conversationId)?.granted,
        desktopServers: desktopServersOf,
        probeAcpAgent,
        probePiAgent,
        piVersion: createPiVersionProbe(),
        turnMounts: createTurnMounts({ baseUrl: () => `http://127.0.0.1:${config.sandbox.port}${TURN_MOUNT_BASE}` }),
        info: sandboxInfoOf(config),
        presentation: presentation.mirror,
        // The owner's own file, plus the lines they allowed with Always, which live in the ledger and never in the file.
        safetyPolicy: fileSafetyPolicyStore(
            statePath(workspace.root, ".intentic/config/safety.md"),
            commandPolicyLines(grants, (message) => logger.warn(message)),
        ),
        driftSweep: createDriftSweep({ workspace, runtimeInstalls, conversations, logger, ...opt("rgPath", config.rgPath === "" ? undefined : config.rgPath) }),
        // Reads live sockets through the shared scan rather than the assigned port, since a monorepo can pin its own.
        panelUpstreamOf: createPanelUpstreamResolver({
            workspaceRoot: workspace.root,
            repos: () => discoverRepos(workspace.root),
            listeners: () => panelListeners(deps),
            portOf: processes.portOf,
            serviceOf: serviceProcesses.statusOf,
        }),
    };
};

// Builds production services from config, one slice builder at a time in the order their dependencies ask for: each
// takes what it reads as a typed argument, so a dependency missing here is a compile error, not a first-request crash.

// The turn engine's doors, bound to streamAgent here, the one module that may name the turn body, and the rest of what
// the fleet asks of the engine. Every git a turn runs is filed as `<entry> › turn` (or a narrower turn part), the entry
// being whatever started it: the request, the loop, or the turn before it in the queue.
const turnEngineOf = (whole: () => Services) => ({
    turns: turnDoors(whole, (input, signal) =>
        input.conversationId === undefined
            ? inGitCallerPart("turn", streamAgent(whole(), input, signal))
            : inLogContext({ conversationId: input.conversationId }, inGitCallerPart("turn", streamAgent(whole(), input, signal))),
    ),
    turnEngine: { askRoleModel, roleModelIsSet, familyOf, cancelFamily, cancelWatchersFor } satisfies TurnEngine,
});

// Hoisted: the HTTP locks, the roster and the pins (compliance/org-pins.ts) the settings, the privacy shield and the
// guardrails are read through all read the one policy this sandbox holds.
const orgPolicyOf = (config: Config, authRoot: string, logger: Logger, whole: () => Services) => {
    const orgJoined = fileOrgJoined(config.historyRoot);
    const orgPolicy = createOrgPolicyHolder({ authRoot, logger, fetch: platformOrgPolicyFetch(config), joined: orgJoined.to });
    return { orgPolicy, orgJoined, orgPins: createOrgPins({ holder: orgPolicy, logger, whole }) };
};

// What a slice composed before the guardrails reads of them (a leaf slice), at each call.
const lateGuardrails = (whole: () => Services) => ({
    guardrails: { rule: (...query) => whole().guardrails.rule(...query) } satisfies Pick<Services["guardrails"], "rule">,
});

// The secrets slice's late reads: the owner's computers (their keyrings), this sandbox's address, and the guardrails.
const keyringReach = (whole: () => Services, config: Config) => ({
    deviceHub: () => whole().hostHub,
    publicUrl: () => config.sandbox.publicUrl,
    guardrails: lateGuardrails(whole).guardrails,
});

// The credential gateway's signing key, the owner's per-card policy, the passes its `ask` rules leave, and the one gate
// every outward action asks.
const composeBroker = (whole: () => Services, logger: Logger, deps: Omit<BrokerDeps, "outward" | "warn">): BrokerSlice =>
    createBrokerSlice({ ...deps, outward: lateGuardrails(whole), warn: (message, error) => logger.warn({ err: error }, message) });

// A standing yes given on any card, or a mark put on, answers what the conversation's gates already wait on.
const restandAsks =
    (whole: () => Pick<Services, "gateNeeds" | "logger">, grants: Pick<Grants, "held">) =>
    (changed: readonly Grant[]): void => {
        // What was just given; a yes taken back answers nothing.
        const given = changed.find((grant) => conversationOf(grant) !== undefined && grants.held(grant) !== undefined);
        if (given !== undefined) {
            void whole()
                .gateNeeds.restand(given.by)
                .catch((err: Error) => whole().logger.warn({ err, conversationId: conversationOf(given) }, "grants: the asks a yes reaches were not answered with it"));
        }
    };

export const createServices = (config: Config, logger: Logger, logFiles = openLogFiles(config), databases: DatabasesIn = "volume"): Services => {
    // These services read the completed graph per call; none runs before composition returns.
    const whole = (): Services => services;

    const workspaceSlice = createWorkspaceSlice({ config, logger });
    const { workspace } = workspaceSlice;
    const authRoot = authRootOf({ agentAuthDir: config.agentAuthDir, workspaceRoot: workspace.root });
    const agentDomainPolicy = fileAgentDomainPolicy(join(authRoot, agentDomainPolicyDocument.path));
    const { orgPolicy, orgJoined, orgPins } = orgPolicyOf(config, authRoot, logger, whole);
    const providers = createProviderAreas(config, logger, authRoot, whole);
    // Who may call this daemon, and how: the roster, passkeys, sessions and every per-boot and per-extension token.
    const signIn = createAuthSlice(config, workspace.root, logger, { policy: orgPolicy, joined: orgJoined });
    // On Intentic OS, whoever joins takes the owner's Downloads out of this sandbox first (app-state/homes/pc-downloads.ts).
    const pcDownloads = createPcDownloads({
        home: homeDir(),
        members: signIn.members,
        rosters: [membersDocument, orgJoinedDocument].map(({ path }) => join(config.historyRoot, path)),
        onPolicy: orgPolicy.onChange,
        logger,
    });
    const authSlice: AuthSlice = { ...signIn, members: pcDownloads.members };
    // Hoisted: worktree ops and the Changes scan must file into the same tracker the summary line reads.
    const perf = createPerfTracker(logger, logFiles.perf, logFiles.perfRollups);
    const conversationsParts = createConversationsSlice({
        historyRoot: config.historyRoot,
        databases,
        workspace,
        logger,
        perf,
        whole,
        ...turnEngineOf(whole),
        previousRunDied,
        cardSettled: (requestId, conversationId) => void whole().pushSender.withdraw(awaitingResolved(conversationId, requestId)),
        away: sandboxAwayAnswers(whole),
    });
    const { agents, conversations } = conversationsParts.slice;
    const invariants = createInvariantRegistry(logger);
    const processesSlice = createProcessesSlice({ config, logger, desktopEnv });
    // The ACP connection pool implements ACP terminal/* over the processes' terminal runner, so both share one instance.
    const acpConnections = createAcpConnections(logger, processesSlice.terminalRun);
    const depsSlice = createDepsSlice({ workspace, historyRoot: config.historyRoot, processes: processesSlice.processes, logger });
    // Hoisted: the store and the sender reading it must be the same instance, or a subscription would go unseen.
    const push = filePushStore(join(config.historyRoot, pushDocument.path));
    // A reaction's failure is its own; the announcement it answered has already been made.
    const events = createDomainEvents((name, error) => logger.warn({ err: error, event: name }, "domain event: a reaction failed"));
    const reaper = createReaper({ conversations, agents, events, logger, whole });
    // A settled turn's outside-content taint drops with the turn; the registry must be told when that moment is.
    events.subscribe("run.settled", (settled) => clearTurnTaint(settled.conversationId));
    // So do the phones it held, which the next agent in line gets at once (hosts/android/phone-leases.ts).
    events.subscribe("run.settled", (settled) => whole().phoneLeases.release(settled.conversationId));
    const capabilitiesParts = createCapabilitiesSlice({
        config,
        logger,
        workspaceRoot: workspace.root,
        authRoot,
        whole,
    });
    const { capabilities } = capabilitiesParts.slice;
    const grants = grantsAt(config.historyRoot);
    grants.onChange(restandAsks(whole, grants));
    // How every gate asks a person (guard/ask-person.ts): the needs and the turns are composed later, and read per call.
    const asks = askDepsOf(whole);
    const roles = fileRolesStore(join(workspace.root, rolesDocument.path), (id, reason) =>
        logger.warn(`roles: skipping unreadable card "${id}" (${reason}), the rest are unaffected`),
    );
    const secretsSlice = createSecretsSlice({
        workspace,
        authRoot,
        secretVault: capabilitiesParts.secretVault,
        asks,
        grants,
        // The same host the extension enumerators read, so a connector's hosts come from exactly the installed set.
        ...secretHostSources({ workspace, files: workspaceSlice.files, capabilities, config }, capabilitiesParts),
        ...principalsOfAuth(
            authSlice,
            orgPolicy,
            roles,
            () => whole().runnerParent.current !== undefined,
            (conversationId) => (conversationId === undefined ? undefined : whole().runnerParent.current?.principalChains?.get(conversationId)),
        ),
        conversationEntry: agents.entry,
        ...keyringReach(whole, config),
        logger,
    });
    const brokerSlice = composeBroker(whole, logger, {
        authRoot,
        asks,
        grants,
        host: { workspace, files: workspaceSlice.files, capabilities, config },
        credentialGate: secretsSlice.credentialGate,
        secretUses: secretsSlice.secretUses,
    });
    const extensionsSlice = createExtensionsSlice({
        config,
        logger,
        workspaceRoot: workspace.root,
        authRoot,
        served: { workspace, files: workspaceSlice.files, capabilities, config },
        declared: capabilitiesParts.manifestHost,
    });
    const extensionThreads = extensionsSlice.extensionBackend.processes;
    if (extensionThreads !== undefined) {
        processesSlice.serviceProcesses.hostOn(extensionThreads);
    }
    // Hoisted: the drift sweep and the command gate share the ledger the /environment route reads.
    const runtimeInstalls = fileRuntimeInstallsStore(join(workspace.root, runtimeInstallsDocument.path));
    // Hoisted: the CI fixer files into the same log and reads the same settings the routes do.
    const activity = openActivity(config.historyRoot, events);
    const sandboxSettings = fileSandboxSettingsStore(join(workspace.root, settingsDocument.path), orgPins.settingsPin, orgPins.warn);
    const audit = auditServiceOf(config.historyRoot, sandboxSettings, whole, logger);
    // Transcripts, session files and phrase search, and what a conversation's purge takes with it.
    const sessionsSlice = createSessionsSlice({
        historyRoot: config.historyRoot,
        workspaceRoot: workspace.root,
        logger,
        turnCheckpoints: conversationsParts.slice.turnCheckpoints,
        // The entries themselves: through the board's cards this built all eight thousand of them, for every listing of past
        // chats a search makes, on the daemon's one thread (2026-12-27).
        roster: () => agents.ids().flatMap((id) => agents.entry(id) ?? []),
        removeCodexRollout: codexRolloutRemover(authRoot),
        forget: (conversationId) => {
            void brokerSlice.sshAgent.forget(conversationId);
            // Its agent domain's /tmp and background job dirs (domain-anchor.ts).
            void forgetRunDir(config.historyRoot, conversationId, logger);
            void grants.forget(conversationId).catch((error: unknown) => logger.warn({ err: error, conversationId }, "grants: forgetting failed"));
        },
    });
    // A review's code-only counts outlive the process: a restart reopening every review tab reads them back.
    keepCodeCounts(statePath(workspace.root, ".intentic/local/cache/", "code-counts.db"));
    const bridged = createBridgedMembers({ config, workspace, heavyCommands: depsSlice.heavyCommands });
    const providersSlice = providersSliceOf(providers.shared, { historyRoot: config.historyRoot, conversations, whole, acpConnections });
    // Every leaf slice (bootstrap/slices/slice-registry.ts), each built over this core alone.
    const leaves = buildLeafSlices({
        ...authSlice,
        ...sessionsSlice.slice,
        ...workspaceSlice,
        ...processesSlice,
        ...depsSlice,
        ...conversationsParts.slice,
        ...capabilitiesParts.slice,
        ...secretsSlice,
        ...brokerSlice,
        ...extensionsSlice,
        ...providersSlice,
        ...bridged,
        config,
        logger,
        authRoot,
        guardrailsPins: orgPins.guardrails,
        databases,
        perf,
        // One tool table per connected peer, shared by every door: what a turn lists for a machine or a browser that is
        // asleep right now, and the reason a restart doesn't make one vanish from the next turn's tools.
        peerTools: filePeerTools(config.historyRoot, logger),
        whole,
    });
    const services: Services = {
        ...authSlice,
        ...sessionsSlice.slice,
        ...workspaceSlice,
        ...processesSlice,
        ...depsSlice,
        ...conversationsParts.slice,
        ...capabilitiesParts.slice,
        ...secretsSlice,
        ...brokerSlice,
        // Read by turns' credential resolution and the gateway route alike: a policy change holds from any runtime's next request.
        ...createPrivacySlice({
            authRoot,
            workspaceRoot: workspace.root,
            capabilities: () => capabilities.list(),
            speaker: async () => (await sandboxSettings.get()).voice.cloud?.provider,
            loopbackBase: () => `http://127.0.0.1:${config.sandbox.port}`,
            warn: (message, error) => logger.warn({ err: error }, message),
            pin: orgPins.privacyPin,
        }),
        ...extensionsSlice,
        ...createAutomationsSlice({
            workspaceRoot: workspace.root,
            historyRoot: config.historyRoot,
            logger,
            archived: (conversationId) => agents.entry(conversationId)?.archivedAt !== undefined,
        }),
        ...createCiSlice({ workspace, capabilities, config, logger }),
        ...createResourcesSlice({
            workspaceRoot: workspace.root,
            perf,
            owners: () => ({
                transcriptSearch: transcriptSearchMetrics(),
                saidIndex: sessionsSlice.saidIndexMetrics(),
                ...conversationsParts.metrics(),
            }),
        }),
        ...providersSlice,
        ...providers.areas,
        ...bridged,
        ...leaves,
        ...createDaemonMembers(logFiles.client, {
            ...authSlice,
            ...processesSlice,
            config,
            logger,
            workspace,
            capabilities,
            conversations,
            runtimeInstalls,
            scanPorts: bridged.scanPorts,
            deviceTunnels: leaves.deviceTunnels,
            manifestHost: capabilitiesParts.manifestHost,
            grants,
            orgPolicy,
            orgJoined,
            orgAsk: platformOrgAsk(config),
        }),
        browserRouters: createBrowserRouters(() => ({ ...whole(), turnNotice: turnNotice(conversations) })),
        pcDownloads,
        roles,
        grants,
        invariants,
        activity,
        audit,
        sandboxSettings,
        agentDomainPolicy,
        agentExecution: createAgentExecutionService(() => agentDomainPolicy.get()),
        runtimeInstalls,
        push,
        // A native install's notification passes the privacy shield on its way to Apple; read through `whole` since the
        // shield is composed in this same object. A tap opens this sandbox once its announce has named its platform row (push.ts).
        pushSender: createPacedSender({
            sender: createPushSender(push, logger, rosterReader(whole), (text) => whole().privacyShield.redactForDisplay(text), () => readPlatformRow(config.historyRoot)),
            agents,
            endings: { awaited: awaitedOf, standsMs: FINISHED_STANDS_MS },
            reach: push.reach,
            roster: rosterReader(whole),
            presence: { here: presentMembers, lastLooked, visits: editorVisits },
            failed: (error) => logger.warn({ err: error }, "push: telling somebody who is away failed"),
        }),
        events,
        newsDesk: openNewsDesk({
            agents,
            turns: (ended) => events.subscribe("turn.finished", ended),
            told: (news) =>
                pushNews({ agents, pushSender: whole().pushSender, roster: rosterReader(whole) }, news).catch((error: unknown) =>
                    logger.warn({ err: error, conversationId: news.card.id }, "news: telling the devices failed"),
                ),
            failed: (error) => logger.warn({ err: error }, "news: reading what the fleet has to tell failed"),
        }),
        reaper,
        // Each source reads the finished services per call; none runs before composing returns.
        environmentSources: environmentSourcesOf(whole),
        repoHooksOff: () => jailMayRun(whole()),
    };
    wireReactions(services);
    // Registration only; nothing runs until a boot phase drives a moment, so a test build carries it unpaid for.
    registerDaemonInvariants(invariants, {
        turnJournal: services.turnJournal,
        agents,
        conversations,
        agentWorktrees: services.agentWorktrees,
        remoteTurns: services.remoteTurns,
        ...accessRosterOf(services),
        roles,
        manifest: capabilitiesParts.manifest,
        connectors: capabilitiesParts.connectors,
        // The decorated store, since the exit checks read kind and a country code, never a credential.
        capabilities,
        hosts: services.hosts,
        hostHub: services.hostHub,
        runners: services.runners,
        runnerHub: services.runnerHub,
        webexts: services.webexts,
        webextHub: services.webextHub,
        phones: services.phones,
        phoneHub: services.phoneHub,
        cursorHooks: services.cursorHooks,
    });
    return services;
};

// What composing starts on its own clock (samplers, timers, children, a loopback listener) and how each stops: the one
// list main() registers with its shutdown and a suite runs when it is done with a composed daemon, so the two cannot
// keep different rosters. A member that starts something when it is built gains its stop here, beside its creation.
// `sessionsStay` is asked as it stops: whether what runs in terminals is left to the daemon after this one.
export const servicesTeardown = (services: Services, sessionsStay: () => boolean = () => false): readonly (() => unknown)[] => [
    () => services.newsDesk.stop(),
    () => services.pushSender.stop(),
    () => services.resources.stop(),
    () => services.perf.stop(),
    () => services.ciHooks.stop(),
    () => services.announcer.stop(),
    () => services.orgPolicy.stop(),
    // Each leaf slice's own stops, all synchronous (the org policy's poll, history's interval).
    ...leafTeardown(services),
    () => services.reach.stop(),
    () => (sessionsStay() ? undefined : services.processes.stopAll()),
    // Extension gateways and the backend host are direct children; stopped here or they outlive the daemon (the orphan
    // sweep is only a backstop).
    () => services.serviceProcesses.stopAll(),
    () => services.extensionBackend.stop(),
];

// What reacts to the turns' and the fleet's announcements, subscribed in this order: automations to workspace events and
// what a phone reports, the owner's devices to a turn that parks (one that ends is the news desk's), history to a main
// tree a turn changed; ahead of them, a person's computers and running turns to their access being taken back. Shared with
// the route harness, so a suite's turn reaches the same reactions.
export const wireReactions = (services: Services): void => {
    takeBackPaired(services);
    stopRevoked(services, STOP_WAIT_MS);
    automationsListen(services);
    services.events.subscribe("turn.awaiting", ({ conversationId, awaiting, requestId, insist }) =>
        notifyAwaiting(services, {
            conversationId,
            kind: awaiting,
            requestId,
            run: turnRunOf(services.conversations, conversationId),
            ...(insist === true ? { insist } : {}),
        }),
    );
    services.events.subscribe("run.started", (started) => mentionsOfRun(services, started));
    services.events.subscribe("tree.changed", ({ label }) =>
        services.history.snapshot("turn", label).catch((error: unknown) => services.logger.warn({ err: error }, "history: turn snapshot failed")),
    );
    // A turn ending is when what waited behind it goes, whoever queued it (turn-admission.ts).
    drainBehindTurns(services);
};
