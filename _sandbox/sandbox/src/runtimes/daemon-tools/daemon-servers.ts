import { join } from "node:path";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { jsExecutionServer } from "../../execution/js-tool.js";
import { JS_SUBJECT } from "../../guard/command-guard.js";
import { sealedDoor } from "../../guard/outside-results.js";
import { GATE_SERVER, gateServer } from "./policy-gate-server.js";
import { policyLimitsOf } from "./policy-gate.js";
import { fileRefusalOf } from "../../roles/role-scope.js";
import type { TurnRole } from "../../roles/roles.js";
import type { SecretAccess } from "../../secrets/secret-access.js";
import type { TurnContext } from "../../agent/providers/adapter.js";
import { checkHooksOf, type HarnessHooksDeps } from "../../agent/run/harness/harness-hooks.js";
import type { TurnHooks, TurnTools } from "../../agent/providers/agent-request.js";
import {
    accountsFactoryFor,
    audioServerFor,
    blocksServerFor,
    cameraServerFor,
    phonesServerFor,
    depsServerFor,
    diagnosticsServerFor,
    type HarnessServersDeps,
    imagesServerFor,
    pagesOffered,
    secretsServerFor,
    subagentsServerFor,
    turnSecretAccess,
    watchServerFor,
} from "../../agent/run/harness/harness-servers.js";
import { opt } from "../../opt.js";
import type { AgentTool } from "../../agent/tools/agent-tools.js";
import { uiServer } from "../../agent/pages/ui-server.js";
import { sdkServerDoor } from "./sdk-door.js";
import type { TurnRemoteTools } from "../../agent/tools/turn-tools.js";
import type { InProcessServer } from "../../agent/tools/turn-mounts.js";
import { createTurnRelay, type TurnRelay } from "./turn-relay.js";
import { ownedAgentSession, terminalHelpServer } from "../../terminal/terminal-help.js";
import { tmuxRunEnabled } from "../../agent/tools/agent-terminals.js";
import { terminalMounted } from "../../agent/prompt/system-prompt.js";
import type { Services } from "../../composition.js";
import { conversationProfile } from "../../conversations/registry/agents-store.js";
import { deliverWake } from "../../seams/wake-delivery.js";
import { pageMediaKeyPath } from "../../workspace/files/stored/stored-page-media.js";
import { outputHoldout } from "../../agent/run/decide/experiments.js";

// The daemon's own tools for a runtime that is not the Claude Code loop: the same servers that loop mounts in-process
// (harness-servers.ts, agent.ts), built for this turn, held to the same role decisions, and served through the MCP door
// on the turn's own lease (sdk-door.ts), so Codex, OpenCode, an ACP agent, Devin or Pi reach them as the HTTP MCP servers
// they already read. What only exists once the loop runs (its stream, its watchdog, its gate) arrives through the turn's
// relay (turn-relay.ts). A runtime's adapter takes them by stating its arm (door-tools.ts `doorServed`).

export type DaemonServersDeps = HarnessServersDeps & HarnessHooksDeps & Pick<Services, "turns">;

export interface DaemonServersTurn {
    readonly input: AgentTurn;
    readonly context: TurnContext;
    // Resolved by planTurn; the open fallback a planner already uses when absent is its own to pass.
    readonly role: TurnRole;
    // The role's narrowed capability manifest, the same one turnToolsOf was given.
    readonly granted: readonly Capability[];
    // The owner's settings: `chatPages` offers the page tools, the rules give the turn's end-of-turn checks.
    readonly settings: SandboxSettings;
    // What turnToolsOf mounted: the browsers and the desktop (places the secret typist may type into) and the lease every
    // server joins.
    readonly mounted: Pick<TurnRemoteTools, "browser" | "desktop" | "lease">;
    // Mount the policy gate server (runtimes/daemon-tools/policy-gate-server.ts) for a runtime whose own hooks call it. Off by default:
    // a runtime that consults the gate in-process gains nothing from offering its model three more tools.
    readonly gate?: boolean;
    // The longest the runtime's MCP client waits on one call, where nothing can tell it longer (Cursor: 60 s). A server whose
    // calls outlast it is handed to the loop to serve itself (`inProcess`), so its model is offered each tool once.
    readonly clientCeilingMs?: number | undefined;
}

