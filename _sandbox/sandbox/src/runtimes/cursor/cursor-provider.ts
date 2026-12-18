import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Logger } from "pino";
import { browserFields } from "../../browser/tools/browser-fields.js";
import {
    type AgentAdapter,
    armPlan,
    attemptProbe,
    healthReady,
    healthUnavailable,
    healthUnknown,
    type TurnArmPlan,
    type TurnContext,
} from "../../agent/providers/adapter.js";
import type { AgentRequest, CursorCredential } from "../../agent/providers/agent-request.js";
import { opt } from "../../opt.js";
import { childResultDoor } from "../../agent/subagents/child-records.js";
import { withAttachments } from "../../sessions/vocabulary/attachment-note.js";
import { authStateRelPath, type ProviderModule, providerAccountEntry } from "../../agent/providers/provider-module.js";
import { releasingMounts } from "../../agent/tools/turn-mounts.js";
import { turnToolsOf, type TurnToolsDeps } from "../../agent/tools/turn-tools.js";
import type { Services } from "../../composition.js";
import { mayDelegate, turnRole } from "../../roles/roles.js";
import { createCursorAgent, type CursorTurnExtras } from "./cursor-agent.js";
import { type HarnessServersDeps, turnSecretAccess } from "../../agent/run/harness/harness-servers.js";
import type { HarnessHooksDeps } from "../../agent/run/harness/harness-hooks.js";
import { withCursorHookGate } from "../../agent/run/harness/settings-hook-gate.js";
import { type DaemonServers, daemonServersFor } from "../daemon-tools/daemon-servers.js";
import { cursorSkillsOf } from "./turn/cursor-skills.js";
import { type CursorCatalog, createCursorCatalog } from "./models/cursor-catalog.js";
import { type CursorStore, fileCursorStore, readCursorCredentials } from "./accounts/cursor-credentials.js";
import { createCursorHookService, type CursorHookService } from "./cursor-hooks.js";
import { cursorReadiness } from "./cursor-readiness.js";
import { cursorSdk } from "./cursor-sdk.js";
import { CURSOR_MCP_CALL_CEILING_MS } from "./cursor-tools.js";
import { type CursorAccountDeps, cursorAccountDoor } from "./accounts/cursor-accounts.js";
import { cursorAccountForTurn } from "./cursor-usage.js";
import type { ServiceabilityDeps } from "../../usage/serviceability/serviceability.js";
import { requireRootAgentExecution } from "../../workload/agent-execution.js";

// Everything Cursor contributes to the daemon, listed in runtimes/runtime-table.ts; the directory's other files keep
// their own jobs. Holds only what the shared tables used to hold: the turn arm, the adapter row, the service slice, and
// the registry's answers.

// The Services members Cursor contributes; declared here so composition just spreads them and their docs live with the
// owning provider.
export interface CursorSlice {
    // Cursor subscription accounts, several per sandbox; the sandbox owns the credential, no vendor-side auth file.
    readonly cursorStore: CursorStore;
    // Live model catalog, held directly since a Cursor turn must resolve a concrete model and its parameter record.
    readonly cursorModels: CursorCatalog;
    // Socket-backed command gate, live-turn registry (cursor-hooks.ts); one per daemon, hooks file is global.
    readonly cursorHooks: CursorHookService;
    // Cursor's runtime over @cursor/sdk: the SDK agent runs in this process, or, for a turn anchored in a mount namespace,
    // in a runtime process born there (cursor-host.ts).
    readonly cursorAgent: (request: AgentRequest<CursorCredential>, extras?: CursorTurnExtras) => AsyncGenerator<AgentEvent>;
}

export const createCursorSlice = (input: { readonly authRoot: string; readonly logger: Logger }): CursorSlice => {
    const cursorStore = fileCursorStore(join(input.authRoot, "cursor"), input.logger);
    const cursorModels = createCursorCatalog(cursorStore, join(input.authRoot, "cursor", "models.json"));
    // Sited beside the credentials, not a temp dir: the socket is the authority to answer a permission card.
    const cursorHooks = createCursorHookService(join(input.authRoot, "cursor"), input.logger);
    return {
        cursorStore,
        cursorModels,
        cursorHooks,
        cursorAgent: createCursorAgent({ catalog: cursorModels, hooks: cursorHooks, logger: input.logger }),
    };
};

// The door servers a Cursor turn takes as custom tools instead, run in the daemon where a card can park (cursor-tools.ts).
const CURSOR_SERVED: ReadonlySet<string> = new Set(["ui", "code", "subagents"]);

// What a Cursor turn is planned from: the account store and catalog, the verdicts that place an unnamed account
// (cursor-usage.ts), and the seams its MCP tools and browser stack are mounted from.
export type CursorPlanDeps = TurnToolsDeps &
    HarnessServersDeps &
    HarnessHooksDeps &
    ServiceabilityDeps &
    Pick<Services, "cursorAgent" | "cursorModels" | "cursorStore" | "files" | "providerRefusals" | "privacyShield" | "sandboxSettings" | "turns" | "guardrails">;

