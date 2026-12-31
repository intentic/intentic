import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Logger } from "pino";
import { type AgentAdapter, attemptProbe, healthReady, healthUnavailable, healthUnknown } from "../../agent/providers/adapter.js";
import type { ContainerCredential } from "../../agent/providers/agent-request.js";
import { authStateRelPath, type ProviderModule, providerAccountEntry } from "../../agent/providers/provider-module.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { assertAgentExecutionContext } from "../../workload/agent-execution.js";
import type { AcpConnections } from "../acp/acp-connection.js";
import { acpHeld } from "../acp/acp-held.js";
import { doorServed, type DoorToolsDeps } from "../daemon-tools/door-tools.js";
import { type DevinAccountDeps, devinAccountDoor } from "./accounts/devin-accounts.js";
import { type DevinStore, fileDevinStore, liveDevinAccounts, readDevinCredentials, type StoredDevinAccount } from "./accounts/devin-credentials.js";
import type { ServiceabilityDeps } from "../../usage/serviceability/serviceability.js";
import { notePlaced, unnamedPlacement } from "../../agent/providers/accounts/placement.js";
import { DEVIN_CLI_MISSING, devinAgentId, devinCli, devinLaunch, ensureDevinCli } from "./devin-cli.js";
import { createDevinCatalog, DEVIN_OWN_PICK, type DevinCatalog } from "./models/devin-catalog.js";

// Everything Devin contributes to the daemon, listed in runtimes/runtime-table.ts. Devin's own CLI is the agent: the
// daemon signs an account in through it (accounts/), reads the account's models off the session it opens
// (models/), and serves turns over the ACP runtime with the account's key and the turn's model, one warm process per
// account. Beyond what an installed ACP agent gets, the account, its sign-in and its model are the daemon's to choose.

// (2026-12-22) How long the CLI's MCP client keeps one HTTP exchange open: 120 s from its start, however much is said on
// it, and no setting or flag of the CLI's changes it (3000.17.27, rmcp 3.11.0). It resumes a stream whose server named an event.
const DEVIN_MCP_EXCHANGE_LIMIT_MS = 120_000;

// The Services members Devin contributes; declared here so composition just spreads them.
export interface DevinSlice {
    // Devin accounts, several per sandbox; the sandbox owns each key, the CLI's own single-account file is never used.
    readonly devinStore: DevinStore;
    // The first account's models, as its sessions offer them.
    readonly devinModels: DevinCatalog;
    // Where Devin's CLI keeps its sessions database (devinLaunch): the persistent auth root, not the container's disk.
    readonly devinSessionsDir: string;
}

export const createDevinSlice = (input: {
    readonly authRoot: string;
    readonly logger: Logger;
    readonly acpConnections: () => AcpConnections;
    // The store as this daemon's turns read it: its own, or on a runner its parent's (runners/sign-ins/lent-stores.ts).
    readonly lent?: (own: DevinStore) => DevinStore;
}): DevinSlice => {
    const own = fileDevinStore(join(input.authRoot, "devin"), input.logger);
    const devinStore = input.lent?.(own) ?? own;
    const devinSessionsDir = join(input.authRoot, "devin", "sessions");
    return {
        devinStore,
        devinSessionsDir,
        devinModels: createDevinCatalog({
            store: devinStore,
            connections: input.acpConnections,
            sessionsDir: devinSessionsDir,
            persistPath: join(input.authRoot, "devin", "models.json"),
            probeDir: join(tmpdir(), "intentic-devin-probe"),
        }),
    };
};

type DevinReadiness =
    { readonly ok: true; readonly binary: string } | { readonly ok: false; readonly detail: string; readonly code?: "subscription-required" };

// One answer to whether Devin can serve a turn, read by both the turn's refusal and the health probe's tooltip, in the
// order that names the right fix: no account (connect), every key refused (connect again), no CLI (rebuild).
const devinReadiness = async (store: DevinStore, program: () => Promise<string | undefined> = devinCli): Promise<DevinReadiness> => {
    const accounts = await store.credentials();
    if (accounts.length === 0) {
        return { ok: false, code: "subscription-required", detail: "Connect your Devin account in Sandbox ▸ Models to run Devin." };
    }
    if (!accounts.some((account) => account.refusedAt === undefined)) {
        return { ok: false, detail: "Devin no longer accepts this sandbox's sign-in. Connect your Devin account again in Sandbox ▸ Models." };
    }
    try {
        const binary = await program();
        return binary === undefined ? { ok: false, detail: DEVIN_CLI_MISSING } : { ok: true, binary };
    } catch (error) {
        return { ok: false, detail: `${DEVIN_CLI_MISSING} (${errorMessage(error)})` };
    }
};

// A turn the CLI refused as signed out: the key is dead (revoked, or the account gone), so the row is marked for a new
// sign-in and the turn says where that is, rather than the installed-agent advice to run a login command.
async function* refusedSignIn(store: DevinStore, accountId: string, events: AsyncIterable<AgentEvent>): AsyncGenerator<AgentEvent> {
    for await (const event of events) {
        if (event.kind === "error" && event.code === "acp-auth-required") {
            await store.refused(accountId);
            yield { kind: "error", message: "Devin no longer accepts this account's sign-in. Connect it again in Sandbox ▸ Models.", own: true };
            continue;
        }
        yield event;
    }
}