export interface DaemonServers {
    // The mounts to add to the request's `tools.remote`, after turnToolsOf's own.
    readonly tools: readonly AgentTool[];
    // The ones its client could not wait out, for the request's `tools.inProcess`; on the lease like the rest, and closed
    // with it.
    readonly inProcess: NonNullable<TurnTools["inProcess"]>;
    // Set on the request's `hooks.relay`; the loop attaches to it when it starts.
    readonly relay: TurnRelay;
    // Whether the diagnostics server is among them, for the prompt (TurnTools.diagnostics).
    readonly diagnostics: boolean;
    // The request's hooks every arm spreads over its own: the relay, the door for words an answer has no other way to
    // carry, the owner's per-edit checks and the repositories' turn checks, the same ones a Claude Code turn is planned
    // with (harness-hooks.ts), which each loop says where it can (its own hook after an edit, or
    // runtimes/decorators/ending-checks.ts as the turn ends).
    readonly hooks: Pick<TurnHooks, "relay" | "tell" | "editReviewers" | "turnChecks">;
}

// How long a client should wait on one call, where its runtime takes a per-server timeout. A card waits on a person, a
// wait on a child up to its half hour; the rest answer in seconds and keep the runtime's own default.
const CARD_WAIT_MS = 24 * 3_600_000;
const CHILD_WAIT_MS = 35 * 60_000;
const TIMEOUTS = new Map([
    ["ui", CARD_WAIT_MS],
    ["accounts", CARD_WAIT_MS],
    ["secrets", CARD_WAIT_MS],
    ["code", CARD_WAIT_MS],
    ["terminal", CARD_WAIT_MS],
    [GATE_SERVER, CARD_WAIT_MS],
    ["subagents", CHILD_WAIT_MS],
    ["deps", CHILD_WAIT_MS],
    ["phones", CARD_WAIT_MS],
]);

// A door call the daemon answers holds the turn's watchdog for as long as it runs: the turn is waiting on the daemon (a
// card open on a person, a child it supervises), not on its vendor, and silence then is not a hang.
const heldDoor = (server: InProcessServer, relay: TurnRelay): InProcessServer => ({
    handle: async (message, signal) => {
        if (message.method !== "tools/call") {
            return server.handle(message, signal);
        }
        const release = relay.hold();
        try {
            return await server.handle(message, signal);
        } finally {
            release();
        }
    },
    close: server.close,
});

// What a person said that no call can hand over (an answer after its call stopped waiting, a note beside a no on a
// protocol with no room for one), said into the conversation by the one door for the sandbox's own words: into the live
// turn as a steer, else as the opening of a turn of its own, else queued behind what runs.
const lateAnswers =
    (deps: Pick<DaemonServersDeps, "agents" | "turns" | "logger">, conversationId: string | undefined) =>
    async (prompt: string): Promise<void> => {
        const entry = conversationId === undefined ? undefined : deps.agents.entry(conversationId);
        if (conversationId === undefined || entry === undefined) {
            deps.logger.warn({ conversationId }, "card: a person's words had no call to go back on, and no conversation is on record to tell");
            return;
        }
        try {
            const receipt = await deliverWake(
                { turns: deps.turns },
                { conversationId, prompt, voice: "sandbox", source: "late-answer", profile: conversationProfile(entry) },
            );
            if (!("delivered" in receipt)) {
                deps.logger.warn({ conversationId, receipt }, "card: a person's words had no call to go back on, and the conversation took nothing");
            }
        } catch (error) {
            deps.logger.warn({ err: error, conversationId }, "card: a person's words had no call to go back on, and could not be said into the conversation");
        }
    };

// The `ui` server: `ask` always, the page tools where the owner leaves them on. No rebase on an answer: that is the
// harness's, for the only loop whose cards park long enough to need it (TurnContext.resync). An answer given after the
// call's client stopped waiting reaches the conversation anyway (lateAnswers).
const doorUiServer = (deps: DaemonServersDeps, turn: DaemonServersTurn, relay: TurnRelay): McpSdkServerConfigWithInstance => {
    const { spec, hooks, signal } = turn.context.base;
    return uiServer({
        pages: pagesOffered(turn.settings.chatPages, turn.context)
            ? {
                  workspaceRoot: turn.context.base.tools.pages?.workspaceRoot ?? spec.cwd,
                  mediaKey: turn.context.base.tools.pages?.mediaKey ?? pageMediaKeyPath(deps.config.historyRoot),
                  cwd: spec.cwd,
                  placement: spec.isolation?.plan,
                  conversationId: spec.conversationId,
                  push: relay.push,
                  cards: hooks.cards,
                  signal,
                  refusal: fileRefusalOf(turn.context.base.policy.roleScope, "Read"),
              }
            : undefined,
        ask: { cards: hooks.cards, conversationId: spec.conversationId, signal, cwd: spec.cwd, push: relay.push, late: lateAnswers(deps, spec.conversationId) },
    });
};

