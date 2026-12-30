import { opt } from "../opt.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { DEFAULT_SAFETY_POLICY } from "@intentic/sandbox-contract/policy/safety-policy";
import { portSlotsFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { unstubbed } from "@intentic/testing";
import { type ProvidersFakeOverrides, providersSliceFake } from "../agent/providers/providers-slice.testing.js";
import { jailMayRun } from "../agent/run/placement/jail-placement.js";
import { appStateSliceFake } from "../app-state/app-state-slice.testing.js";
import { type AuthFakeOverrides, authSliceFake } from "../auth/auth-slice.testing.js";
import { automationsSliceFake } from "../automations/automations-slice.testing.js";
import { backlogsSliceFake } from "../backlogs/backlogs-slice.testing.js";
import { findingsSliceFake } from "../extensions/problems/findings-slice.testing.js";
import { blocksSliceFake } from "../blocks/blocks-slice.testing.js";
import { brokerSliceFake } from "../capabilities/broker/broker-slice.testing.js";
import { capabilitiesSliceFake } from "../capabilities/capabilities-slice.testing.js";
import { type Services, wireReactions } from "../composition.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { environmentSourcesOf } from "../environment-composers.js";
import { probeAcpAgent } from "../runtimes/acp/acp-probe.js";
import { probePiAgent } from "../runtimes/pi/pi-probe.js";
import { conversationsSliceFake } from "../conversations/conversations-slice.testing.js";
import { deriveBytes } from "../derived/derived-blob.js";
import { deriveText, readDerivedText } from "../derived/derived-text.js";
import { extensionsSliceFake } from "../extensions/extensions-slice.testing.js";
import { loopsSliceFake } from "../loops/loops-slice.testing.js";
import { type GitFakeOverrides, gitSliceFake } from "../git/git-slice.testing.js";
import { hostsSliceFake } from "../hosts/hosts-slice.testing.js";
import { createLogger } from "../logger.js";
import { copiesSliceFake } from "../copies/copies-slice.testing.js";
import { createPortForwards } from "../ports/port-forwards.js";
import { processesSliceFake } from "../processes/processes-slice.testing.js";
import { type ClaudeFakeOverrides, claudeSliceFake } from "../runtimes/claude/claude-provider.testing.js";
import { codexSliceFake } from "../runtimes/codex/codex-provider.testing.js";
import { cursorSliceFake } from "../runtimes/cursor/cursor-provider.testing.js";
import { devinSliceFake } from "../runtimes/devin/devin-provider.testing.js";
import { geminiSliceFake } from "../runtimes/gemini/gemini-provider.testing.js";
import { grokSliceFake } from "../runtimes/grok/grok-provider.testing.js";
import { kimiSliceFake } from "../runtimes/kimi/kimi-provider.testing.js";
import { mintedSliceFake } from "../runtimes/minted/minted-provider.testing.js";
import { memoryPrivacyLeaks, privacySliceFake } from "../privacy/privacy-slice.testing.js";
import { translatorGatewayFake } from "../agent/providers/translator-gateway.testing.js";
import { secretsSliceFake } from "../secrets/secrets-slice.testing.js";
import { memoryGrants } from "../grants/grants.js";
import { createDomainEvents } from "../seams/domain-events.js";
import { sessionsSliceFake } from "../sessions/sessions-slice.testing.js";
import { createAnnouncer } from "../system/boot/announce.js";
import { createPresentationMirror } from "../system/presentation/presentation-mirror.js";
import { memoryPresentationStore } from "../system/presentation/presentation-store.testing.js";
import { createOrgPolicyHolder } from "../org/org-policy.js";
import { createBootTracker } from "../system/boot/boot.js";
import { createReachReporter } from "../system/listeners/reach-report.js";
import { resourcesSliceFake } from "../system/resources/resources-slice.testing.js";
import { testConfig } from "../env.config.testing.js";
import { testTurnMounts } from "../agent/tools/turn-mounts.testing.js";
import { webextSliceFake } from "../webext/webext-slice.testing.js";
import { phonesSliceFake } from "../phones/phone-slice.testing.js";
import { s2sSliceFake } from "../s2s/s2s-slice.testing.js";
import { depsSliceFake } from "../workspace/deps/deps-slice.testing.js";
import { workspaceSliceFake } from "../workspace/workspace-slice.testing.js";
import { fakeHistory } from "./route-fakes.testing.js";
import { memoryAccessProfiles, memoryRolesStore, memorySettingsStore, memorySshKeyStore } from "./route-stores.testing.js";
import type { SliceFakeContext } from "./slice-fake.testing.js";
import { createAgentExecutionService } from "../workload/agent-execution.js";
import { createParentEditorPresence } from "../runners/parent-editor-presence.js";

// Composes the daemon's `Services` for route suites driving its HTTP surface: each slice's members from that slice's
// own fake (`<slice>.testing.ts`, beside the slice), the members Services declares itself here, and what a suite
// reaches for beside them: stores (route-stores.testing.ts), recording fakes (route-fakes.testing.ts), the client and
// auth stubs (route-client.testing.ts), and the turn runner (route-turns.testing.ts). Not part of the build.

// Seams too big to spell out fully (`git` has 37 methods, a route touches two), each declared by its slice's fake:
// Partial, and completed by `unstubbed`, so a growing interface never rots a fake.
export type WideSeamOverrides = AuthFakeOverrides &
    GitFakeOverrides &
    ProvidersFakeOverrides &
    ClaudeFakeOverrides &
    { readonly sandboxSettings?: Partial<Services["sandboxSettings"]> | undefined };
export type ServiceOverrides = Partial<Omit<Services, keyof WideSeamOverrides>> & WideSeamOverrides;

// An audit trail that keeps what is recorded in memory and lists nothing back.
export const inertAudit = (): Services["audit"] & { readonly recorded: AuditEvent[] } => {
    const recorded: AuditEvent[] = [];
    return {
        recorded,
        record: (event) => void recorded.push(event),
        adoptSettings: async () => {},
        recordsReads: () => false,
        status: async () => ({ segments: [] }),
        start: () => {},
        stop: () => {},
        tick: async () => {},
        log: {
            record: (event) => void recorded.push(event),
            flush: async () => {},
            list: async () => ({ records: [] }),
            verify: async () => ({ ok: true, checked: 0, segments: 0, torn: false }),
            exportRange: async () => ({ filename: "audit.jsonl", jsonl: "", count: 0 }),
            after: async () => [],
            newestAt: async () => undefined,
            oldestAt: async () => undefined,
            segments: async () => [],
            prune: async () => [],
            onAppend: () => {},
        },
    };
};

// The members Services declares itself that no route suite drives, each empty or inert: nothing installed, tunnelled,
// presented, logged or left to reap. A factory, so each suite's services hold their own.
const inertOwnMembers = () =>
    ({
        // Empty memory shell, not the file store; a temp tree here would reclassify every suite as machine-touching.
        runtimeInstalls: {
            read: async () => ({ installs: [] }),
            record: async () => {},
            declare: async () => {},
            undeclare: async () => {},
            saveDrift: async () => {},
            saveOwners: async () => {},
            decline: async () => {},
            settle: async () => {},
            unsettle: async () => {},
            recordComposition: async () => {},
            offer: async () => {},
            withdrawOffers: async () => {},
        },
        info: undefined,
        // No dev platform, no TLS to terminate; a fake since compat entries read it on every capability write.
        // No platform to ask, which is the ordinary state under test and the one an export has to survive: a bundle
        // packed here simply carries no display name or logo. A test that cares overrides this.
        // Nothing heard yet and no platform to ask, in memory: a refresh answers no copy, not refreshed. A suite about the
        // copy builds its own mirror over memoryPresentationStore.
        presentation: createPresentationMirror({ store: memoryPresentationStore(), ask: async () => undefined, logger: createLogger(testConfig) }),
        // Nothing on record, and an append is dropped.
        activity: unstubbed<Services["activity"]>("activity", { append: async () => {}, list: async () => [] }),
        // The audit trail, in memory: what a request recorded is kept on `recorded`, reads are not recorded, and the trail
        // itself reads as empty. A suite asserting on records reads them there.
        audit: inertAudit(),
        // Nothing allowed until a suite gives a yes; in memory, since every planned turn reads it.
        grants: memoryGrants(),
        // Inert: archive/discard hard-stop on every press; a route suite has no tmux, processes or browsers to reap.
        reaper: {
            start: () => {},
            stop: () => {},
            sweep: async () => {},
            sweepScratch: async () => {},
            reapConversation: async () => {},
            metrics: () => ({}),
        },
    }) satisfies Partial<Services>;

// Where `services` leaves what it composed, for the slice fakes that answer through the finished services.
interface ComposedServices {
    current?: Services;
}

export const services = (overrides: ServiceOverrides = {}): Services => {
    const { auth, git, usage, claudeStore, cliProxy, sandboxSettings, ...rest } = overrides;
    // Filled once the literal below is: every slice fake that answers through the finished services reads it per call.
    const composed: ComposedServices = {};
    const context: SliceFakeContext = {
        historyRoot: (rest.config ?? testConfig).historyRoot,
        self: () => {
            if (composed.current === undefined) {
                throw new Error("route services read before they finished composing");
            }
            return composed.current;
        },
    };
    const conversationsFake = conversationsSliceFake(context);
    // Completed by unstubbed: only what these suites rely on appears in a slice's fake (`<slice>.testing.ts`, beside the
    // slice) or below; anything else names itself if reached. From `inertOwnMembers` on: the members Services declares
    // itself.
    const merged = unstubbed<Services>("services", {
        // The house rule as every existing sandbox holds it, unset and so `everyone`: no turn and no shell is jailed for
        // private conversations (conversations/seal/seal-jail.ts). First, so a slice fake or a suite naming its own wins.
        sealHouse: unstubbed("sealHouse", { read: async () => ({ defaults: {} }) }),
        // No owner bound, so nobody is an invitee and no turn is jailed for whom it acts for (access/invitee-turns.ts).
        // First too, for the same reason.
        ownerEmail: async () => undefined,
        // Nothing asked of anybody: a chat's page is read back to the cards that wait in it (conversations/transcript-page-answer.ts).
        needs: unstubbed("needs", { list: async () => [] }),
        ...authSliceFake({ auth }, rest.passkeys),
        ...appStateSliceFake(),
        ...automationsSliceFake((conversationId) => conversationsFake.agents.entry(conversationId)?.archivedAt !== undefined),
        ...capabilitiesSliceFake(),
        ...brokerSliceFake(),
        ...backlogsSliceFake(context),
        ...blocksSliceFake(),
        ...findingsSliceFake(),
        ...conversationsFake,
        ...extensionsSliceFake(),
        ...loopsSliceFake(context),
        ...gitSliceFake({ git }),
        ...hostsSliceFake(context),
        ...depsSliceFake(),
        ...processesSliceFake(),
        ...providersSliceFake(context, { usage, cliProxy }),
        ...resourcesSliceFake(),
        ...secretsSliceFake(),
        // Off, as a fresh sandbox's is: every turn plans as it would with no shield, and a suite that wants it on
        // passes its own.
        privacyShield: privacySliceFake().privacyShield,
        privacyLeaks: memoryPrivacyLeaks(),
        // Mints a nameable address per provider, and has filed no refusal (translator-gateway.testing.ts).
        translatorGateway: translatorGatewayFake(),
        ...sessionsSliceFake(context),
        ...webextSliceFake(),
        ...phonesSliceFake(),
        ...s2sSliceFake(context),
        ...copiesSliceFake(),
        ...workspaceSliceFake(),
        ...claudeSliceFake({ claudeStore }),
        ...codexSliceFake(),
        ...cursorSliceFake(),
        ...devinSliceFake(),
        ...geminiSliceFake(),
        ...grokSliceFake(),
        ...kimiSliceFake(),
        ...mintedSliceFake(),
        ...inertOwnMembers(),
        config: testConfig,
        logger: createLogger(testConfig),
        // No chain declared, so converged from birth; the gate itself is covered below with a declared chain.
        boot: createBootTracker(createLogger(testConfig)),
        // Real but never started, so /health reads `off` on a daemon with nothing to announce to.
        announcer: createAnnouncer(testConfig, createLogger(testConfig)),
        // Same terms as announcer: never started, so /health reads `off` on a daemon with no public address to probe.
        reach: createReachReporter(testConfig, createLogger(testConfig)),
        // A personal sandbox: no policy held, and nowhere it could be fetched from. A suite about organisations builds
        // its own holder over a directory of its own.
        orgPolicy: createOrgPolicyHolder({ authRoot: join(tmpdir(), "route-services-no-org-policy"), logger: createLogger(testConfig) }),
        orgJoined: { to: async () => false, join: async () => undefined, leave: async () => false },
        orgAsk: async () => ({ refused: "no platform here" }),
        // No roles by default: an unattended turn reaches no logged-in account, since an unpinned wake is denied
        // rather than waved through. A suite wanting one builds the card and its browser capability.
        roles: memoryRolesStore(),
        // No access profiles by default: every planned turn reads them for the folders a role's own fence it to.
        accessProfiles: memoryAccessProfiles(),
        // Not a runner, as a sandbox is until runner mode names its parent: its own words start its own turns
        // (runners/ownership/wake.ts), and no turn mirrors a parent's.
        runnerParent: {},
        parentPresence: createParentEditorPresence(),
        // So its sign-ins and model endpoints are its own (runners/sign-ins/).
        parentModels: { baseUrlFor: async () => undefined, route: async () => new Response(null, { status: 404 }) },
        parentAccess: { commandFor: async () => undefined, route: async () => new Response(null, { status: 404 }) },
        parentEndpoints: async () => [],
        // The schema's own defaults, which is what an unwritten settings file reads as.
        sandboxSettings: { ...memorySettingsStore(), ...sandboxSettings },
        // The owner's guardrails as Secure with nothing set: what every gate asked, and every turn was told, before they
        // existed, so a suite about something else runs as it always did. A suite about the posture passes its own.
        guardrails: guardrailsAt({ posture: "secure" }),
        agentDomainPolicy: unstubbed("agentDomainPolicy", { get: async () => ({ agentDomain: "root" as const }) }),
        // Admit from this fixture's protected reader too, including a suite's policy override; never default a request.
        agentExecution: createAgentExecutionService(() => context.self().agentDomainPolicy.get()),
        // Shipped policy: a planned turn snapshots it for the judge, so every route running a turn reads it.
        safetyPolicy: unstubbed("safetyPolicy", { text: async () => DEFAULT_SAFETY_POLICY }),
        // An empty key store, in memory, as a fresh sandbox holds: every turn asks it (agent/run/harness/turn-env.ts) and,
        // holding none, binds no agent socket; a git card's hook files its key here. A suite about the agent builds its own.
        sshKeys: memorySshKeyStore(),
        // Leased by every planned turn: its browsers, peers and extension cards mount here.
        ...testTurnMounts(),
        // Two slice members composed here, each because its module already reaches the slice's subsystem, so the
        // slice's own fake may not import it (daemon-boundaries).
        // The processes slice's: a real slot table with a no-dial probe.
        portForwards: createPortForwards(portSlotsFromToken("tok"), async () => "http"),
        // The workspace slice's: the real readers, since a shadow is read off disk and a fake would only test the fake.
        derived: { read: readDerivedText, derive: deriveText, deriveBytes },
        history: fakeHistory(),
        // The real fragment sources over the finished services, as composition.ts fills the port.
        environmentSources: environmentSourcesOf(context.self),
        repoHooksOff: () => jailMayRun(context.self()),
        // The real probe, as composition.ts fills it: a suite adding an ACP agent spawns its command.
        probeAcpAgent,
        probePiAgent,
        // No Pi answers in a suite unless it says so: a lean endpoint turn takes Claude Code, as on an image without one.
        piVersion: async () => undefined,
        // The engine's own announcements, as composition binds them, and the reactions it subscribes.
        events: createDomainEvents((name, error) => context.self().logger.warn({ err: error, event: name }, "domain event: a reaction failed")),
        ...rest,
    });
    composed.current = merged;
    wireReactions(merged);
    return merged;
};

// Translator config and a connected Codex proxy, the pair a subscription-path turn test needs.
export const withTranslator = { ...testConfig, translator: { url: "http://127.0.0.1:8788", token: "local-bearer" } };
export const codexConnectedProxy = {
    accounts: async () => ({ codex: [{ name: "codex-user.json", label: "user@example.com" }], grok: [], kimi: [], gemini: [] }),
    connect: async () => ({ url: "", code: "", state: "", flow: "device" as const }),
    complete: async () => {},
    disconnect: async () => {},
    models: async () => [],
};

// What one turn wrote to the stores it runs and settles into, in call order per store; `recordingTurnStores` fills it.
export interface TurnWrites {
    readonly activity: Parameters<Services["activity"]["append"]>[0][];
    readonly usage: Parameters<Services["usage"]["record"]>[0][];
    readonly providerRefusals: { readonly provider: string; readonly refusal: Parameters<Services["providerRefusals"]["record"]>[1] }[];
    readonly refusalsCleared: { readonly provider: string; readonly account: string | undefined; readonly model?: string; readonly askedAt?: number }[];
    readonly headroomRefreshes: Parameters<Services["headroom"]["refresh"]>[0][];
    readonly headroomRecords: {
        readonly provider: string;
        readonly account: string;
        readonly usage: Parameters<Services["headroom"]["record"]>[2];
    }[];
    readonly seatsRefused: { readonly account: string; readonly reason: string }[];
    readonly seatsCleared: string[];
    readonly snapshots: { readonly trigger: Parameters<Services["history"]["snapshot"]>[0]; readonly label?: string }[];
    readonly checkpoints: {
        readonly conversationId: string;
        readonly index: number;
        readonly checkpoint: Parameters<Services["turnCheckpoints"]["record"]>[2];
    }[];
    readonly ruleFirings: { readonly rule: string; readonly at: number }[];
    // Every span the turn timed, by name and attributes: which mode a land ran in is only visible here.
    readonly spans: { readonly name: string; readonly attrs: unknown }[];
}


// The stores a turn writes while it runs and as it settles, each recording every write and otherwise answering like an
// empty one, and the spans it times; `snapshot` is the id every history capture answers with. Spread `overrides` into
// `services`.
export const recordingTurnStores = (
    options: { readonly snapshot?: string } = {},
): { readonly writes: TurnWrites; readonly overrides: ServiceOverrides } => {
    const writes: TurnWrites = {
        activity: [],
        usage: [],
        providerRefusals: [],
        refusalsCleared: [],
        headroomRefreshes: [],
        headroomRecords: [],
        seatsRefused: [],
        seatsCleared: [],
        snapshots: [],
        checkpoints: [],
        ruleFirings: [],
        spans: [],
    };
    // The real tracker, so a timed step still runs and still reports; only what was timed is noted beside it.
    const { perf } = services();
    return {
        writes,
        overrides: {
            activity: unstubbed<Services["activity"]>("activity", { append: async (event) => void writes.activity.push(event), list: async () => [] }),
            usage: { record: async (turn) => void writes.usage.push(turn) },
            providerRefusals: {
                onFile: async () => ({}),
                offPlan: async () => [],
                record: async (provider, refusal) => void writes.providerRefusals.push({ provider, refusal }),
                settle: async (provider, { account, model, askedAt }) =>
                    void writes.refusalsCleared.push({ provider, account, ...opt("model", model), ...opt("askedAt", askedAt) }),
                drop: async () => false,
                forgetOffPlan: async () => [],
                flapping: async () => new Set(),
                switchOffs: async () => ({}),
                everySwitchOff: async () => ({}),
                onChange: () => () => {},
            },
            // Every other member answers as the inert headroom above does.
            headroom: {
                ...services().headroom,
                refresh: async (refresh) => void writes.headroomRefreshes.push(refresh),
                record: async (provider, account, usage) => void writes.headroomRecords.push({ provider, account, usage }),
            },
            claudeSeats: {
                read: async () => ({}),
                refuse: async (account, reason) => void writes.seatsRefused.push({ account, reason }),
                clear: async (account) => void writes.seatsCleared.push(account),
            },
            history: fakeHistory({
                snapshot: async (trigger, label) => {
                    writes.snapshots.push({ trigger, ...(label === undefined ? {} : { label }) });
                    return options.snapshot;
                },
            }),
            turnCheckpoints: {
                record: async (conversationId, index, checkpoint) => void writes.checkpoints.push({ conversationId, index, checkpoint }),
                of: async () => undefined,
                all: async () => new Map(),
                truncate: async () => {},
            },
            ruleFirings: { get: async () => ({}), stamp: async (rule, at) => void writes.ruleFirings.push({ rule, at }) },
            perf: {
                ...perf,
                track: (name, attrs, fn) => {
                    writes.spans.push({ name, attrs });
                    return perf.track(name, attrs, fn);
                },
            },
        },
    };
};