// What a Devin turn is planned from: the account store and catalog, and the ACP runtime that serves it.
type DevinPlanDeps = DoorToolsDeps & ServiceabilityDeps & Pick<Services, "acpAgent" | "devinModels" | "devinSessionsDir" | "devinStore">;

// A pinned account while it can still serve, else the one the sandbox's rule picks for the turn's model
// (placement.ts unnamedPlacement): on 2026-10-28 three SWE-1.6 subagents in a row went to the first connected account,
// whose weekly quota was spent, with three others free. A conversation's turn counts on the account it lands on from the
// moment it is placed (placement.ts notePlaced), so subagents started together spread over the accounts nothing has
// refused rather than all taking the first; a sealed request runs no turn, and counts nowhere.
const devinAccountOf = async (services: DevinPlanDeps, input: RoutedAgentTurn, sealed: boolean): Promise<StoredDevinAccount | undefined> => {
    const accounts = await liveDevinAccounts(services.devinStore);
    const placing = input.conversationId === undefined || sealed ? undefined : { conversationId: input.conversationId };
    if (input.account === undefined) {
        return unnamedPlacement(services, "devin", accounts, input.model, placing);
    }
    const account = accounts.find((entry) => entry.id === input.account);
    if (account !== undefined && placing !== undefined) {
        notePlaced(services, { ...placing, provider: "devin", model: input.model, account: account.id });
    }
    return account;
};

export const planDevinTurn = doorServed<DevinPlanDeps, ContainerCredential>(async (services, input, context) => {
    // The program comes down with the first turn that has an account and no program: Connect installs it beside the accounts
    // it signs in, and a runner's accounts were signed in at its parent.
    const readiness = await devinReadiness(services.devinStore, ensureDevinCli);
    if (!readiness.ok) {
        return { ok: false, ...opt("code", readiness.code), message: readiness.detail };
    }
    const account = await devinAccountOf(services, input, context.base.policy.sealed === true);
    if (account === undefined) {
        return { ok: false, message: "That Devin account is no longer connected. Pick another one, or connect it again in Sandbox ▸ Models." };
    }
    // Keeps the pinned model while offered, else the account's own default; the floor is no choice at all.
    const catalog = await services.devinModels.models();
    const model = input.model !== undefined && catalog.models.some((entry) => entry.id === input.model) ? input.model : catalog.default;
    const launch = devinLaunch(readiness.binary, account.apiKey, services.devinSessionsDir);
    const options = model === DEVIN_OWN_PICK ? {} : { model };
    return {
        ok: true,
        loop: (request) => refusedSignIn(services.devinStore, account.id, services.acpAgent(devinAgentId(account.id), launch, request, options)),
        request: { ...context.base, spec: { ...context.base.spec, model }, credential: { kind: "container" } },
        // The real account id, so usage and refusal frames name the connection that served.
        account: account.id,
        mounts: { warmSession: true, exchangeLimitMs: DEVIN_MCP_EXCHANGE_LIMIT_MS },
    };
});

const DEVIN_ADAPTER: AgentAdapter<"devin", DevinPlanDeps> = {
    runtime: "devin",
    // Serves helpers too (a commit subject, a title): the ACP loop reads `policy.sealed`.
    sealed: true,
    preflight: planDevinTurn,
    health: async (services) => {
        const readiness = await attemptProbe(() => devinReadiness(services.devinStore));
        if (readiness === undefined) {
            return healthUnknown();
        }
        return readiness.ok ? healthReady() : healthUnavailable(readiness.detail);
    },
    // Always true, as on the ACP floor: a session lives in the CLI's own store, which the warm process is asked at
    // resume time (acp-agent.ts); answering "gone" here would retire every session blindly.
    holdsSession: async (_services, _sessionId, execution) => {
        assertAgentExecutionContext(execution);
        return true;
    },
    held: acpHeld("Devin"),
};

// What the Devin module reads beyond its adapter: the account door's seams, and the auth root its pack wish is read from.
export type DevinProviderDeps = DevinPlanDeps & DevinAccountDeps & Pick<Services, "authRoot">;

export const devinProvider: ProviderModule<DevinProviderDeps> = {
    id: "devin",
    accounts: devinAccountDoor,
    adapters: [DEVIN_ADAPTER],
    catalog: (services) => services.devinModels.models(),
    // A key the CLI has not refused; the CLI's presence is the health probe's question, which names the rebuild.
    ready: async (services) => (await liveDevinAccounts(services.devinStore)).length > 0,
    engines: ["devin"],
    // Devin's CLI can't ship in a published image (no redistribution grant): Connect installs it into the engine store,
    // and an account on disk asks the owner's next rebuild to bake it. Reads the file-backed store, never a live probe.
    packs: async (services) => ((await readDevinCredentials(join(services.authRoot, "devin"))).length > 0 ? ["devin"] : []),
    secretEntries: async (services) =>
        (await services.devinStore.list()).map((account) =>
            providerAccountEntry("devin", "Devin", account.id, account.label, authStateRelPath("devin", `${account.id}.json`)),
        ),
};
