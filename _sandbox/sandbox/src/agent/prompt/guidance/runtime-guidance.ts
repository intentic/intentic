import { type FleetReadDeps, fleetPressure } from "../../../runners/fleet-advice.js";
import { opt } from "../../../opt.js";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { CAPABILITY_KIND_TRAITS } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import { ANONYMOUS_BROWSER_SERVER, ROUTED_BROWSER_SERVER } from "../../../browser/tools/browser-servers.js";
import { browserOutputDir } from "../../../browser/cast/browser-artifacts.js";
import type { Services } from "../../../composition.js";
import { DESKTOP_SERVER } from "../../../desktop/desktop-tools.js";
import { DEVICES_SERVER } from "@intentic/sandbox-contract/policy/devices/device-tools";
import type { ArmPlan } from "../../providers/adapter.js";
import type { AgentRequest } from "../../providers/agent-request.js";
import { guidanceBlock, type GuidanceFacts, otherRuntime } from "../guidance.js";
import { surroundingsNote } from "../surroundings.js";
import { withRuntimeGuidance } from "../system-prompt.js";
import { tmuxRunEnabled } from "../../tools/agent-terminals.js";
import { mountedServers } from "../../tools/agent-tools.js";

/* THE GUIDANCE A RUNTIME OTHER THAN THE CLAUDE CODE LOOP IS TOLD, FROM WHAT ITS ARM MOUNTED.

   The Claude Code loop composes its guidance from the request it is handed (system-prompt.ts sdkSystemPrompt). Every
   other loop's guidance was composed before its arm mounted anything, so it could only say what holds for a turn that
   mounted nothing: three browsers, the owner's computers and their own browser reached OpenCode and Codex turns with not
   a word about which is which (2026-10-25). Composed here instead, once the arm has answered, from its request: the
   server names it mounted are the facts, read the same way for every runtime, so nothing reaches one loop and is kept
   from another. */

export type RuntimeGuidanceDeps = Pick<Services, "hostReach" | "webextReach" | "phoneReach" | "workspace" | "conversations"> & FleetReadDeps;

// The daemon's own servers a turn may hold (runtimes/daemon-tools/daemon-servers.ts).
const UI_SERVER = "ui";
const WATCH_SERVER = "watch";
const SUBAGENTS_SERVER = "subagents";
const TERMINAL_SERVER = "terminal";
const AUDIO_SERVER = "audio";
const CAMERA_SERVER = "camera";

// The loops whose shell runs through the terminal panel and files a command it hands back still running as a job: Codex's
// command and Pi's bash through the one judged runner (runtimes/decorators/shell-line.ts), OpenCode's through its shell
// door (runtimes/opencode/shell/opencode-shell.ts). An ACP agent's terminal is handed tmux-run's own words instead.
const SHELL_JOB_RUNTIMES: ReadonlySet<AgentCapabilities["runtime"]> = new Set(["codex", "pi", "opencode", "opencode-gemini"]);

// Whether this turn's long commands come back as jobs: its loop files them, its shell runs in the panel, and it has a
// conversation to deliver a job's end to.
const filesShellJobs = (capabilities: AgentCapabilities, request: AgentRequest): boolean =>
    SHELL_JOB_RUNTIMES.has(capabilities.runtime) && capabilities.terminals && tmuxRunEnabled() && request.hooks.backgroundJobs !== undefined;

export interface RuntimeGuidanceTurn {
    readonly capabilities: AgentCapabilities;
    readonly request: AgentRequest;
    // The role's narrowed manifest, the one the arm mounted the owner's computers, browsers and phones from.
    readonly granted: readonly Capability[];
    // The owner's `chatPages` switch: the `ui` server offers the page tools only with it on.
    readonly chatPages: boolean;
    // The conversation the turn belongs to, whose session the "Connected right now" note is kept for.
    readonly conversationId: string | undefined;
    // The role's `browser` power: whether the one `browser` server's default owner is the credential-free browser, for an
    // arm whose request carries no port map to read it off. Absent reads as allowed, as an unroled turn is.
    readonly anonymousBrowser?: boolean;
    // The role's `shell` power: without it the `watch` server takes no check. Absent reads as allowed.
    readonly shell?: boolean;
}