// The JS backend, its script consulted against the loop's gate before it runs (there is no hook in front of a door
// tool to ask); its result is sealed and marked at the door like every other server's.
const codeServer = (turn: DaemonServersTurn, relay: TurnRelay, secrets: SecretAccess): McpSdkServerConfigWithInstance | undefined => {
    const { tools, spec, signal } = turn.context.base;
    return tools.jsExecution === undefined
        ? undefined
        : jsExecutionServer({
              plan: tools.jsExecution,
              placement: spec.isolation,
              signal,
              // The same secret seam the turn's typist uses, as the Claude loop's backend resolves references through.
              secrets,
              consult: (code) => relay.consult(code, JS_SUBJECT),
          });
};

// The terminal hand-off, as the Claude Code loop's (terminal-help.ts): where the loop's commands run in the panel's tmux
// panes (shell-line.ts and each loop's own wrapper), the owner can be asked to type into the one waiting. The session is
// the newest one the conversation's commands stamped as its own, since each loop names it from an id of its own.
const terminalServer = (turn: DaemonServersTurn, relay: TurnRelay): McpSdkServerConfigWithInstance | undefined => {
    const { hooks, signal } = turn.context.base;
    const conversationId = turn.input.conversationId;
    return conversationId === undefined || !turn.role.powers.shell || !terminalMounted(tmuxRunEnabled(), turn.context.harnessProfile)
        ? undefined
        : terminalHelpServer({ session: () => ownedAgentSession(conversationId), conversationId, signal, push: relay.push, cards: hooks.cards });
};

/**
 * The daemon's own servers for one non-Claude turn, mounted on its lease, with the relay its loop attaches to. Every
 * name the returned servers literal holds is reserved in the contract and held to its outside-result classification by
 * outside-results.test.ts, which reads this literal as text.
 */
export const daemonServersFor = (deps: DaemonServersDeps, turn: DaemonServersTurn): DaemonServers => {
    const relay = createTurnRelay();
    // Every call the door forwards for this turn (a device's, a browser's) holds the watchdog as the daemon's own do.
    turn.mounted.lease.holdWith(relay.hold);
    const { input, context, granted } = turn;
    const signal = context.base.signal;
    const secrets = context.base.tools.secrets ?? turnSecretAccess(deps, input, signal);
    const accounts = accountsFactoryFor(deps, input, context, granted);
    const checks = checkHooksOf(deps, context, turn.settings);
    const servers = {
        ui: doorUiServer(deps, turn, relay),
        accounts: accounts?.(relay.push, signal),
        secrets: secretsServerFor(deps, {
            browser: turn.mounted.browser,
            desktop: turn.mounted.desktop,
            granted,
            secrets,
            conversationId: input.conversationId,
            signal,
        }),
        subagents: subagentsServerFor(deps, turn),
        watch: watchServerFor(deps, turn),
        deps: depsServerFor(deps, turn),
        diagnostics: diagnosticsServerFor(deps, turn),
        audio: audioServerFor(deps, turn),
        camera: cameraServerFor(deps, turn),
        images: imagesServerFor(deps, turn),
        phones: phonesServerFor(deps, turn),
        blocks: blocksServerFor(deps, turn),
        code: codeServer(turn, relay, secrets),
        terminal: terminalServer(turn, relay),
        gate:
            turn.gate === true
                ? gateServer({
                      turn: () => {
                          const guard = relay.guard();
                          return {
                              gate: guard?.gate,
                              push: relay.push,
                              hold: relay.hold,
                              ...policyLimitsOf(context.base.policy),
                          };
                      },
                      mark: relay.mark,
                      turnChecks: checks.turnChecks,
                      hooks: relay.gateHooks,
                  })
                : undefined,
    } satisfies Record<string, McpSdkServerConfigWithInstance | undefined>;
    const ceiling = turn.clientCeilingMs ?? Number.POSITIVE_INFINITY;
    const tools: AgentTool[] = [];
    const inProcess: { readonly name: string; readonly server: InProcessServer }[] = [];
    for (const [name, config] of Object.entries(servers)) {
        if (config === undefined) {
            continue;
        }
        const timeoutMs = TIMEOUTS.get(name);
        const server = sealedDoor(heldDoor(sdkServerDoor(config), relay), name, relay.mark, {
            logsDir: join(deps.config.historyRoot, "logs"),
            spec: turn.settings.outputCleaners,
            holdout: outputHoldout(),
            conversationId: input.conversationId,
        });
        const tool = turn.mounted.lease.open({ name, target: { kind: "daemon", server }, ...opt("timeoutMs", timeoutMs) });
        if ((timeoutMs ?? 0) > ceiling) {
            inProcess.push({ name, server });
        } else {
            tools.push(tool);
        }
    }
    const tell = lateAnswers(deps, input.conversationId);
    return { tools, inProcess, relay, diagnostics: servers.diagnostics !== undefined, hooks: { relay, tell, ...checks } };
};
