import { getEventIteratorSchemaDetails, isContractProcedure } from "@orpc/contract";
import type { z } from "zod";
import { RAW_JSON_ROUTES } from "./protocol/raw/raw-json-routes.js";
import { RAW_ROUTE_LIST } from "./protocol/raw/raw-routes.js";
import { type ContractRoute,contractRoutes,rawRouteFingerprintsOf,requestPathFor,routeAddress,routeForProcedure,routeNameForRequest,routePrintsOf,type RoutePrints,routeShapes,routeSurfaceOf,type RouteSurface,servedRoute } from "./protocol/routes.js";
import { accessProfilesContract } from "./contracts/access-profiles.contract.js";
import { accountContract } from "./contracts/account.contract.js";
import { accountsContract } from "./contracts/accounts.contract.js";
import { activityContract } from "./contracts/activity.contract.js";
import { agentContract } from "./contracts/agent.contract.js";
import { agentsContract } from "./contracts/agents.contract.js";
import { alertsContract } from "./contracts/alerts.contract.js";
import { appStateContract } from "./contracts/app-state.contract.js";
import { approvalsContract } from "./contracts/approvals.contract.js";
import { arrivalsContract } from "./contracts/arrivals.contract.js";
import { audioContract } from "./contracts/audio.contract.js";
import { auditContract } from "./contracts/audit.contract.js";
import { automationsContract } from "./contracts/automations.contract.js";
import { basesContract } from "./contracts/bases.contract.js";
import { backlogsContract } from "./contracts/backlogs.contract.js";
import { blocksContract } from "./contracts/blocks.contract.js";
import { bookmarksContract } from "./contracts/bookmarks.contract.js";
import { browserContract } from "./contracts/browser.contract.js";
import { bundlesContract } from "./contracts/bundles.contract.js";
import { cameraContract } from "./contracts/camera.contract.js";
import { capabilitiesContract } from "./contracts/capabilities.contract.js";
import { ciContract } from "./contracts/ci.contract.js";
import { complianceContract } from "./contracts/compliance.contract.js";
import { computerFilesContract } from "./contracts/computer-files.contract.js";
import { contactsContract } from "./contracts/contacts.contract.js";
import { controlTokensContract } from "./contracts/control-tokens.contract.js";
import { copiesContract } from "./contracts/copies.contract.js";
import { definitionContract } from "./contracts/definition.contract.js";
import { desktopSyncContract } from "./contracts/desktop-sync.contract.js";
import { deviceBatchesContract } from "./contracts/device-batches.contract.js";
import { diffContract } from "./contracts/diff.contract.js";
import { directoryContract } from "./contracts/directory.contract.js";
import { downloadsContract } from "./contracts/downloads.contract.js";
import { endpointsContract } from "./contracts/endpoints.contract.js";
import { enginesContract } from "./contracts/engines.contract.js";
import { environmentContract } from "./contracts/environment.contract.js";
import { exitContract } from "./contracts/exit.contract.js";
import { extensionsContract } from "./contracts/extensions.contract.js";
import { findingsContract } from "./contracts/findings.contract.js";
import { forgeContract } from "./contracts/forge.contract.js";
import { gitContract } from "./contracts/git.contract.js";
import { guardrailsContract } from "./contracts/guardrails.contract.js";
import { historyContract } from "./contracts/history.contract.js";
import { hubContract } from "./contracts/hub.contract.js";
import { identityContract } from "./contracts/identity.contract.js";
import { liveCallsContract } from "./contracts/live-calls.contract.js";
import { logsContract } from "./contracts/logs.contract.js";
import { loopsContract } from "./contracts/loops.contract.js";
import { manageContract } from "./contracts/manage.contract.js";
import { membersContract } from "./contracts/members.contract.js";
import { messagesContract } from "./contracts/messages.contract.js";
import { nativeAppsContract } from "./contracts/native-apps.contract.js";
import { needsContract } from "./contracts/needs.contract.js";
import { netdiskContract } from "./contracts/netdisk.contract.js";
import { notesContract } from "./contracts/notes.contract.js";
import { offloadContract } from "./contracts/offload.contract.js";
import { orgContract } from "./contracts/org.contract.js";
import { pagesContract } from "./contracts/pages.contract.js";
import { panelsContract } from "./contracts/panels.contract.js";
import { passkeysContract } from "./contracts/passkeys.contract.js";
import { peersContract } from "./contracts/peers.contract.js";
import { phoneRulesContract } from "./contracts/phone-rules.contract.js";
import { portsContract } from "./contracts/ports.contract.js";
import { privacyContract } from "./contracts/privacy.contract.js";
import { providersContract } from "./contracts/providers.contract.js";
import { publicContract } from "./contracts/public.contract.js";
import { pushContract } from "./contracts/push.contract.js";
import { remoteContract } from "./contracts/remote.contract.js";
import { rolesContract } from "./contracts/roles.contract.js";
import { runnersContract } from "./contracts/runners.contract.js";
import { runsContract } from "./contracts/runs.contract.js";
import { safetyContract } from "./contracts/safety.contract.js";
import { sandboxBackupsContract } from "./contracts/sandbox-backups.contract.js";
import { sandboxMovesContract } from "./contracts/sandbox-moves.contract.js";
import { secondHostContract } from "./contracts/second-host.contract.js";
import { sealContract } from "./contracts/seal.contract.js";
import { secretsContract } from "./contracts/secrets.contract.js";
import { servicesContract } from "./contracts/services.contract.js";
import { sendsContract } from "./contracts/sends.contract.js";
import { sessionsContract } from "./contracts/sessions.contract.js";
import { settingsContract } from "./contracts/settings.contract.js";
import { shareContract } from "./contracts/share.contract.js";
import { shareLinksContract } from "./contracts/share-links.contract.js";
import { signInContract } from "./contracts/sign-in.contract.js";
import { skillsContract } from "./contracts/skills.contract.js";
import { speechContract } from "./contracts/speech.contract.js";
import { stackGrantsContract } from "./contracts/stack-grants.contract.js";
import { systemContract } from "./contracts/system.contract.js";
import { translatorContract } from "./contracts/translator.contract.js";
import { undertakingsContract } from "./contracts/undertakings.contract.js";
import { usageContract } from "./contracts/usage.contract.js";
import { vpnContract } from "./contracts/vpn.contract.js";
import { workflowsContract } from "./contracts/workflows.contract.js";
import { workspaceContract } from "./contracts/workspace.contract.js";