// The project's own hooks (.cursor/hooks.json and the Claude settings Cursor reads beside it) that the owner has not
// approved in this form keep the project's settings off the turn, as an unapproved set switches a Claude Code turn's hooks
// off; guardrails that allow extensions approve the set unasked.
const projectHookGate = (services: CursorPlanDeps, input: AgentTurn, context: TurnContext) =>
    withCursorHookGate(
        services.config.historyRoot,
        input.conversationId,
        { spec: context.base.spec, policy: context.base.policy },
        () => services.guardrails.rule("capabilities.extensions").rule === "allow",
    );

// Credential rides the request as a key, not an env var: Cursor runs inside this daemon, where an env var is
// daemon-wide, unlike Codex's or OpenCode's processes.
export const planCursorTurn = async (
    services: CursorPlanDeps,
    input: AgentTurn,
    context: TurnContext,
    granted: readonly Capability[],
): Promise<TurnArmPlan> => {
    // One resolver, shared with the health probe: the tooltip and the refusal can't disagree (cursor-readiness.ts).
    const readiness = await cursorReadiness(services.cursorStore);
    if (!readiness.ok) {
        return { ok: false, ...(readiness.code !== undefined ? { code: readiness.code } : {}), message: readiness.detail };
    }
    const role = context.role ?? turnRole({ roles: [], actsAs: undefined, unattended: false });
    // Never empty, so this always resolves: keeps the pinned model while offered, else the catalog default.
    const catalog = await services.cursorModels.models();
    const model = input.model !== undefined && catalog.models.some((entry) => entry.id === input.model) ? input.model : catalog.default;
    // Placed after the model resolves, because which connection can still serve is a question about that model's own
    // pool: Cursor meters some models apart, so one account can be out of everything but the one being asked for.
    const account = await cursorAccountForTurn(services, input.account, model);
    if (account === undefined) {
        // Reachable only if disconnected after the readiness check, or a pinned id never existed; both mean pick one.
        return { ok: false, message: "That Cursor account is no longer connected. Pick another one, or connect it again in Sandbox ▸ Agent." };
    }
    // A sealed request reads nothing past its prompt, so nothing is mounted for it: the account and the model are all
    // this arm decides, the same two a turn's start from.
    if (context.base.policy.sealed === true) {
        return armPlan(
            (request: AgentRequest<CursorCredential>) => services.cursorAgent(request),
            { ...context.base, spec: { ...context.base.spec, model }, credential: { kind: "cursor-key", apiKey: account.apiKey } },
            account.id,
        );
    }
    // The same remote MCP set every arm mounts, which cursorMcpServers turns into http servers: a browser, a machine, an
    // extension card or an mcp capability the owner granted must reach a Cursor turn like any other.
    // Read before the lease opens, so a settings read that throws leaves nothing leased.
    const settings = context.settings ?? (await services.sandboxSettings.get());
    // Read before the lease opens too.
    const gated = await projectHookGate(services, input, context);
    const mounted = await turnToolsOf(services, granted, {
        conversationId: input.conversationId,
        anonymousBrowser: role.powers.browser,
        shell: role.powers.shell,
        extensions: role.powers.extensions,
        clientCeilingMs: CURSOR_MCP_CALL_CEILING_MS,
    });
    // The privacy shield reads this turn channel by channel (cursor-shield.ts); undefined when there is nothing to read
    // for. A policy that cannot be read refuses the turn, as the gateway refuses a request it cannot read the policy for.
    let privacy: Awaited<ReturnType<typeof services.privacyShield.forTurn>>;
    try {
        privacy = await services.privacyShield.forTurn(input.agent ?? "cursor", "native", input.conversationId);
    } catch (error) {
        mounted.release();
        return { ok: false, code: "privacy-unshielded", message: `The privacy shield's policy could not be read, so this turn was not sent. ${error instanceof Error ? error.message : ""}`.trim() };
    }
    // The skills the turn's role brings and withholds, which Cursor's own loader takes (cursor-skills.ts).
    const skills = await cursorSkillsOf(context);
    // The sandbox's stored secrets, which every shell command this turn runs resolves and masks through the hooks
    // (cursor-secrets.ts): the same registry and release gates a Claude Code turn spends them through.
    const secrets = context.base.tools.secrets ?? turnSecretAccess(services, input, context.base.signal);
    // The daemon's own servers every other runtime mounts at the door (accounts, secrets, watch, deps, diagnostics), less
    // the three Cursor serves as custom tools in its own process (cursor-tools.ts), and the turn's check hooks.
    let daemon: DaemonServers;
    try {
        const withSecrets: TurnContext = { ...context, base: { ...context.base, tools: { ...context.base.tools, secrets } } };
        daemon = daemonServersFor(services, { input, context: withSecrets, role, granted, settings, mounted, served: CURSOR_SERVED });
    } catch (error) {
        mounted.release();
        throw error;
    }
    const tools = [...mounted.tools, ...daemon.tools];
    const request: AgentRequest<CursorCredential> = {
        ...context.base,
        spec: { ...gated.spec, model, ...opt("steering", context.steering) },
        policy: gated.policy,
        tools: {
            ...context.base.tools,
            ...(tools.length > 0 ? { remote: tools } : {}),
            ...browserFields(services.workspace.root, mounted),
            secrets,
            diagnostics: daemon.diagnostics,
        },
        credential: { kind: "cursor-key", apiKey: account.apiKey },
        hooks: {
            ...context.base.hooks,
            // Same predicate the harness arm applies: a child has shell and write; a narrowed turn can't proxy them back.
            ...(context.children !== undefined && mayDelegate(role) ? { children: context.children } : {}),
            // A spawned child its parent gave a result schema hands its value back here, whatever its role's shelves.
            ...opt("result", childResultDoor(services, input.conversationId)),
            ...opt("privacy", privacy),
            // The relay its loop attaches to, and the checks said as the turn ends (runtimes/decorators/ending-checks.ts).
            ...daemon.hooks,
        },
    };
    // Real account id, not a shared marker: usage and rate-limit frames can name which connection paid. Attachments fold
    // into the prompt as a file list; Cursor's read tool takes them off disk, like OpenCode/Pi.
    return armPlan(
        releasingMounts((turn: AgentRequest<CursorCredential>) => services.cursorAgent(turn, { skills }), mounted),
        withAttachments(request, context.attachmentPaths),
        account.id,
    );
};