// Who stands behind the one `browser` server (browser-tools.ts): read off the arm's browser facts where it set them, else
// off the role and the granted cards, as the arms that hand their runtime no port map leave them.
const browsersBehind = (turn: RuntimeGuidanceTurn, mounted: boolean): Pick<GuidanceFacts, "anonymousBrowser" | "browserAccounts"> => {
    const { browserPorts, browserAccounts } = turn.request.tools;
    const signedIn = turn.granted.some((capability) => CAPABILITY_KIND_TRAITS[capability.kind].sandboxBrowser);
    return {
        anonymousBrowser: mounted && (browserPorts === undefined ? turn.anonymousBrowser !== false : browserPorts[ANONYMOUS_BROWSER_SERVER] !== undefined),
        browserAccounts: mounted && (browserAccounts === undefined ? signedIn : Object.keys(browserAccounts).length > 0),
    };
};

/** The facts this turn's guidance reads, from the servers its arm mounted. */
const runtimeGuidanceFacts = async (deps: RuntimeGuidanceDeps, turn: RuntimeGuidanceTurn): Promise<GuidanceFacts> => {
    const { capabilities, request, granted } = turn;
    const mounted = mountedServers(request.tools);
    const held = new Set(request.tools.reachLoaders ?? []);
    const browsers = mounted.has(ROUTED_BROWSER_SERVER);
    const [rawHostDevices, ownBrowsers, ownPhones, pressure] = await Promise.all([
        deps.hostReach(granted),
        deps.webextReach(granted),
        deps.phoneReach(granted),
        // allow(silent-catch): the paragraph is advice; a fleet that cannot be read leaves the turn as it was.
        fleetPressure(deps).catch(() => undefined),
    ]);
    const hostDevices =
        rawHostDevices === undefined ? undefined : held.has(DEVICES_SERVER) ? { ...rawHostDevices, onDemand: true } : rawHostDevices;
    const reachLoaders = request.tools.reachLoaders;
    return {
        // How this runtime's tool list spells an MCP tool, as its arm said (TurnTools.mcpToolPrefix); absent is `mcp__<server>__<tool>`.
        runtime: otherRuntime(capabilities.secrets, request.tools.mcpToolPrefix, filesShellJobs(capabilities, request)),
        unattended: request.policy.unattended === true,
        spawned: (request.spec.spawnDepth ?? 0) > 0,
        ...opt("onDemand", request.spec.guidanceOnDemand),
        away: request.policy.away,
        proceed: request.policy.proceed === true,
        ...opt("posture", request.policy.posture),
        ...opt("handsOff", request.policy.handsOff),
        browserOutputDir: browsers ? browserOutputDir(deps.workspace.root) : undefined,
        ...browsersBehind(turn, browsers),
        desktop: mounted.has(DESKTOP_SERVER) || held.has(DESKTOP_SERVER),
        diagnostics: request.tools.diagnostics === true,
        audio: mounted.has(AUDIO_SERVER) || held.has(AUDIO_SERVER),
        camera: mounted.has(CAMERA_SERVER) || held.has(CAMERA_SERVER),
        ...opt("reachLoaders", reachLoaders !== undefined && reachLoaders.length > 0 ? reachLoaders : undefined),
        pages: turn.chatPages && mounted.has(UI_SERVER),
        // The terminal hand-off, where the door mounted it (daemon-servers.ts terminalServer).
        terminal: mounted.has(TERMINAL_SERVER),
        uiAsk: mounted.has(UI_SERVER),
        watch: mounted.has(WATCH_SERVER) && turn.shell === false ? "later" : mounted.has(WATCH_SERVER),
        subagents: mounted.has(SUBAGENTS_SERVER),
        hostDevices,
        ownBrowsers,
        ownPhones,
        ...opt("fleetPressure", pressure),
    };
};

/**
 * The arm's plan with this product's guidance placed in its request, for a runtime other than the Claude Code loop; the
 * plan as it came for that loop, which composes its own.
 */
export const withComposedGuidance = async (
    deps: RuntimeGuidanceDeps,
    plan: ArmPlan,
    turn: Omit<RuntimeGuidanceTurn, "request"> & { readonly compacted: boolean },
): Promise<ArmPlan> => {
    if (turn.capabilities.runtime === "claude-code") {
        return plan;
    }
    const { spec } = plan.request;
    const facts = await runtimeGuidanceFacts(deps, { ...turn, request: plan.request });
    const stable = spec.stablePrompt === true;
    const guidance = guidanceBlock(facts, stable);
    // Under a stable prompt the volatile half rides the message, and only when it moved since this session was told.
    const surroundings = stable
        ? surroundingsNote(deps.conversations, turn.conversationId, { fresh: spec.sessionId === undefined || turn.compacted }, facts)
        : undefined;
    return { ...plan, request: { ...plan.request, spec: withRuntimeGuidance(spec, turn.capabilities, guidance, surroundings) } };
};
