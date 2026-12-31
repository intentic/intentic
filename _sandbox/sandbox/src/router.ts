import type { Router } from "@orpc/server";
import type { sandboxContract } from "@intentic/sandbox-contract";
import type { OrpcContext } from "./app-env.js";
import { createActivityRoutes } from "./activity/activity.routes.js";
import { createAlertsRoutes } from "./alerts/alerts.routes.js";
import { createBacklogsRoutes } from "./backlogs/backlogs.routes.js";
import { createFindingsRoutes } from "./extensions/problems/findings.routes.js";
import { createBlocksRoutes } from "./blocks/blocks.routes.js";
import { createAuditRoutes } from "./audit/audit.routes.js";
import { servedModelRoles } from "./capabilities/extension-inventory/declared-roles.js";
import { createAgentRoutes } from "./agent/routes/agent.routes.js";
import { createProvidersRoutes } from "./agent/routes/providers.routes.js";
import { createAgentsRoutes } from "./conversations/agents.routes.js";
import { createAttentionRoutes } from "./conversations/attention.routes.js";
import { createLongLivedRoutes } from "./conversations/long-lived/long-lived.routes.js";
import { runningJobsOf } from "./agent/tools/jobs/background-jobs.js";
import { reattributeHandedPorts } from "./agent/tools/jobs/handed-ports.js";
import { agentSessionName } from "@intentic/sandbox-contract/session-names";
import { createTranslatorRoutes } from "./agent/routes/translator.routes.js";
import { createAutomationsRoutes } from "./automations/automations.routes.js";
import { baseCheckoutsOf } from "./conversations/worktrees/bases/base-checkouts.js";
import { createBasesRoutes } from "./conversations/worktrees/bases/bases.routes.js";
import { probeDockerGpu } from "./hosts/gpu/docker-gpu-probe.js";
import { createCapabilitiesRoutes } from "./capabilities/capabilities.routes.js";
import { createRolesRoutes } from "./roles/roles.routes.js";
import { createBrowserToolsRoutes } from "./browser/window-tools.routes.js";
import { createOrgRoutes } from "./org/org.routes.js";
import { createCiRoutes } from "./ci/ci.routes.js";
import { createForgeRoutes } from "./forge/items/items.routes.js";
import { createComplianceRoutes } from "./compliance/compliance.routes.js";
import { createDiffRoutes } from "./git/changes/diff-derived.js";
import type { Services } from "./composition.js";
import { join } from "node:path";
import { createApprovalsRoutes } from "./approvals/approvals.routes.js";
import { createExtensionsRoutes } from "./extensions/extensions.routes.js";
import { createEndpointsRoutes } from "./endpoints/endpoints.routes.js";
import { createMembersRoutes } from "./auth/members/members.routes.js";
import { createEnvironmentRoutes } from "./environment/environment.routes.js";
import { createBundlesRoutes } from "./portability/bundle.routes.js";
import { createDefinitionRoutes } from "./definition/definition.routes.js";
import { createCopiesRoutes } from "./copies/copies.routes.js";
import { createArrivalsRoutes } from "./portability/arrival.routes.js";
import { createSpeechRoutes } from "./speech/speech.routes.js";
import { createControlTokensRoutes } from "./auth/tokens/control-tokens.routes.js";
import { createPasskeysRoutes } from "./auth/passkeys/passkeys.routes.js";
import { createSignInRoutes } from "./auth/access.routes.js";
import { createPeersRoutes } from "./peers/peers.routes.js";
import { createPhoneRulesRoutes } from "./phones/rules/phone-rules.routes.js";
import { createDesktopSyncRoutes } from "./hosts/desktop-sync.routes.js";
import { askerDepsOf } from "./s2s/s2s-wiring.js";
import { createIdentityRoutes } from "./s2s/identity/identity.routes.js";
import { createDirectoryRoutes } from "./s2s/directory/directory.routes.js";
import { createContactsRoutes } from "./s2s/contacts/contacts.routes.js";
import { contactTasksOf } from "./links/contacts/contact-tasks.routes.js";
import { createLiveRoutes, liveDepsOf } from "./s2s/live/live.routes.js";
import { createMessagesRoutes, messagesDepsOf } from "./s2s/messages/messages.routes.js";
import { createAccountRoutes } from "./account-routing/account-send.routes.js";
import { createEnginesRoutes } from "./engines/engines.routes.js";
import { createGitRoutes } from "./git/git.routes.js";
import { createGuardrailsRoutes } from "./guardrails/guardrails.routes.js";
import { createManageRoutes } from "./manage/manage.routes.js";
import { createDeviceBatchRoutes } from "./hosts/batches/device-batches.routes.js";
import { createDeviceSystemRoutes } from "./hosts/devices.routes.js";
import { createSandboxBackupsRoutes } from "./sandboxes/sandbox-backups.routes.js";
import { createSandboxMovesRoutes } from "./sandboxes/sandbox-moves.routes.js";
import { createSecondHostRoutes } from "./sandboxes/second-host.routes.js";
import { createRemoteRoutes } from "./hosts/remote/remote.routes.js";
import { createAudioRoutes } from "./hosts/audio/audio-sessions.routes.js";
import { createCameraRoutes } from "./hosts/camera/camera-sessions.routes.js";
import { createComputerFilesRoutes } from "./hosts/files/computer-files.routes.js";
import { createRunnerViewsRoutes } from "./runners/live/runner-views.routes.js";
import { createBrowsingSystemRoutes } from "./browser/history/browsing.routes.js";
import { createBookmarksRoutes } from "./browser/bookmarks/bookmarks.routes.js";
import { createAccountsRoutes } from "./agent/routes/accounts.routes.js";
import { createHistoryRoutes } from "./history/history.routes.js";
import { createLogsRoutes } from "./logs/logs.routes.js";
import { createLoopsRoutes } from "./loops/loops.routes.js";
import { createWorkflowsRoutes } from "./workflows/workflows.routes.js";
import { createPanelsRoutes } from "./panels/panels.routes.js";
import { createRunsRoutes } from "./hosts/runs/runs.routes.js";
import { createNativeAppsRoutes } from "./native-apps/native-apps.routes.js";
import { createPortsRoutes } from "./ports/ports.routes.js";
import { createBridgeHeads } from "./git/remote/bridge-heads.js";
import { createPublicRoutes } from "./public/public.routes.js";
import { createPagesRoutes } from "./agent/pages/pages.routes.js";
import { createNetdiskRoutes } from "./netdisk/netdisk.routes.js";
import { createAppStateRoutes } from "./app-state/app-state.routes.js";
import { createPushRoutes } from "./push/push.routes.js";
import { createDownloadsListRoutes } from "./sends/downloads.routes.js";
import { createFilingRoutes } from "./filing/filing.routes.js";
import { createSendsRoutes } from "./sends/sends.routes.js";
import { createSecretsRoutes } from "./secrets/secrets.routes.js";
import { createStackGrantsRoutes } from "./secrets/stack-grants/stack-grants.routes.js";
import { createNeedsRoutes } from "./needs/needs.routes.js";
import { unapproveExtension } from "./extensions/extension-removal.js";
import { revokeHookSet } from "./guard/hooks/hook-approvals.js";
import { provenanceOf, visibleTo } from "./auth/fleet-scope.js";
import { holdsRightBearer, isMaintainerBearer } from "./auth/owner-gates.js";
import { providerSecretEntries } from "./agent/providers/provider-registry.js";
import { createSessionsRoutes } from "./sessions/sessions.routes.js";
import { createPrivacyRoutes } from "./privacy/privacy.routes.js";
import { createSafetyRoutes } from "./safety/safety.routes.js";
import { createSettingsRoutes } from "./settings/settings.routes.js";
import { createSealRoutes } from "./conversations/seal/seal.routes.js";
import { placePeopleShells } from "./agent/run/placement/jail-placement.js";
import { createShareRoutes } from "./share-links/share.routes.js";
import { platformKeeper } from "./share-links/share-links-platform.js";
import { createShareLinksRoutes } from "./share-links/share-links.routes.js";
import { createShareLinksService } from "./share-links/share-links-service.js";
import { takeSnapshot } from "./share-links/share-links-snapshot.js";
import { oldPages } from "./share-links/share-old-pages.js";
import { createNotesRoutes } from "./notes/notes.routes.js";
import { createSkillsRoutes } from "./settings/skills.routes.js";
import { profileTraits } from "./system/boot/profile.js";
import { createStorageRoutes } from "./system/resources/storage/storage.routes.js";
import { createDockerStorage } from "./capabilities/handlers/docker-storage.js";
import { type BuildOutputReaper, createBuildOutputReaper } from "./conversations/registry/build-output-sweep/build-output-reaper.js";
import { CheckoutBusy, releaseCheckout } from "./conversations/registry/archive.js";
import { checkoutStanding } from "./conversations/registry/checkout-standing.js";
import { LeftoverRefused, trashLeftover } from "./conversations/worktrees/orphan-checkouts.js";
import { type CheckoutActions, CheckoutActionRefused } from "./system/resources/storage/checkout-usage.js";
import { isBuildOutputPath } from "./conversations/worktrees/build-outputs/build-outputs.js";
import { createNeedsYouRoutes } from "./system/needs-you/needs-you.routes.js";
import { createSystemRoutes } from "./system/system.routes.js";
import { createUndertakingsRoutes } from "./undertakings/undertakings.routes.js";
import { createReachRoutes } from "./secrets/reach/reach.routes.js";
import { createReclaimRoutes } from "./hosts/reclaim/reclaim.routes.js";
import { createUsageRoutes } from "./usage/usage.routes.js";
import { createExitRoutes } from "./exit/exit.routes.js";
import { createVpnRoutes } from "./vpn/vpn.routes.js";
import { createOffloadRoutes } from "./offload/offload.routes.js";
import { createAccessProfilesRoutes } from "./access/access-profiles.routes.js";
import { createServicesRoutes } from "./access/services.routes.js";
import { createAgentContinueRoutes } from "./agent/routes/agent-continue.routes.js";
import { createAgentPickRoutes } from "./agent/routes/agent-pick.routes.js";
import { createAgentQueueRoutes } from "./agent/routes/agent-queue.routes.js";
import { createWorkspaceRoutes } from "./workspace/workspace.routes.js";
import { createWorkspaceTicketRoutes } from "./workspace/workspace-tickets.routes.js";
import { createWorkspaceFollowRoutes } from "./workspace/workspace-follow.routes.js";
import { createWorkspaceMediaRoutes } from "./workspace/workspace-media.routes.js";
import { createWorkspaceSearchRoutes } from "./workspace/workspace-search.routes.js";
import { pruneStore } from "./workspace/watch/state-janitor.js";
import { createHubRoutes } from "./hub/hub.routes.js";

