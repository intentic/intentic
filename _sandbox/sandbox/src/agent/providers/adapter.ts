import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { PrivacyBypass, PrivacyRefusal } from "@intentic/sandbox-contract/schemas/privacy-egress";
import type { AgentProvider, RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { TurnRole } from "../../roles/roles.js";
import type { SteeringQueue } from "../checkpoints/agent-steering.js";
import type { TurnTrim } from "../prompt/window/context-trim.js";
import type { HeldEngine } from "../run/held/held-engine.js";
import type { MainCatchUp } from "../run/main-catch-up.js";
import { opt } from "../../opt.js";
import type { ChildSupervisor } from "../subagents/children.js";
import type { ScriptRunDoor } from "../subagents/workflows/script-runs.js";
import type { AgentRequest, TurnBase, TurnCredential, TurnSpec, TurnTools } from "./agent-request.js";
import { assertAgentExecution, type AgentExecutionContext } from "../../workload/agent-execution.js";

// The seam every agent runtime sits behind, and everything that crosses it: what the planner hands an arm (TurnContext),
// what the arm answers (TurnArmPlan), and the adapter itself. The planner imports this file; nothing here imports back.

// Health constructors and the probe wrapper live beside the type they build. One `now` per answer, so `checkedAt` marks
// the probe's own moment.
const now = (): number => Date.now();
export const healthReady = (): AdapterHealth => ({ state: "ready", checkedAt: now() });
export const healthUnavailable = (detail: string): AdapterHealth => ({ state: "unavailable", detail, checkedAt: now() });
// A probe that could not run; distinct from unavailable, so it does not grey out a usable provider.
export const healthUnknown = (): AdapterHealth => ({ state: "unknown", checkedAt: now() });

// Runs a probe's one fallible call, mapping any failure to undefined. Try/catch rather than `.catch()`: a synchronous
// throw produces no promise for `.catch` to attach to and would otherwise escape as an unhandled rejection.
export const attemptProbe = async <T>(fn: () => Promise<T> | T): Promise<T | undefined> => {
    try {
        return await fn();
    } catch {
        return undefined;
    }
};

export interface AdapterHealth {
    // "unknown" is a real answer, not a failure; surfaces treat it as available-but-unverified.
    readonly state: "ready" | "unavailable" | "unknown";
    // Why it cannot serve, in the user's terms; absent when ready.
    readonly detail?: string;
    // When the probe ran, in ms since epoch.
    readonly checkedAt: number;
}

export type TurnRefusal = {
    readonly ok: false;
    // The machine-readable discriminator the UI keys off (AgentEvent's `error`); absent on plain failures.
    readonly code?: Extract<AgentEvent, { kind: "error" }>["code"];
    readonly message: string;
    // `sandbox-memory-low` only: the cgroup reading behind it, so the refusal can offer the raise rather than
    // describe it. Rides the refusal onto the error frame of the same name.
    readonly memory?: Extract<AgentEvent, { kind: "error" }>["memory"];
    // The account the refusal is about, where the arm resolved one; rides onto the error frame.
    readonly account?: string;
    // A privacy refusal only: the route the shield refused (PrivacyRefusal.route); rides onto the error frame.
    readonly privacyRoute?: PrivacyBypass;
};

/** The privacy shield's refusal as a turn's: coded as the shield's, its route carried, in the shield's own sentence. */
export const privacyTurnRefusal = (refusal: PrivacyRefusal): TurnRefusal => ({
    ok: false,
    code: "privacy-unshielded",
    message: refusal.sentence,
    ...opt("privacyRoute", refusal.route),
});

// What one runtime's arm answers when it serves: the request it planned, and its loop bound to everything in that request
// but the words, which are all the route may still change. Nothing about experiments or the preamble.
export interface ArmPlan {
    readonly ok: true;
    // `tools`: the request's, where the turn's agent reaches them another way than planned (agent/run/held/relay).
    readonly run: (spec: TurnSpec, tools?: TurnTools) => AsyncGenerator<AgentEvent>;
    // The provider account serving this turn, stamped onto usage/rate-limit frames and the activity log;
    // undefined for a container-env credential or an untracked translator subscription.
    readonly account?: string;
    readonly request: AgentRequest;
    // Gives back what the arm leased for its loop. The loop does it as it ends; a plan dropped before it ran is dropped
    // through this. Absent where nothing is leased.
    readonly release?: () => void;
    // Its agent is not to outlive the daemon, though its runtime's do (agent/run/held): it is no turn's own.
    readonly unheld?: true;
}

export type TurnArmPlan = TurnRefusal | ArmPlan;

// Pairs a loop with a request carrying a credential that loop spends, checked here where the arm builds it.
export const armPlan = <C extends TurnCredential>(
    loop: (request: AgentRequest<C>) => AsyncGenerator<AgentEvent>,
    request: AgentRequest<C>,
    account?: string,
): ArmPlan => {
    const execution = request.execution;
    return {
        ok: true,
        run: (spec, tools = request.tools) => {
            assertAgentExecution(execution, spec);
            return loop({ ...request, execution, spec, tools });
        },
        ...opt("account", account),
        request,
    };
};

// What the route has already resolved before a provider can be picked: the request every arm builds on, the turn's two
// cwds (see runTurn), and the seams only some arms use.
export interface TurnContext {
    readonly base: TurnBase;
    // Its agent is at work already, started by an earlier daemon on this account (run/held): planned for its tools and
    // gates alone, so it is neither moved to another account nor held at the door.
    readonly takenOver?: true;
    // Workspace-relative attachments, already resolved to absolute paths and escape-checked by the route.
    readonly attachmentPaths: readonly string[];
    // The tree as the daemon reaches it; anything the daemon itself touches (the dependency probe) must
    // use this, not effectiveCwd.
    readonly localCwd: string;
    // The workspace root as the agent sees it; what a session id is looked up against.
    readonly effectiveCwd: string;
    readonly cliEnv: Record<string, string>;
    // Mid-turn steering, present only where the runtime declares it (capabilitiesOf().steering).
    readonly steering: SteeringQueue | undefined;
    // Resolved once above the provider split; optional only for a focused caller that invokes an arm directly.
    readonly settings?: SandboxSettings;
    readonly conversationTurns?: number;
    // Whether the CLI defers connected tools' schemas behind its tool search (decide/turn-premise.ts); undefined leaves
    // the CLI's own rule.
    readonly toolSearch?: boolean;
    // Only the hot tools of the daemon's own servers loaded, the rest deferred behind that tool search
    // (engines/tool-loading.ts); undefined loads them all.
    readonly toolHotSet?: boolean;
    // Whether the agent is offered the tool that clears tool results from its own context (run/harness/prune/context-prune.ts);
    // the Claude Code loop only.
    readonly contextPrune?: boolean;
    // The CLI compacted this conversation's session since its last turn: what the history said before is a summary now.
    readonly compacted?: boolean;
    // What the model's declared window will not pay for (context-trim.ts), resolved once above everything that reads
    // it. Absent means the window is unknown or large enough, which is every model outside a local one's card.
    readonly contextTrim?: TurnTrim;
    // How much harness the turn gets (contract models/harness/harness-profile.ts), resolved once by planning (turn-premise.ts)
    // and read by every arm as it mounts; absent is the context built before a turn is planned, and reads as the full one.
    readonly harnessProfile?: HarnessProfile;
    // Who the turn is and what it may do, resolved once by planTurn; absent on the context the route builds before a
    // card is read.
    readonly role?: TurnRole;
    // Re-takes the pre-turn rebase while parked on a card; isolated, harness-only turns, since only the harness's cards
    // park long enough to need it.
    readonly resync?: () => Promise<AgentEvent | undefined>;
    // Keeps the turn on a main line that moves under it (run/main-catch-up.ts); isolated, harness-only turns like `resync`.
    readonly catchUp?: MainCatchUp;
    // Child-agent supervision, injected by agent.routes like `resync`; absent for a conversationless turn or a focused
    // caller with no route.
    readonly children?: ChildSupervisor;
    // Workflow runs this conversation may start and follow (script-runs.ts), beside its children and on the same terms.
    readonly workflows?: ScriptRunDoor;
}

// One runtime's implementation of the seam. `R` is pinned per adapter so the table can map runtime to adapter without a
// cast, and `D` is what the adapter reads of the daemon: named per runtime, handed in by whoever holds more.
export interface AgentAdapter<R extends AgentCapabilities["runtime"], D> {
    readonly runtime: R;
    // Gate the credential, resolve the model, and assemble the request, or refuse. `granted` is the role's narrowed
    // capability manifest; shared so an arm cannot mount what the role did not grant.
    // `input` has its provider and loop named: routed at the door it came in through (withRuntimeDefaults).
    readonly preflight: (deps: D, input: RoutedAgentTurn, context: TurnContext, granted: readonly Capability[]) => Promise<TurnArmPlan>;
    // Cheap and cached; never on the turn's path.
    readonly health: (deps: D) => Promise<AdapterHealth>;
    // The same answer for one provider this runtime serves, where providers on it can differ (a loop hosting other
    // providers' routes): filed under pairHealthKey(runtime, provider) beside `health`. Absent, `health` speaks for every
    // provider the runtime serves.
    readonly hostHealth?: (deps: D, provider: AgentProvider) => Promise<AdapterHealth>;
    // Whether this runtime still holds `sessionId` in the admitted execution view, from the store rather than the id's
    // existence. Process-capable probes must enter that view or refuse; a string cwd is not execution authority.
    readonly holdsSession: (deps: D, sessionId: string, execution: AgentExecutionContext) => Promise<boolean>;
    // This runtime's arm and loop honour `policy.sealed` (agent-request.ts): a helper's request, no tools, no session,
    // answered once. Absent, nothing sealed is sent to it, since a loop that ignored the flag would run with its tools.
    readonly sealed?: true;
    // How this runtime's agents outlive the daemon (agent/run/held). Absent, they end with it and their turns run again.
    readonly held?: HeldEngine;
}