// Nothing to probe on PATH, no server to reach: what can be missing is the SDK module (a pack) or a usable credential,
// and cursorReadiness answers both in the order that names the right fix.
// What the Cursor adapter reads: its arm's deps, which a sealed request plans from as a turn does.
export type CursorAdapterDeps = CursorPlanDeps;

const CURSOR_ADAPTER: AgentAdapter<"cursor", CursorAdapterDeps> = {
    runtime: "cursor",
    // Serves helpers too: planCursorTurn and the Cursor loop read `policy.sealed`.
    sealed: true,
    preflight: (services, input, context, granted) => planCursorTurn(services, input, context, granted),
    health: async (services) => {
        const readiness = await attemptProbe(() => cursorReadiness(services.cursorStore));
        if (readiness === undefined) {
            return healthUnknown();
        }
        return readiness.ok ? healthReady() : healthUnavailable(readiness.detail);
    },
    // Asked of the SDK, not the filesystem: the local store is pluggable and the daemon doesn't own its layout. Listed,
    // not fetched: Agent.get is cloud-only and would misreport a resumable session as gone; no pack answers false
    // correctly.
    holdsSession: async (_services, sessionId, execution) => {
        requireRootAgentExecution(execution, "Cursor's in-process session probe");
        const sdk = await cursorSdk();
        requireRootAgentExecution(execution, "Cursor's in-process session probe");
        if (sdk === undefined) {
            return false;
        }
        // A listing that failed rejects: the caller resumes as asked rather than discarding a session it could not see.
        return (await sdk.Agent.list({ runtime: "local", cwd: execution.cwd })).items.some((agent) => agent.agentId === sessionId);
    },
};

// What the Cursor module reads beyond its adapter: the account door's seams, the hook service its boot starts, and the
// auth root its pack wish is read from.
export type CursorProviderDeps = CursorAdapterDeps & CursorAccountDeps & Pick<Services, "authRoot" | "cursorHooks">;

export const cursorProvider: ProviderModule<CursorProviderDeps> = {
    id: "cursor",
    accounts: cursorAccountDoor,
    adapters: [CURSOR_ADAPTER],
    catalog: (services) => services.cursorModels.models(),
    // Not a translator question, unlike other ready rungs: there's no translator route to Cursor, so its SDK is the
    // door and the credential is a key this sandbox owns. An expired key reads as not-ready: a turn on it would be
    // refused.
    ready: async (services) =>
        (await services.cursorStore.credentials()).some(
            (account) => account.apiKeyExpiresAtMs === undefined || account.apiKeyExpiresAtMs > Date.now(),
        ),
    // Started unconditionally, not gated on the Cursor pack: there's no process to ENOENT on, just a socket and two
    // files, a few KB on an image with none. So the gate is armed the moment a pack installs, not only after the next
    // restart.
    boot: (services, role, logger) => {
        if (role.container) {
            void services.cursorHooks.start().catch((error: unknown) => logger.warn({ err: error }, "cursor command gate not started"));
        }
    },
    // @cursor/sdk can't ship in a published image (no-redistribution); Connect bootstraps it into the container,
    // surviving recreation. Reads the file-backed store, not a live probe: no runtime needed, survives the module being
    // absent.
    packs: async (services) => ((await readCursorCredentials(join(services.authRoot, "cursor"))).length > 0 ? ["cursor"] : []),
    secretEntries: async (services) =>
        (await services.cursorStore.list()).map((account) =>
            providerAccountEntry("cursor", "Cursor", account.id, account.label, authStateRelPath("cursor", `${account.id}.json`)),
        ),
};