// The implemented oRPC router, the per-domain route factories assembled into the sandboxContract shape. The
// OpenAPIHandler in app.ts serves it. Typed by the contract it implements rather than inferred: the inferred type
// outgrew what the compiler will write into a declaration file (TS7056), and naming the contract also checks here that
// every procedure it declares is served.
export type SandboxRouter = Router<typeof sandboxContract, OrpcContext>;


// The Storage card's presses run over a reaper of their own (a press ignores what earlier passes remember anyway).
const storageReaper = (services: Services): BuildOutputReaper =>
    createBuildOutputReaper({
        archive: services,
        worktreesRoot: join(services.config.historyRoot, "worktrees"),
        runningJobs: (id) => runningJobsOf(services.conversations, id).length,
    });

// What the Storage card needs of build output in checkouts: how its scan recognises a folder as one, whether a clean may
// take it now, and the clean itself.
const storageBuildOutputs = (reaper: BuildOutputReaper) => ({
    detect: isBuildOutputPath,
    reapable: (path: string) => reaper.reapable(path, Date.now()),
    reap: async () => {
        const swept = await reaper.reapAll(Date.now());
        return { removed: swept.reduce((total, one) => total + one.removed.length, 0), failed: 0 };
    },
});

// The Storage card's per-conversation rows and presses (system/resources/storage/checkout-usage.ts). A refusal from the
// conversation's state, on either side of the subsystem line, becomes the route's conflict.
const storageCheckouts = (services: Services, reaper: BuildOutputReaper): CheckoutActions => {
    const runningJobs = (id: string) => runningJobsOf(services.conversations, id).length;
    const leftovers = {
        historyRoot: services.config.historyRoot,
        worktreesRoot: join(services.config.historyRoot, "worktrees"),
        registry: services.agents,
        owners: services.conversationUnits.owners,
        logger: services.logger,
    };
    const refused = async <T>(press: () => Promise<T>): Promise<T> => {
        try {
            return await press();
        } catch (error) {
            throw error instanceof CheckoutBusy || error instanceof LeftoverRefused ? new CheckoutActionRefused(error.message) : error;
        }
    };
    return {
        factsOf: (id) => checkoutStanding({ archive: services, runningJobs, leftovers }, id),
        clean: (id) => refused(async () => ({ id, removed: [...(await reaper.reapOne(id)).removed] })),
        release: (id) => refused(() => releaseCheckout(services, runningJobs, id)),
        trash: (id) => refused(() => trashLeftover(leftovers, id)),
    };
};