// The container's directory layout, re-exported since extensions can't import @intentic/constants directly.
export { HISTORY_ROOT, HOST_STATE_ROOT, STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";

// The aggregated contract; implemented server-side by per-domain route factories, consumed by the browser's typed oRPC
// client. Mounted at the sandbox root, alongside plain Hono routes like /health and /workspace/raw.
export const sandboxContract: {
    accessProfiles: typeof accessProfilesContract;
    account: typeof accountContract;
    accounts: typeof accountsContract;
    activity: typeof activityContract;
    agent: typeof agentContract;
    agents: typeof agentsContract;
    alerts: typeof alertsContract;
    appState: typeof appStateContract;
    approvals: typeof approvalsContract;
    arrivals: typeof arrivalsContract;
    audio: typeof audioContract;
    audit: typeof auditContract;
    automations: typeof automationsContract;
    bases: typeof basesContract;
    backlogs: typeof backlogsContract;
    blocks: typeof blocksContract;
    bookmarks: typeof bookmarksContract;
    browser: typeof browserContract;
    bundles: typeof bundlesContract;
    camera: typeof cameraContract;
    capabilities: typeof capabilitiesContract;
    ci: typeof ciContract;
    compliance: typeof complianceContract;
    computerFiles: typeof computerFilesContract;
    contacts: typeof contactsContract;
    controlTokens: typeof controlTokensContract;
    copies: typeof copiesContract;
    definition: typeof definitionContract;
    desktopSync: typeof desktopSyncContract;
    deviceBatches: typeof deviceBatchesContract;
    diff: typeof diffContract;
    directory: typeof directoryContract;
    downloads: typeof downloadsContract;
    endpoints: typeof endpointsContract;
    engines: typeof enginesContract;
    environment: typeof environmentContract;
    exit: typeof exitContract;
    extensions: typeof extensionsContract;
    findings: typeof findingsContract;
    forge: typeof forgeContract;
    git: typeof gitContract;
    guardrails: typeof guardrailsContract;
    history: typeof historyContract;
    hub: typeof hubContract;
    identity: typeof identityContract;
    liveCalls: typeof liveCallsContract;
    logs: typeof logsContract;
    loops: typeof loopsContract;
    manage: typeof manageContract;
    members: typeof membersContract;
    messages: typeof messagesContract;
    nativeApps: typeof nativeAppsContract;
    needs: typeof needsContract;
    netdisk: typeof netdiskContract;
    notes: typeof notesContract;
    offload: typeof offloadContract;
    org: typeof orgContract;
    pages: typeof pagesContract;
    panels: typeof panelsContract;
    passkeys: typeof passkeysContract;
    peers: typeof peersContract;
    phoneRules: typeof phoneRulesContract;
    ports: typeof portsContract;
    privacy: typeof privacyContract;
    providers: typeof providersContract;
    public: typeof publicContract;
    push: typeof pushContract;
    remote: typeof remoteContract;
    roles: typeof rolesContract;
    runners: typeof runnersContract;
    runs: typeof runsContract;
    safety: typeof safetyContract;
    sandboxBackups: typeof sandboxBackupsContract;
    sandboxMoves: typeof sandboxMovesContract;
    secondHost: typeof secondHostContract;
    seal: typeof sealContract;
    secrets: typeof secretsContract;
    services: typeof servicesContract;
    sends: typeof sendsContract;
    sessions: typeof sessionsContract;
    settings: typeof settingsContract;
    share: typeof shareContract;
    shareLinks: typeof shareLinksContract;
    signIn: typeof signInContract;
    skills: typeof skillsContract;
    speech: typeof speechContract;
    stackGrants: typeof stackGrantsContract;
    system: typeof systemContract;
    translator: typeof translatorContract;
    undertakings: typeof undertakingsContract;
    usage: typeof usageContract;
    vpn: typeof vpnContract;
    workflows: typeof workflowsContract;
    workspace: typeof workspaceContract;
} = {
    accessProfiles: accessProfilesContract,
    account: accountContract,
    accounts: accountsContract,
    activity: activityContract,
    agent: agentContract,
    agents: agentsContract,
    alerts: alertsContract,
    appState: appStateContract,
    approvals: approvalsContract,
    arrivals: arrivalsContract,
    audio: audioContract,
    audit: auditContract,
    automations: automationsContract,
    bases: basesContract,
    backlogs: backlogsContract,
    blocks: blocksContract,
    bookmarks: bookmarksContract,
    browser: browserContract,
    bundles: bundlesContract,
    camera: cameraContract,
    capabilities: capabilitiesContract,
    ci: ciContract,
    compliance: complianceContract,
    computerFiles: computerFilesContract,
    contacts: contactsContract,
    controlTokens: controlTokensContract,
    copies: copiesContract,
    definition: definitionContract,
    desktopSync: desktopSyncContract,
    deviceBatches: deviceBatchesContract,
    diff: diffContract,
    directory: directoryContract,
    downloads: downloadsContract,
    endpoints: endpointsContract,
    engines: enginesContract,
    environment: environmentContract,
    exit: exitContract,
    extensions: extensionsContract,
    findings: findingsContract,
    forge: forgeContract,
    git: gitContract,
    guardrails: guardrailsContract,
    history: historyContract,
    hub: hubContract,
    identity: identityContract,
    liveCalls: liveCallsContract,
    logs: logsContract,
    loops: loopsContract,
    manage: manageContract,
    members: membersContract,
    messages: messagesContract,
    nativeApps: nativeAppsContract,
    needs: needsContract,
    netdisk: netdiskContract,
    notes: notesContract,
    offload: offloadContract,
    org: orgContract,
    pages: pagesContract,
    panels: panelsContract,
    passkeys: passkeysContract,
    peers: peersContract,
    phoneRules: phoneRulesContract,
    ports: portsContract,
    privacy: privacyContract,
    providers: providersContract,
    public: publicContract,
    push: pushContract,
    remote: remoteContract,
    roles: rolesContract,
    runners: runnersContract,
    runs: runsContract,
    safety: safetyContract,
    sandboxBackups: sandboxBackupsContract,
    sandboxMoves: sandboxMovesContract,
    secondHost: secondHostContract,
    seal: sealContract,
    secrets: secretsContract,
    services: servicesContract,
    sends: sendsContract,
    sessions: sessionsContract,
    settings: settingsContract,
    share: shareContract,
    shareLinks: shareLinksContract,
    signIn: signInContract,
    skills: skillsContract,
    speech: speechContract,
    stackGrants: stackGrantsContract,
    system: systemContract,
    translator: translatorContract,
    undertakings: undertakingsContract,
    usage: usageContract,
    vpn: vpnContract,
    workflows: workflowsContract,
    workspace: workspaceContract,
};

// Every route in this build, and the names advertised on the hello frame; bound here, not in routes.ts, to avoid a
// load-time cycle back through this file.
export const SANDBOX_ROUTES: readonly ContractRoute[] = contractRoutes(sandboxContract);
export const SANDBOX_ROUTE_NAMES: readonly string[] = SANDBOX_ROUTES.map((route) => route.name);

// Each route's shape, for the failure names alone can't describe: a route both builds have, but whose payload only one
// expects. Computed on the first ask and kept, since it's too expensive to repeat per connection — and too expensive to
// pay at load: turning every route's schemas into JSON Schema was a third of a second of a phone's startup at 4× CPU
// throttle, for a comparison a browser only makes when it has a disagreement to explain (the version card). The daemon
// asks on its first hello.
let fingerprints: Readonly<Record<string, string>> | undefined;
export const sandboxRouteFingerprints = (): Readonly<Record<string, string>> => (fingerprints ??= routeShapes(sandboxContract));

// The hand-written routes beside the procedures, each named by its address.
export const RAW_ROUTE_NAMES: readonly string[] = RAW_ROUTE_LIST.map((route) => route.name);

// Every address this build answers, `METHOD /path`, a procedure's as well as a hand-written route's: the hello's
// `rawRoutes`. An address outlives the name a route goes by, so a hand-written route that became a procedure is still
// found by an app or a phone that knows it by its address, and a procedure by an app whose daemon served that address by
// hand. On a field of its own rather than mixed into `routes`: a browser older than this build reads an unknown name
// there as evidence that IT is the stale side. Absent, as from every daemon before the field, means no evidence, the
// same "assume it answers" an unknown route surface gets.
export const ROUTE_ADDRESSES: readonly string[] = [...RAW_ROUTE_NAMES, ...SANDBOX_ROUTES.map(routeAddress)];

// Each raw JSON route's shape, memoised like the procedures' for the same reason: the walk turns every schema into JSON
// Schema, which is startup time a browser should only spend when it has a disagreement to explain. The routes that
// carry no schemas at all (a WebSocket upgrade, a byte stream) are named above but fingerprinted nowhere, and an
// unfingerprinted route is compared on nothing.
let rawFingerprints: Readonly<Record<string, string>> | undefined;
export const rawRouteFingerprints = (): Readonly<Record<string, string>> => (rawFingerprints ??= rawRouteFingerprintsOf(RAW_JSON_ROUTES));

// Every route's second print, procedures and hand-written routes in one map (routes.ts says why there are two):
// memoised like the first, for the same startup reason.
let routePrints: Readonly<Record<string, RoutePrints>> | undefined;
export const sandboxRoutePrints = (): Readonly<Record<string, RoutePrints>> => (routePrints ??= routePrintsOf(sandboxContract, RAW_JSON_ROUTES));
export type { RoutePrints, RouteSurface };

// All three of the above for the daemon, whose every /events connection opens with them (the hello frame): worked out
// together in short slices with the thread handed back between them, and kept in the same three memos. Measured
// 2026-11-06: worked out one map after another, they held the daemon's main thread for 0.4-0.9 s on its first hello
// after each boot, while every other request waited; together, each route's schemas are converted once, not up to six
// times.
let surface: Promise<RouteSurface> | undefined;
export const sandboxRouteSurface = (): Promise<RouteSurface> =>
    (surface ??= routeSurfaceOf(sandboxContract, RAW_JSON_ROUTES).then((worked) => ({
        fingerprints: (fingerprints ??= worked.fingerprints),
        rawFingerprints: (rawFingerprints ??= worked.rawFingerprints),
        prints: (routePrints ??= worked.prints),
    })));

// The contract route a concrete browser request belongs to, bound to this build's route table.
export const sandboxRouteName = (method: string, pathWithQuery: string): string | undefined =>
    routeNameForRequest(SANDBOX_ROUTES, method, pathWithQuery);

// The route of either kind that serves a request to the daemon, bound to this build's tables; its meta is the policy the
// daemon holds the request to, and undefined means nothing serves it.
export const sandboxRouteFor = (method: string, pathWithQuery: string): ContractRoute | undefined =>
    servedRoute(RAW_ROUTE_LIST, SANDBOX_ROUTES, method, pathWithQuery);

// The method and path a typed call is about to send, bound to this build's route table. Undefined for an undeclared
// procedure; the host gate then refuses it rather than assuming it's harmless.
export const sandboxRequestFor = (procedure: readonly string[], input: unknown): { method: string; path: string } | undefined => {
    const route = routeForProcedure(SANDBOX_ROUTES, procedure);
    return route === undefined ? undefined : { method: route.method, path: requestPathFor(route, input) };
};

// The schema a procedure's answer is parsed by, bound to this build's contract; undefined for a streamed answer, which
// passes as it arrives, since a frame kind this build does not know must not end the stream.
export const sandboxAnswerSchema = (procedure: readonly string[]): z.ZodType | undefined => {
    const [group = "", name = ""] = procedure;
    const declared = (sandboxContract as Readonly<Record<string, Readonly<Record<string, unknown>>>>)[group]?.[name];
    const schema = isContractProcedure(declared) ? declared["~orpc"].outputSchema : undefined;
    return schema === undefined || getEventIteratorSchemaDetails(schema) !== undefined ? undefined : (schema as z.ZodType);
};
