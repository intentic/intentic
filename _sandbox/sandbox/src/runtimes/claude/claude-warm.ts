import { errorMessage } from "@intentic/base/errors";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ProviderWarm, WarmReplay, WarmTurn } from "../../agent/providers/provider-module.js";
import type { HarnessCredential, TurnHooks, TurnSpec } from "../../agent/providers/agent-request.js";
import { SteeringQueue } from "../../agent/checkpoints/agent-steering.js";
import type { HarnessRequest } from "../../agent/run/harness/claude-code-runner.js";
import { refreshedPolicy } from "../../agent/run/harness/settings-hook-gate.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { shieldHarnessCredential } from "../../privacy/harness-route.js";
import { ensureFreshToken } from "../../agent/providers/claude/claude-credentials.js";
import { holdToken } from "../../agent/providers/claude/claude-relay.js";
import { agentExecutionScope, assertAgentExecution, requireRootAgentExecution, type AgentExecutionContext } from "../../workload/agent-execution.js";

// Keeping a Claude conversation's prompt cache warm: one forked, unsaved request on the subscription account that served
// the last turn, carrying that turn's prefix (system prompt, tools, model, reasoning) and a one-word prompt. The Claude
// Code loop turns `policy.keepWarm` into the refresh's own options (agent/run/harness/claude-code-runner.ts keepWarmOptions).
//
// A refresh resends the whole session the CLI keeps on disk, which holds every value as it really is (the gateway gives
// the runtime back what it masked), so it is routed exactly as a turn is: behind the privacy shield's gateway while the
// shield is on or watching, decided by the policy in force when the refresh goes, never by the one the turn ran under.
// Until 2026-10-12 it went straight to the provider whatever the shield said.

export type ClaudeWarmDeps = Pick<Services, "agent" | "claudeStore" | "agentExecution" | "privacyShield" | "runnerParent">;

// What a refresh says; the model reads it, answers in a word, and nothing of it is saved.
export const KEEP_WARM_PROMPT = "Automated prompt-cache refresh, not a message from the user. Reply with only: ok";

const HOUR_MS = 3_600_000;

// Anthropic's price multipliers on base input: a read costs 0.1x, a write 2x under the 1h TTL and 1.25x under 5m.
const READ_COST = 0.1;
const writeCost = (ttlMs: number): number => (ttlMs >= HOUR_MS ? 2 : 1.25);

/** Refreshes one hold may spend: half of what a cold resume rewrites, the other half left for each refresh's own tail. */
const claudeWarmBudget = (ttlMs: number): number => Math.floor((writeCost(ttlMs) - READ_COST) / READ_COST / 2);

// Which of the turn's words-and-place a refresh sends again: what shapes the cached prefix, and what its cost is read
// by. Every field is named, so one added to TurnSpec does not compile until it is decided here. It was a list of the
// replayed ones alone until 2026-12-22, and `stablePrompt` was added past it: each such turn's refresh was built on
// another system prompt than its turn and ended the hold it was sent for, with the cache read whole.
const REPLAYED = {
    cwd: true,
    ownCheckout: true,
    model: true,
    effort: true,
    thinking: true,
    fast: true,
    systemPromptMode: true,
    systemPrompt: true,
    systemAppend: true,
    contextTrim: true,
    // Both choose which guidance the system prompt carries (prompt/system-prompt.ts promptInputOf).
    stablePrompt: true,
    guidanceOnDemand: true,
    // The profile decides which built-ins the CLI lists and how its skill listing is cut (run/decide/profile-loop.ts),
    // scaled to the declared window; a local server's timeouts hold for a refresh as for a turn.
    harnessProfile: true,
    declaredWindow: true,
    timeouts: true,
    // A fresh session's every turn keeps ReportFindings in its tool list (review-findings.ts reviewTurn), so its refresh
    // must too; a `/code-review` turn's refresh warms the plain list the next turn sends.
    reviewScope: true,
    // Where the session's spend so far is read (run/carried-cost.ts), which the refresh's own result counts again, and
    // what mounts the context-prune tool (run/harness/prune/context-prune.ts), one of the prefix's.
    sessionStore: true,
    // What the turn did or was, none of it in the prefix: its words, its conversation, its steering, its own limits.
    prompt: false,
    notes: false,
    command: false,
    attachments: false,
    conversationId: false,
    spawnDepth: false,
    resumeAt: false,
    turnCapMs: false,
    meterLine: false,
    steering: false,
    // A refresh is over in seconds and starts nothing worth going on with (agent/run/held).
    held: false,
    // Set by the refresh itself (refreshRequest): the session the turn left, and a namespace of its own.
    sessionId: false,
    isolation: false,
} as const satisfies Record<keyof TurnSpec, boolean>;

type WarmSpec = Pick<TurnSpec, { [Field in keyof typeof REPLAYED]: (typeof REPLAYED)[Field] extends true ? Field : never }[keyof typeof REPLAYED]>;

const warmSpec = (spec: TurnSpec): WarmSpec =>
    // SAFETY: the fields kept are the ones WarmSpec picks, by the same table, each with the value TurnSpec typed.
    Object.fromEntries(Object.entries(spec).filter(([field, value]) => value !== undefined && REPLAYED[field as keyof TurnSpec])) as WarmSpec;