// One reaper for both, made once per router.
const storageRoutes = (services: Services) => {
    const reaper = storageReaper(services);
    return createStorageRoutes(
        services,
        (storeDir) => pruneStore(storeDir, services.logger),
        storageBuildOutputs(reaper),
        storageCheckouts(services, reaper),
        createDockerStorage({ processes: services.processes, logger: services.logger }),
        // The container's own; where the daemon runs on somebody's machine, /tmp is theirs and nothing here sizes it.
        profileTraits(services.config).convergeHome ? "/tmp" : undefined,
    );
};

// What reaches into the owner's computers: a network disk through one (netdisk/), a person's remote screen and
// terminals on one (hosts/remote/), what this sandbox hears and sees of them (hosts/audio/, hosts/camera/), moving
// a sandbox from one to another (sandboxes/editor-move.ts), and one verb over several of the sandboxes on one
// (hosts/batches/). Beside them, the snapshots of the owner's apps that run here, taken before agent turns, and their
// restore (app-state/).
const computerRoutes = (services: Services) => ({
    appState: createAppStateRoutes(services),
    deviceBatches: createDeviceBatchRoutes(services),
    sandboxMoves: createSandboxMovesRoutes(services),
    secondHost: createSecondHostRoutes(services),
    sandboxBackups: createSandboxBackupsRoutes(services),
    netdisk: createNetdiskRoutes(services),
    remote: createRemoteRoutes(services),
    audio: createAudioRoutes(services),
    camera: createCameraRoutes(services),
    computerFiles: createComputerFilesRoutes(services),
});

