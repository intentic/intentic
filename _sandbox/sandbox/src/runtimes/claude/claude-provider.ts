import { join } from "node:path";
import type { Logger } from "pino";
import { attemptProbe, type AgentAdapter, healthReady, healthUnavailable, healthUnknown } from "../../agent/providers/adapter.js";
import { authStateRelPath, type ProviderModule, providerAccountEntry } from "../../agent/providers/provider-module.js";
import { type HarnessPlanDeps, planHarnessTurn } from "../../agent/run/harness/harness-plan.js";
import type { Services } from "../../composition.js";
import type { Config } from "../../env.config.js";
import { type ClaudeStore, fileClaudeStore } from "../../agent/providers/claude/claude-credentials.js";
import { startClaudeRefresh } from "../../agent/providers/claude/claude-refresh.js";
import { type ClaudeCatalog, createClaudeCatalog } from "./claude-models.js";
import { type ClaudeSeatStore, fileClaudeSeatStore } from "../../agent/providers/claude/claude-seats.js";
import { type ClaudeSeatCheck, claudeSeatProbe, createClaudeSeatCheck } from "../../agent/providers/claude/claude-seat-check.js";
import type { ProviderRefusalStore } from "../../usage/provider-refusals.js";
import { claudeHeadroomSource } from "../../agent/providers/claude/claude-usage.js";
import type { HeadroomSource } from "../../usage/headroom.js";
import type { AnswerWatch } from "../../usage/drift/answer-vocabulary.js";
import { type ClaudeAccountDeps, claudeAccountDoor } from "./claude-accounts.js";
import { claudeWarm, type ClaudeWarmDeps } from "./claude-warm.js";
import { assertAgentExecutionContext } from "../../workload/agent-execution.js";
import { stallGuarded } from "../decorators/stall-guard.js";

// Everything Claude contributes to the daemon (listed in runtimes/runtime-table.ts). Claude is the anchor module:
// its adapter is the Claude Code loop, which also serves Kimi and the routed providers under the claude-code harness.

export interface ClaudeSlice {
    // Claude subscription accounts, one <id>.json per account under .intentic/secrets/auth/claude.
    readonly claudeStore: ClaudeStore;
    // Accounts an org switched Claude Code off for (claude/seats.json); apart, since the record rewrites whole.
    readonly claudeSeats: ClaudeSeatStore;
    // The way back for a seat mark: a rationed probe of a marked account, which lifts the mark once access is back.
    readonly claudeSeatCheck: ClaudeSeatCheck;
    // Claude's model catalog, held directly too so this module's row and the account routes share one instance.
    readonly claudeModels: ClaudeCatalog;
}

export const createClaudeSlice = (input: {
    readonly config: Config;
    readonly authRoot: string;
    readonly workspaceRoot: string;
    readonly logger: Logger;
    // Composed in the providers slice, after this one: read per call.
    readonly providerRefusals: () => ProviderRefusalStore;
}): ClaudeSlice => {
    const claudeStore = fileClaudeStore(join(input.authRoot, "claude"), input.logger);
    const claudeSeats = fileClaudeSeatStore(join(input.authRoot, "claude", "seats.json"), input.logger);
    return {
        claudeStore,
        claudeSeats,
        claudeSeatCheck: createClaudeSeatCheck({ seats: claudeSeats, refusals: input.providerRefusals, probe: claudeSeatProbe(claudeStore), logger: input.logger }),
        claudeModels: createClaudeCatalog(claudeStore, input.config, input.workspaceRoot, join(input.authRoot, "claude", "models.json"), undefined, undefined, input.logger),
    };
};

// Claude's half of the headroom service: every account's usage read, checked against what the catalog says it serves. A
// read refused in its organisation's words is only a hint the seat is off, which the seat check's own probe decides.
export const claudeHeadroom = (claude: ClaudeSlice, watch: AnswerWatch): HeadroomSource =>
    claudeHeadroomSource(claude.claudeStore, fetch, async (id) => (await claude.claudeModels.models(id)).models, watch, (id) => {
        void claude.claudeSeatCheck.recheck(id, { hinted: true });
    });

// What the Claude Code loop's adapter reads: the harness arm's own deps, and the stores its probes ask.
export type ClaudeCodeDeps = HarnessPlanDeps & Pick<Services, "claudeStore" | "config" | "sessions">;

// The Claude Code loop has no watchdog of its own: a CLI gone silent with nothing open is ended by the stall guard and
// re-run on backoff as an outage. Laid over the deps' loop rather than the slice's, since agent/ may not import it.
const stallGuardedLoop = <T extends Pick<Services, "agent">>(services: T): T => ({
    ...services,
    agent: (request: Parameters<Services["agent"]>[0]) =>
        stallGuarded(request, services.agent, {
            local: request.spec.timeouts === "local",
            said: (why) => `Claude Code stopped responding: ${why}. It was stopped; send again to retry.`,
        }),
});

const CLAUDE_CODE_ADAPTER: AgentAdapter<"claude-code", ClaudeCodeDeps> = {
    runtime: "claude-code",
    // Serves helpers too: the harness arm and the Claude Code loop read `policy.sealed` (harness-plan.ts, agent.ts).
    sealed: true,
    preflight: (services, input, context, installed) => planHarnessTurn(stallGuardedLoop(services), input, context, installed),
    // In-process (Agent SDK, no CLI binary), so only a credential can be missing, and which one depends on the turn.
    // Answers the weaker question the picker needs: is any way in configured.
    health: async (services) => {
        if (services.config.anthropicApiKey !== "" || services.config.translator.url !== "") {
            return healthReady();
        }
        const accounts = await attemptProbe(() => services.claudeStore.list());
        if (accounts === undefined) {
            return healthUnknown();
        }
        return accounts.length > 0 ? healthReady() : healthUnavailable("Connect your Claude subscription in Sandbox ▸ Agent.");
    },
    holdsSession: async (services, sessionId, execution) => {
        // A daemon-side read of the shared store. A domain's HOME links that same store (workload/domain/agent-home.ts), so the
        // answer holds for a turn in either mode; the context still has to be a live one.
        assertAgentExecutionContext(execution);
        return services.sessions.exists(execution.cwd, sessionId);
    },
};

// What the Claude module reads beyond its adapter: the catalog it serves and the account door's stores.
export type ClaudeProviderDeps = ClaudeCodeDeps & ClaudeAccountDeps & ClaudeWarmDeps & Pick<Services, "claudeModels">;

export const claudeProvider: ProviderModule<ClaudeProviderDeps> = {
    id: "claude",
    accounts: claudeAccountDoor,
    adapters: [CLAUDE_CODE_ADAPTER],
    catalog: (services) => services.claudeModels.models(),
    // A stored account, else the container credential; the same two rungs health takes, minus the translator (routed
    // only).
    ready: async (services) =>
        (await services.claudeStore.list()).length > 0 || services.config.claudeCodeOauthToken !== "" || services.config.anthropicApiKey !== "",
    boot: (services, role) => {
        // Rotates tokens on a quiet timer so a burst of turn starts doesn't trigger the refresh together.
        if (role.roots) {
            startClaudeRefresh(services.claudeStore);
        }
    },
    // The one provider whose cache a subscription turn can keep warm (claude-warm.ts).
    warm: claudeWarm,
    secretEntries: async (services) =>
        (await services.claudeStore.list()).map((account) =>
            providerAccountEntry("claude", "Claude", account.id, account.label, authStateRelPath("claude", `${account.id}.json`)),
        ),
};