// Everything one refresh is built from. The policy and tools travel whole since they are the prefix's tool list and the
// system prompt's facts, less a project MCP server written since (refreshedPolicy), and every tool call is refused; of the hooks only the card seam the permission gate needs.
interface ClaudeWarmRecipe {
    readonly spec: WarmSpec;
    readonly placement: HarnessRequest["spec"]["isolation"];
    readonly policy: HarnessRequest["policy"];
    readonly tools: HarnessRequest["tools"];
    readonly cards: TurnHooks["cards"];
    readonly account: string;
    readonly sessionId: string;
    readonly anchor: WarmTurn["anchor"];
    // Whose session it is, for the shield alone (a grant made for this conversation, its log); the refresh itself is
    // attached to no conversation.
    readonly conversationId: string | undefined;
}

// The refresh request: the recipe forked from its session under a fresh token, routed as the shield says, in a namespace
// of its own when the turn had one, attached to no conversation.
const refreshRequest = (
    recipe: ClaudeWarmRecipe,
    execution: AgentExecutionContext,
    credential: HarnessCredential,
    isolation: TurnSpec["isolation"],
    signal: AbortSignal,
): HarnessRequest => ({
    execution,
    spec: {
        ...recipe.spec,
        prompt: KEEP_WARM_PROMPT,
        sessionId: recipe.sessionId,
        steering: new SteeringQueue(),
        ...opt("isolation", isolation),
    },
    policy: { ...recipe.policy, keepWarm: true },
    tools: recipe.tools,
    hooks: { cards: recipe.cards },
    credential,
    signal,
});

async function* sendRefresh(deps: ClaudeWarmDeps, recipe: ClaudeWarmRecipe, signal: AbortSignal): AsyncGenerator<AgentEvent> {
    // The recorded turn context has already been released. Every refresh independently reads protected policy; the
    // existing root anchor factory is guarded before it runs, never used to build an unprivileged replacement.
    const admission = await deps.agentExecution.admit();
    const gate = agentExecutionScope(deps.agentExecution, admission);
    const scope = agentExecutionScope(deps.agentExecution, admission);
    try {
        const gateContext = gate.acquire({ localCwd: recipe.spec.cwd });
        requireRootAgentExecution(gateContext, "Claude cache refresh");
        const token = await (async (): Promise<string | undefined> => {
            const parent = deps.runnerParent.current;
            if (parent === undefined) {
                return await ensureFreshToken(deps.claudeStore, recipe.account);
            }
            try {
                const resolved = await parent.resolve({ agent: "claude", account: recipe.account, ...opt("model", recipe.spec.model) });
                return resolved.ok ? resolved.credentials.oauthToken : undefined;
            } catch {
                return undefined;
            }
        })();
        if (token === undefined) {
            yield { kind: "error", message: "The account is signed out." };
            return;
        }
        // A policy that cannot be read refuses the refresh, as it refuses a turn, rather than sending it unshielded.
        let credential: HarnessCredential;
        try {
            credential = await shieldHarnessCredential(
                deps.privacyShield,
                { kind: "claude-oauth", token },
                { provider: "claude", conversationId: recipe.conversationId, account: recipe.account },
            );
        } catch (error) {
            yield { kind: "error", message: `The privacy shield's policy could not be read, so the cache was not refreshed. ${errorMessage(error)}`.trim() };
            return;
        }
        requireRootAgentExecution(gateContext, "Claude cache refresh");
        const release = holdToken(token);
        try {
            const anchor = recipe.placement?.anchor === undefined ? undefined : await recipe.anchor(recipe.placement.plan);
            const isolation = recipe.placement === undefined ? undefined : { plan: recipe.placement.plan, ...opt("anchor", anchor) };
            const execution = scope.acquire({ localCwd: recipe.spec.cwd, ...opt("isolation", isolation) });
            const policy = await refreshedPolicy({ spec: { cwd: recipe.spec.cwd, ...opt("isolation", isolation) }, policy: recipe.policy });
            yield* deps.agent(refreshRequest({ ...recipe, policy }, execution, credential, isolation, signal));
        } finally {
            release();
        }
    } finally {
        try { scope.dispose(); }
        finally {
            try { gate.dispose(); }
            finally { deps.agentExecution.close(admission); }
        }
    }
}

/** A settled turn's refresh, or undefined for one no refresh can spend: only a stored subscription account's token can. */
export const claudeKeepable = (deps: ClaudeWarmDeps, turn: WarmTurn): WarmReplay | undefined => {
    const { request, account, sessionId, anchor } = turn;
    if (request.credential.kind !== "claude-oauth") {
        return undefined;
    }
    assertAgentExecution(request.execution, request.spec);
    requireRootAgentExecution(request.execution, "Claude cache refresh", request.spec.cwd);
    const recipe: ClaudeWarmRecipe = {
        spec: warmSpec(request.spec),
        placement: request.spec.isolation,
        policy: request.policy,
        tools: request.tools,
        cards: request.hooks.cards,
        account,
        sessionId,
        anchor,
        conversationId: request.spec.conversationId,
    };
    return { model: request.spec.model, send: (signal) => sendRefresh(deps, recipe, signal) };
};

export const claudeWarm: ProviderWarm<ClaudeWarmDeps> = { keepable: claudeKeepable, budget: claudeWarmBudget };