const systemRoutes = (services: Services) => ({
    ...createSystemRoutes(services),
    ...createReachRoutes(services),
    ...createDeviceSystemRoutes(services),
    ...createBrowsingSystemRoutes(services),
    ...storageRoutes(services),
    ...createReclaimRoutes(services),
});

// What leaves the sandbox for others to open: the outbox (`public`), and a file, folder or conversation copied, encrypted,
// behind a link of its own (`shareLinks`, and `share` for editors that know a conversation's as a page).
const sharingRoutes = (services: Services) => {
    const links = createShareLinksService({
        store: services.shareLinks,
        keepers: { platform: platformKeeper(services.config), sandbox: services.shareCopies },
        snapshot: (source, title, now) => takeSnapshot({ ...services, workspaceRoot: services.workspace.root }, source, title, now),
        pages: oldPages(services.config.historyRoot, services.workspace.root),
    });
    return { public: createPublicRoutes(services), share: createShareRoutes(services, links), shareLinks: createShareLinksRoutes(services, links) };
};

// A server an agent left running for the person is named on its port's row by its job.
// Every other agent's port by its conversation, from its jobs or its shell's tmux session (agent/tools/jobs/port-owners.ts).
const portsRoutes = (services: Services) =>
    createPortsRoutes({
        ...services,
        bridgeHeads: createBridgeHeads(services.config.historyRoot),
        claimsOf: (listeners) => {
            // Build the tmux session -> conversation map lazily on first lookup: most /ports polls have no agent-session
            // listeners at all, avoiding a scan of all live + archived conversation ids on every poll.
            let sessions: Map<string, string | undefined> | undefined;
            const lookup = (session: string): string | undefined => {
                if (sessions === undefined) {
                    sessions = new Map<string, string | undefined>();
                    for (const id of services.agents.ids()) {
                        const sid = services.conversations.sessionIdOf(id);
                        const name = sid === undefined ? undefined : agentSessionName(sid);
                        if (name !== undefined) {
                            sessions.set(name, sessions.has(name) ? undefined : id);
                        }
                    }
                }
                return sessions.get(session);
            };
            return reattributeHandedPorts(services, listeners, lookup);
        },
    });

