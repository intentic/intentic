import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Logger } from "pino";
import { type AgentAdapter, attemptProbe, healthReady, healthUnavailable, healthUnknown, type TurnContext } from "../../agent/providers/adapter.js";
import type { AgentRequest, CursorCredential } from "../../agent/providers/agent-request.js";
import { opt } from "../../opt.js";
import { authStateRelPath, type ProviderModule, providerAccountEntry } from "../../agent/providers/provider-module.js";
import type { Services } from "../../composition.js";
import { createCursorAgent, type CursorTurnExtras } from "./cursor-agent.js";
import { CURSOR_HELD } from "./cursor-held.js";
import { withCursorHookGate } from "../../agent/run/harness/settings-hook-gate.js";
import { doorServed, type DoorToolsDeps } from "../daemon-tools/door-tools.js";
import { cursorSkillsOf } from "./turn/cursor-skills.js";
import { type CursorCatalog, createCursorCatalog } from "./models/cursor-catalog.js";
import { type CursorStore, fileCursorStore, liveCursorAccounts, readCursorCredentials } from "./accounts/cursor-credentials.js";
import { createCursorHookService, type CursorHookService } from "./cursor-hooks.js";
import { cursorReadiness } from "./cursor-readiness.js";
import { cursorSdk, ensureCursorSdk } from "./cursor-sdk.js";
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

export const createCursorSlice = (input: {
    readonly authRoot: string;
    readonly logger: Logger;
    // The store as this daemon's turns read it: its own, or on a runner its parent's (runners/sign-ins/lent-stores.ts).
    readonly lent?: (own: CursorStore) => CursorStore;
}): CursorSlice => {
    const own = fileCursorStore(join(input.authRoot, "cursor"), input.logger);
    const cursorStore = input.lent?.(own) ?? own;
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

// What a Cursor turn is planned from: the account store and catalog, and the verdicts that place an unnamed account
// (cursor-usage.ts).
export type CursorPlanDeps = DoorToolsDeps & ServiceabilityDeps & Pick<Services, "cursorAgent" | "cursorHooks" | "cursorModels" | "cursorStore" | "privacyShield" | "guardrails">;

// The project's own hooks (.cursor/hooks.json and the Claude settings Cursor reads beside it) and MCP servers
// (.cursor/mcp.json) that the owner has not approved in this form keep the project's settings off the turn, as an unapproved
// set switches a Claude Code turn's hooks off; guardrails that allow extensions approve the set unasked.
const projectHookGate = (services: CursorPlanDeps, input: AgentTurn, context: TurnContext) =>
    withCursorHookGate(
        services.config.historyRoot,
        input.conversationId,
        { spec: context.base.spec, policy: context.base.policy },
        () => services.guardrails.rule("capabilities.extensions").rule === "allow",
    );

// Credential rides the request as a key, not an env var: Cursor runs inside this daemon, where an env var is
// daemon-wide, unlike Codex's or OpenCode's processes.
export const planCursorTurn = doorServed<CursorPlanDeps, CursorCredential, AgentTurn>(async (services, input, context) => {
    // One resolver, shared with the health probe: the tooltip and the refusal can't disagree (cursor-readiness.ts).
    const readiness = await cursorReadiness(services.cursorStore, () => ensureCursorSdk());
    if (!readiness.ok) {
        return { ok: false, ...opt("code", readiness.code), message: readiness.detail };
    }
    // Ahead of the run, which asks whether the hooks are in place and whose agent reads them.
    await services.cursorHooks.reclaim();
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
    const credential: CursorCredential = { kind: "cursor-key", apiKey: account.apiKey };
    // Real account id, not a shared marker: usage and rate-limit frames can name which connection paid.
    const served = { ok: true as const, account: account.id };
    // The account and the model are all a sealed request starts from, the same two a turn's start from.
    if (context.base.policy.sealed === true) {
        return { ...served, loop: (request) => services.cursorAgent(request), request: { ...context.base, spec: { ...context.base.spec, model }, credential } };
    }
    const gated = await projectHookGate(services, input, context);
    // The privacy shield reads this turn channel by channel (cursor-shield.ts); undefined when there is nothing to read
    // for. A policy that cannot be read refuses the turn, as the gateway refuses a request it cannot read the policy for.
    let privacy: Awaited<ReturnType<typeof services.privacyShield.forTurn>>;
    try {
        privacy = await services.privacyShield.forTurn(input.agent ?? "cursor", "native", input.conversationId);
    } catch (error) {
        return { ok: false, code: "privacy-unshielded", message: `The privacy shield's policy could not be read, so this turn was not sent. ${error instanceof Error ? error.message : ""}`.trim() };
    }
    // The skills the turn's role brings and withholds, which Cursor's own loader takes (cursor-skills.ts).
    const skills = await cursorSkillsOf(context);
    return {
        ...served,
        loop: (request) => services.cursorAgent(request, { skills }),
        // Attachments fold into the prompt as a file list; Cursor's read tool takes them off disk, like OpenCode/Pi.
        request: {
            ...context.base,
            spec: { ...gated.spec, model },
            policy: gated.policy,
            hooks: { ...context.base.hooks, ...opt("privacy", privacy) },
            credential,
        },
        mounts: { clientCeilingMs: CURSOR_MCP_CALL_CEILING_MS },
    };
});

// Nothing to probe on PATH, no server to reach: what can be missing is the SDK module (a pack) or a usable credential,
// and cursorReadiness answers both in the order that names the right fix.
// What the Cursor adapter reads: its arm's deps, which a sealed request plans from as a turn does.
export type CursorAdapterDeps = CursorPlanDeps;

const CURSOR_ADAPTER: AgentAdapter<"cursor", CursorAdapterDeps> = {
    runtime: "cursor",
    // Serves helpers too: the Cursor loop reads `policy.sealed`.
    sealed: true,
    preflight: planCursorTurn,
    held: CURSOR_HELD,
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
export type CursorProviderDeps = CursorAdapterDeps & CursorAccountDeps & Pick<Services, "authRoot">;

export const cursorProvider: ProviderModule<CursorProviderDeps> = {
    id: "cursor",
    accounts: cursorAccountDoor,
    adapters: [CURSOR_ADAPTER],
    catalog: (services) => services.cursorModels.models(),
    // Not a translator question, unlike other ready rungs: there's no translator route to Cursor, so its SDK is the
    // door and the credential is a key this sandbox owns. An expired key reads as not-ready: a turn on it would be
    // refused.
    ready: async (services) =>
        (await liveCursorAccounts(services.cursorStore)).length > 0,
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