// Who this sandbox is to the others, and what it keeps of them: its identity, the directory, its contacts and their
// messages (s2s/), and the owner's own other sandboxes its account reaches (account-routing/).
const otherSandboxesRoutes = (services: Services) => {
    const askers = askerDepsOf(services);
    return {
        identity: createIdentityRoutes(services),
        directory: createDirectoryRoutes(services, askers),
        contacts: createContactsRoutes(services, askers, contactTasksOf(services)),
        liveCalls: createLiveRoutes(services, liveDepsOf(services)),
        messages: createMessagesRoutes(services, messagesDepsOf(services)),
        account: createAccountRoutes(services),
    };
};

// What this sandbox is made of, and carrying it elsewhere: which version of each agent engine runs here (engines/), the
// image it is built from, its definition, the bundles that leave and arrive (portability/), and what is copied from another
// of the owner's sandboxes (copies/).
const compositionRoutes = (services: Services) => ({
    engines: createEnginesRoutes(services),
    environment: createEnvironmentRoutes(services),
    bundles: createBundlesRoutes(services),
    definition: createDefinitionRoutes(services),
    arrivals: createArrivalsRoutes(services),
    copies: createCopiesRoutes(services),
});

// The computers, browsers, phones and runners paired with this sandbox (peers/), desktop sync to them, and what each phone
// is held to and reported.
const pairedRoutes = (services: Services) => ({
    peers: createPeersRoutes(services),
    phoneRules: createPhoneRulesRoutes(services),
    desktopSync: createDesktopSyncRoutes(services),
});

// A need is as visible as the conversation that raised it.
const needsRoutes = (services: Services) =>
    createNeedsRoutes({
        needs: services.needs,
        keepSecret: services.secretAnswer,
        grants: {
            grants: services.grants,
            revokeHookSet: (digest) => revokeHookSet(services.config.historyRoot, digest),
            revokeExtension: (id) => unapproveExtension(services, id),
        },
        visible: (caller, conversationId) => {
            const entry = services.agents.entry(conversationId);
            return entry === undefined || visibleTo(caller, provenanceOf(entry));
        },
        maintains: (headers) => isMaintainerBearer(services, headers),
        keepsSecrets: (headers) => holdsRightBearer(services, headers, "secrets"),
    });

// `router` is what this answers, for the one route read off the others (system/needs-you/needs-you.routes.ts).
const proceduresOf = (services: Services, router: () => SandboxRouter): SandboxRouter => ({
    accessProfiles: createAccessProfilesRoutes(services),
    accounts: createAccountsRoutes(services),
    activity: createActivityRoutes(services),
    audit: createAuditRoutes(services),
    agent: { ...createAgentRoutes(services), ...createAgentContinueRoutes(services), ...createAgentPickRoutes(services), ...createAgentQueueRoutes(services) },
    agents: { ...createAgentsRoutes(services), ...createAttentionRoutes(services), ...createLongLivedRoutes(services) },
    automations: createAutomationsRoutes(services),
    // A read-only checkout of where a conversation's work started, for the `base` command's before-and-after.
    bases: createBasesRoutes(baseCheckoutsOf(services)),
    bookmarks: createBookmarksRoutes(services),
    browser: createBrowserToolsRoutes(services),
    capabilities: createCapabilitiesRoutes(services, probeDockerGpu),
    ci: createCiRoutes(services),
    compliance: createComplianceRoutes(services),
    diff: createDiffRoutes(services),
    approvals: createApprovalsRoutes(services),
    extensions: createExtensionsRoutes(services),
    forge: createForgeRoutes(services),
    roles: createRolesRoutes(services, () => servedModelRoles(services)),
    // A person's live view of the runner a conversation runs on (runners/live/).
    runners: createRunnerViewsRoutes(services),
    services: createServicesRoutes(services),
    org: createOrgRoutes(services),
    privacy: createPrivacyRoutes(services),
    safety: createSafetyRoutes(services),
    sessions: createSessionsRoutes(services),
    settings: createSettingsRoutes(services),
    // People's shells follow a change to who reads what at once (agent/run/placement/jail-placement.ts).
    seal: createSealRoutes(services, () => {
        void placePeopleShells(services).catch((error) => services.logger.warn({ err: error }, "seal: people's shells could not be placed"));
    }),
    ...sharingRoutes(services),
    // Connections kept on the owner's computer, saved from here and taken in (hub/).
    hub: createHubRoutes(services),
    notes: createNotesRoutes(services),
    skills: createSkillsRoutes(services),
    stackGrants: createStackGrantsRoutes(services),
    endpoints: createEndpointsRoutes(services),
    ...compositionRoutes(services),
    members: createMembersRoutes(services),
    speech: createSpeechRoutes(services),
    controlTokens: createControlTokensRoutes(services),
    passkeys: createPasskeysRoutes(services),
    signIn: createSignInRoutes(services),
    ...pairedRoutes(services),
    ...otherSandboxesRoutes(services),
    git: createGitRoutes(services),
    // What the sandbox stops for: the posture, and the owner's answers per use case and per item.
    guardrails: createGuardrailsRoutes(services),
    manage: createManageRoutes(services),
    history: createHistoryRoutes(services),
    workspace: {
        ...createWorkspaceRoutes(services),
        ...createWorkspaceSearchRoutes(services),
        ...createWorkspaceTicketRoutes(services),
        ...createWorkspaceMediaRoutes(services),
        ...createWorkspaceFollowRoutes(services),
    },
    logs: createLogsRoutes(services),
    loops: createLoopsRoutes(services),
    workflows: createWorkflowsRoutes(services),
    // What an MCP server's app drawn in a chat asks of its own server (agent/pages/mcp-apps.ts).
    pages: createPagesRoutes(services),
    panels: createPanelsRoutes(services),
    ports: portsRoutes(services),
    // A repository's programs run on the owner's own computers: its declared targets, and the button that runs one.
    runs: createRunsRoutes(services),
    providers: createProvidersRoutes(services),
    push: createPushRoutes(services),
    translator: createTranslatorRoutes(services),
    undertakings: createUndertakingsRoutes(services),
    alerts: createAlertsRoutes(services),
    backlogs: createBacklogsRoutes(services),
    blocks: createBlocksRoutes(services),
    findings: createFindingsRoutes(services),
    secrets: createSecretsRoutes(services, () => providerSecretEntries(services)),
    nativeApps: createNativeAppsRoutes(services),
    // Files that arrived here, and files the person sends elsewhere (sends/).
    downloads: { ...createDownloadsListRoutes(services), ...createFilingRoutes(services) },
    sends: createSendsRoutes(services),
    needs: needsRoutes(services),
    // Device, browsing and storage procedures live beside what they act on; merged here so no subsystem imports another.
    system: { ...systemRoutes(services), ...createNeedsYouRoutes(services, router) },
    usage: createUsageRoutes(services),
    vpn: createVpnRoutes(services),
    offload: createOffloadRoutes(services),
    exit: createExitRoutes(services),
    ...computerRoutes(services),
});

export const createRouter = (services: Services): SandboxRouter => {
    const router: SandboxRouter = proceduresOf(services, () => router);
    return router;
};
