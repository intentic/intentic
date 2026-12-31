import type { FleetPressure } from "@intentic/sandbox-contract/schemas/offload";
import type { GuardrailPosture } from "@intentic/sandbox-contract/schemas/guardrails";
import type { HookTimer } from "../run/hook-timing.js";
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import type { DeclaredCommand } from "../../activity/outbound.js";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { CommandJudgeMode } from "@intentic/sandbox-contract/policy/safety-policy";
import type { SystemPromptMode } from "@intentic/sandbox-contract/schemas/settings";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import type { ToolSchemaDialect } from "@intentic/sandbox-contract/protocol/tool-schemas/tool-schema-dialect";
import type { TurnPlacement } from "../../conversations/worktrees/isolation.js";
import type { AccountsServerFactory } from "../../browser/tools/accounts-tools.js";
import type { ClassifiedInstall } from "../../environment/runtime-installs.js";
import type { ProjectInstallGate } from "./project-installs.js";
import type { JsExecutionPlan } from "../../execution/js-runtime.js";
import type { CommandGuardOptions } from "../../guard/command-guard.js";
import type { MountedPlugin } from "../../guard/hooks/settings-hooks.js";
import type { HostDeviceReach } from "../../hosts/self-host.js";
import type { RoleScope } from "../../roles/role-scope.js";
import type { TurnShield } from "../../privacy/privacy-shield.js";
import type { HeavyCommands } from "../../workload/heavy-commands.js";
import type { LearnedPeaks } from "../../system/resources/queue/learned-lines.js";
import type { AgentExecutionContext } from "../../workload/agent-execution.js";
import type { OwnBrowserReach } from "../../webext/webext-peer.js";
import type { OwnPhoneReach } from "../../phones/phone-peer.js";
import type { DependencyIssue } from "../../workspace/deps/reconcile-deps.js";
import type { SteeringQueue } from "../checkpoints/agent-steering.js";
import type { HeldRun } from "../run/held/held-run.js";
import type { PromptTrim } from "../prompt/system-prompt.js";
import type { SecretAccess } from "../../secrets/secret-access.js";
import type { DirtyFiles } from "../tools/agent-shell-edits.js";
import type { ChildSupervisor } from "../subagents/children.js";
import type { AgentTool } from "../tools/agent-tools.js";
import type { InProcessServer } from "../tools/turn-mounts.js";
import type { TurnRelay } from "../../runtimes/daemon-tools/turn-relay.js";
import type { BackgroundJobSeed } from "../tools/jobs/background-jobs.js";
import type { EditReviewer } from "../verification/agent-diagnostics.js";
import type { TurnChecks } from "../run/turn-checks.js";
import type { MeterLine } from "../run/spend/meter-line.js";
import type { MainCatchUp } from "../run/main-catch-up.js";
import type { TurnAllowance } from "./harness-credentials.js";
import type { ParkedCards } from "../../conversations/actor/parked-cards.js";
import type { AwayNow } from "../away/away.js";

// The one request every runtime is handed, in five groups: what to say and where (spec), what may happen (policy), what
// is mounted (tools), what authenticates it (credential), and what the daemon answers while it runs (hooks). A runtime
// reads the groups it has seams for, and exactly the credential variants its loop can spend.

// What to say and where: the words, where they run, the session they continue, and the model with its reasoning.
export interface TurnSpec {
    // The user's own words, read after `notes`; never the composed wire string, minted once at dispatch.
    readonly prompt: string;
    // Typed daemon-authored notes shown before the prompt, in order; absent means nothing was injected.
    readonly notes?: readonly TurnNote[];
    // The published slash command the words open with (agent-commands.ts). The harness parses a command only at the
    // very start of the message, so such a turn's words are sent first and its notes reach the model another way.
    readonly command?: string;
    // What a harness's own reviewer reviews when the person's `/review` names nothing: a fresh session's origin work as
    // exact ranges (context/fresh-session.ts), since that reviewer reads none of the notes. Absent for every other turn.
    readonly reviewScope?: string;
    // Absolute paths of attached files; Codex sends images as native inputs, Claude folds them into the prompt.
    readonly attachments?: readonly string[];
    // Conversation this turn belongs to, for filing its subagents under the parent. Absent: unregistered.
    readonly conversationId?: string;
    // How deep that conversation sits under the spawns above it (0 or absent for one nobody spawned): the runtime's
    // OOM rank, so a child goes before the parent supervising it (workload-class.ts).
    readonly spawnDepth?: number;
    // Working dir the agent edits, the workspace root; under `isolation` it's the root as seen inside the namespace.
    readonly cwd: string;
    // Whether that cwd is this conversation's own copy; absent reads as the owner's shared tree, the fail-safe side.
    readonly ownCheckout?: boolean;
    // Where this turn works, how strongly enforced; anchored, /work IS the worktree, else inputs are redirected.
    readonly isolation?: TurnPlacement;
    // Resume a prior turn's session for multi-message conversations.
    readonly sessionId?: string;
    // With `sessionId`: resume it only up to this entry, dropping what came after (a response the provider's safety
    // classifier stopped). Only the Claude Code loop can cut a session; every other runtime resumes it whole.
    readonly resumeAt?: string;
    // This conversation's runtime session store, where its checklist is read back from (sessions/session-store.ts).
    readonly sessionStore?: string;
    // The hard cap a vendor loop the daemon drives holds this turn to; absent is the loop's own default, half an hour
    // (turn-watchdog.ts). Claude Code and Codex hold no such cap.
    readonly turnCapMs?: number;
    // Defaults to the account/subscription default; override with INTENTIC_AGENT_MODEL.
    readonly model?: string;
    // Reasoning controls forwarded to the model: effort level and extended thinking.
    readonly effort?: string;
    readonly thinking?: boolean;
    // Ask the harness to serve this turn at fast speed; only ever set for a native Claude turn, never a routed one.
    readonly fast?: boolean;
    // Which base this turn's system prompt is built on; absent uses 'intentic', the product default.
    readonly systemPromptMode?: SystemPromptMode;
    // Owner's own prompt, used only when mode is 'custom'; then it's the whole prompt, `systemAppend` included.
    readonly systemPrompt?: string;
    // Extra turn-scoped instructions appended to the system prompt (e.g. the CLI delegation note).
    readonly systemAppend?: string;
    // What the model's declared window would not pay for, already applied to the prompt fields above, so the adapter
    // sheds the same guidance the planner did and the disclosure shows the prompt that was actually sent.
    readonly contextTrim?: PromptTrim;
    // How much harness the turn gets (contract models/harness/harness-profile.ts), resolved once by planning (turn-premise.ts):
    // the loop's own built-ins, its skill index, its compaction and its side calls follow it. Absent reads as the full one.
    readonly harnessProfile?: HarnessProfile;
    // The window the model's server declared, where it declared one: what a profile scales the loop's compaction and
    // its per-tool-result caps to. Absent for every native provider and an endpoint model whose catalog publishes none.
    readonly declaredWindow?: number;
    // `local` where the model's server may take minutes to read a prompt before its first token (a server on the owner's
    // own hardware, or a profile that says so; decide/turn-timeouts.ts): every loop and watchdog then waits as long as
    // such a server needs. Absent is a cloud API's timeouts.
    readonly timeouts?: "local";
    // The guidance that moves between turns (who is watching, which of the owner's machines are online) rides the
    // message as a note sent when it changed, so the system block stays the same for the whole session.
    readonly stablePrompt?: boolean;
    // The paragraphs about a mounted capability a turn rarely needs (its browsers, desktop, an Electron app, the daemon's
    // records, the terminal hand-off) say it exists in one line and point at the intentic skill's reference for the rest
    // (decide/experiments.ts guidanceOnDemand); absent tells them in full.
    readonly guidanceOnDemand?: boolean;
    // Each tool result carries a line saying the context's size against the window, the turn's spend and its minutes
    // (decide/experiments.ts meterLine); the Claude Code loop only.
    readonly meterLine?: boolean;
    // Mid-turn steering queue; when present the turn streams input and pushed messages inject between tool calls.
    readonly steering?: SteeringQueue;
    // The run whose agent outlives this daemon (agent/run/held); a runtime that knows nothing of it runs as it always did.
    readonly held?: HeldRun;
}

// What may happen: the permission posture, which tools are allowed or withheld, the rules a command is held to, and
// what the turn must do before it ends.
export interface TurnPolicy {
    // How tool calls are gated this turn; defaults to bypassPermissions, safe since the container is the boundary.
    readonly permissionMode?: PermissionMode;
    // Narrows the turn to tool NAMES (SDK option), not the mounted servers; the Visitor chat allowlist.
    readonly allowedTools?: readonly string[];
    // Built-in tool names removed from context.
    readonly disallowedTools?: readonly string[];
    // Where this role's file tools may point, when its card limits them; absent wires no hook.
    readonly roleScope?: RoleScope;
    // The outward commands the enabled extensions declare, which the owner's guardrail on outward actions is asked about
    // on every runtime's command gate (hooks.outward, guard/outbound-guard.ts); absent recognises none.
    readonly outwardCommands?: readonly DeclaredCommand[];
    // Owner's safety policy the judge applies to a flagged command; absent uses the shipped default, always wired.
    readonly safetyPolicy?: string;
    // How much of the command gate is on: 'on' full design, 'watch' records only, 'off' skips the judge.
    readonly judging?: CommandJudgeMode;
    // What the serving runtime can do about the safety policy; absent defaults to 'hooks' (Claude Code).
    readonly rulebook?: AgentCapabilities["rulebook"];
    // Whether this turn was woken by outside content (a listener message, a webchat visitor), naming the source.
    readonly outsideWake?: string;
    // No one was at a composer when this turn started (an automation, a loop, a spawned child). Information only: the
    // judge and the prompt are told, and every card still waits for the owner's answer.
    readonly unattended?: boolean;
    // (2026-12-01) The turn asked to go on with another model when the provider's safety classifier stops it
    // (AgentTurn.safeguardFallback) rather than hold for a person: a Claude Code turn keeps the CLI's own refusal
    // fallback on (pinned-env.ts refusalEnv). Absent, every flagged turn holds, the owner's call (2026-09-30).
    readonly safeguardFallback?: boolean;
    // The owner away, where they were as the turn was planned (agent/away): the prompt tells the turn
    // not to stop and ask. A card raised later is judged again as it is raised (parked-cards.ts), whatever this says.
    readonly away?: AwayNow;
    // The owner's standing go-ahead, as the turn was planned (decide/proceed.ts): the prompt tells the turn to carry on with
    // its own recommendation rather than stop to ask. Words only; every card still waits as it would.
    readonly proceed?: boolean;
    // The owner's guardrail posture as the turn was planned: the prompt says which is in
    // force and what a queued call means. Words only; every gate reads the guardrails itself.
    readonly posture?: GuardrailPosture;
    // The sandbox runs hands-off (settings `mode`) as the turn was planned: its work lands, is saved as a version and is
    // backed up by itself. The prompt says so in place of "commit only when asked", and the command gate refuses a
    // `git push` from the conversation's own checkout (safety/shared-sandbox-refusals.ts). Absent is hands-on.
    readonly handsOff?: boolean;
    // Whether the role may install a missing dependency itself, read by the dependency notice hook.
    readonly dependencyInstallAllowed?: boolean;
    // What the settings-hook gate found (guard/hooks/hook-approvals.ts): `held` runs the turn with every hook off (a Cursor
    // turn, whose project hooks and MCP servers load only with its project settings, without those settings); otherwise
    // `digest` names the approved hooks, absent when there are none, and a mid-turn edit may not move it. `plugins` are the
    // mounted plugins the set was read with, so the mid-turn check reads the same ones. `servers` keeps the project's own MCP
    // servers (.mcp.json) from starting: `held` leaves the turn only the servers the daemon hands it, until the owner approves
    // them; names switch those off alone, for a role that may run no command. Absent, they start, `serversDigest` naming what
    // did, or there are none.
    readonly settingsHooks?: {
        readonly held: boolean;
        readonly digest?: string;
        readonly plugins?: readonly MountedPlugin[];
        readonly servers?: "held" | readonly string[];
        readonly serversDigest?: string;
    };
    // Connected tools' schemas deferred behind the CLI's tool search (true) or all sent with every request (false);
    // undefined leaves the CLI's own rule, which turns it off whenever the base URL is not Anthropic's own host.
    readonly toolSearch?: boolean;
    // Only the hot tools of the daemon's own servers loaded, every other tool of theirs deferred behind that tool search
    // (engines/tool-loading.ts); undefined loads them all.
    readonly toolHotSet?: boolean;
    // A cache refresh, not a turn: one forked, unsaved request with every tool refused and every hook off.
    readonly keepWarm?: boolean;
    // A sealed request, not a turn (agent/run/sealed/sealed-request.ts): the prompt is everything the model reads. No
    // tool, no MCP server, no instruction file and no session, answered once and saved nowhere, under the system prompt
    // the spec names. What a helper job (a title, a commit subject, a verdict) runs as, on the same arm and loop a turn
    // takes; the privacy shield reads it whole for that reason (privacy-shield.ts `seal`). Only a runtime whose adapter
    // declares `sealed` is handed one.
    readonly sealed?: true;
    // A sealed request that asks for a picture (sealed-request.ts `runSealedPicture`): the one tool of its own a loop that
    // draws keeps on (Codex's image generation, provider-traits.ts `draws`), so the model can make what it was asked for
    // and nothing else. Read only beside `sealed`; a loop that cannot draw ignores it, and is never sent one.
    readonly drawing?: true;
}

// What is mounted: the servers and plugins the model can call, the shell's environment and filters, and the browser stack.
export interface TurnTools {
    // Every MCP server the turn reaches over http, the one list every runtime projects: intent-declared internal
    // services, mcp-kind cards, and the turn's mounts at the daemon's MCP door (browsers, machines, extension cards).
    readonly remote?: readonly AgentTool[];
    // The daemon's own servers among them, whose results the door already sealed (runtimes/daemon-tools/daemon-servers.ts),
    // for a loop that seals every other server's itself (runtimes/pi/pi-hooks.ts).
    readonly sealedAtDoor?: readonly string[];
    // Rarely used servers held behind the `reach` loader on door-served runtimes (runtimes/daemon-tools/door-reach.ts),
    // so runtime guidance names their loaders instead of listing them as mounted upfront.
    readonly reachLoaders?: readonly string[];
    // The daemon's own servers the loop serves in this process instead, since its MCP client would hang up before their
    // calls answer (runtimes/cursor/cursor-tools.ts); absent where every mount is in `remote`.
    readonly inProcess?: readonly { readonly name: string; readonly server: InProcessServer }[];
    // In-process SDK MCP servers whose handlers run in the daemon itself, merged into mcpServers alongside `remote`;
    // only the Claude Code loop can reach a live object.
    readonly sdkServers?: Record<string, McpServerConfig>;
    // What the turn's tool listings are written in (tool-schema-dialect.ts), stamped by planning for the servers that
    // never pass the daemon's MCP door, the Claude Code loop's in-process ones; absent, as each server published them.
    readonly schemaDialect?: ToolSchemaDialect;
    // Accounts tools as a factory rather than a built server, closed over this turn's event stream and abort signal.
    readonly accountsServer?: AccountsServerFactory;
    // Absolute plugin checkout dirs; the SDK's loader parses their skills/agents/hooks/commands/.mcp.json.
    readonly plugins?: readonly string[];
    // JS execution backend's plan; absent means it isn't mounted (projected as the `Code` tool).
    readonly jsExecution?: JsExecutionPlan;
    // Env vars for the agent's shell from cli-kind capability credentials (e.g. a bot token), merged in each turn.
    readonly cliEnv?: Record<string, string>;
    // Bash output-cleaner spec, forwarded as INTENTIC_OUTPUT_CLEANERS, or 'off' to disable filtering entirely.
    readonly outputCleaners?: string;
    readonly outputLogsDir?: string;
    // Fraction [0,1] of commands whose output bypasses cleaning, recorded as a baseline; 0/undefined disables it.
    readonly outputHoldout?: number;
    // Every named credential this sandbox stores: masked on read, resolved on shell exit, typed into browser fields.
    readonly secrets?: SecretAccess;
    // Heavy-command rules, read fresh per Bash command so an edit to the file binds immediately.
    readonly heavyCommands?: () => Promise<HeavyCommands>;
    // Which heavy rules' lines run on a runner instead (settings `offload.commands`), read fresh per Bash command too.
    readonly offloadCommands?: () => Promise<Readonly<Record<string, string>>>;
    // What agent lines that grew heavy outside the queue took, so the next run of one queues (queue/learned-lines.ts).
    readonly learnedPeaks?: LearnedPeaks;
    // Whether the diagnostics server is mounted; withheld from a role whose `files` power is `none`.
    readonly diagnostics?: boolean;
    // Whether the `audio` server is mounted: a computer this turn may reach can be heard (harness-servers.ts audioServerFor).
    readonly audio?: boolean;
    // Whether the `camera` server is mounted: a computer this turn may reach can lend its cameras (harness-servers.ts cameraServerFor).
    readonly camera?: boolean;
    // False where the Claude Code loop withheld the `watch` server (harness-servers.ts watchServerFor); absent reads as
    // mounted, so the guidance names it only where it can be called. `later`: mounted for a turn that runs no commands,
    // with the time it wakes itself at and no check.
    readonly watch?: boolean | "later";
    // The context prune tool (run/harness/prune/context-prune.ts): the Claude Code loop mounts it beside its own servers, since
    // applying a prune restarts the CLI mid-turn; absent or false offers no such tool.
    readonly contextPrune?: boolean;
    // What this runtime's tool list puts ahead of `<server>_<tool>` for the turn's MCP tools, where it is not
    // `mcp__<server>__<tool>`: OpenCode's per-conversation prefix (runtimes/opencode/opencode-mcp.ts). Set by the arm that
    // knows it, read by the guidance that names those tools (agent/prompt/guidance/runtime-guidance.ts).
    readonly mcpToolPrefix?: string;
    // The connected devices this turn carries servers for, and which of them runs this sandbox: what the prompt needs
    // to say "run it there yourself".
    readonly hostDevices?: HostDeviceReach | undefined;
    // Where the conversation notes that its Claude session loaded the `devices` server, so the session's later turns,
    // after a daemon restart too, start with it (run/harness/devices-on-demand.ts devicesNoteOf).
    readonly devicesNote?: string;
    // The owner's own browsers this turn carries servers for, so the prompt can say the one they watch is right here.
    readonly ownBrowsers?: OwnBrowserReach | undefined;
    // The owner's own phones this turn carries servers for, so the prompt can say one is in their pocket.
    readonly ownPhones?: OwnPhoneReach | undefined;
    // While this sandbox is full and a runner is calm, the machines with room (runners/fleet-advice.ts fleetPressure).
    readonly fleetPressure?: FleetPressure | undefined;
    // Directory for browser tool artifacts (the `--output-dir` value); the router places every file a browser tool
    // writes there (browser-router.ts), and the chat reads screenshots back from it.
    readonly browserOutputDir?: string;
    // Each browser profile owner's CDP debugging port, so the first browser call can register a watchable session.
    readonly browserPorts?: Record<string, number>;
    // Each logged-in profile owner's passkey store path, so the session observer arms pages with the software key.
    readonly browserPasskeys?: Record<string, string>;
    // Routed browser server's account-to-owner map, so the observer resolves a call's `account` to its profile.
    readonly browserAccounts?: Record<string, string>;
    // Whether the turn mounted the sandbox's own desktop (desktop/desktop-tools.ts), so the prompt names it only then.
    readonly desktop?: boolean;
    // The page tools (agent/pages/page-tools.ts) and where they file what they show; absent where the owner switched
    // them off (settings `chatPages`), so neither the tools nor the guidance that names them reach the turn.
    readonly pages?: {
        readonly workspaceRoot: string;
        // The key file a page's media manifest is signed under (agent/pages/page-media.ts `pageMediaKeyPath`).
        readonly mediaKey: string;
        // The owner's connected MCP servers whose apps (`ui://` resources) are drawn in the chat when the agent calls their
        // tools (agent/pages/mcp-apps.ts); absent or empty, none is.
        readonly apps?: readonly AgentTool[];
    };
}

// Where the privacy shield's gateway stands in for the credential's own base URL: the harness sends every model request
// there, and the gateway forwards it, masked where the provider is untrusted, to where it would have gone. Absent: the
// shield is off and the harness talks to its provider directly.
export interface ShieldedRoute {
    readonly gateway?: string;
}

// What authenticates the turn, one variant per kind. `container` carries nothing: the runtime authenticates from what the
// container already holds (its env, or a credential the runtime stores itself).
export type TurnCredential =
    | ({ readonly kind: "container" } & ShieldedRoute)
    // A stored Claude account's subscription token, or the container's. `relay` is the gateway a stored account's turn
    // sends through while the shield is off, which sends the account's current token in place of this one, so a
    // rotation never refuses the turn (privacy/gateway/current-credential.ts); with the shield on, `gateway` does both.
    | ({ readonly kind: "claude-oauth"; readonly token: string; readonly relay?: string } & ShieldedRoute)
    // A custom Anthropic endpoint and bearer, for a translator-served, minted or endpoint turn; whose allowance it spends.
    // `contextWindow` is what the model takes in one request there, where the plan says (HarnessEndpoint.contextWindow).
    | ({
          readonly kind: "routed";
          readonly baseUrl: string;
          readonly authToken: string;
          readonly headers?: Readonly<Record<string, string>>;
          readonly contextWindow?: number;
          readonly allowance?: TurnAllowance;
      } & ShieldedRoute)
    // A Codex turn on a URL the daemon names: the ChatGPT subscription via the translator, or another provider's route
    // (`hosted`); absent, Codex falls back to the container's key. `allowance` reads when the account it spends reopens,
    // so a rate limit Codex would wait out for hours is handed over at once (runtimes/codex/turn/limit-wait.ts).
    | {
          readonly kind: "codex-endpoint";
          readonly baseUrl: string;
          readonly authToken: string;
          readonly hosted?: CodexHostedProvider;
          readonly allowance?: TurnAllowance;
      }
    // An OpenCode turn on one of the providers the daemon writes into the shared server's config from a route
    // (runtimes/opencode/hosted/opencode-routes.ts), named by its id there; the key is in that config, not here.
    | { readonly kind: "opencode-route"; readonly providerID: string }
    // The selected Cursor account's key, passed per request since Cursor runs in-process with no child env to set.
    | { readonly kind: "cursor-key"; readonly apiKey: string }
    // A Muse Code turn: the key its host sends (META_API_KEY), and for a model API other than Meta's, the Responses root
    // and model its settings aim Muse's provider at (runtimes/muse/muse-settings.ts).
    | {
          readonly kind: "muse";
          readonly apiKey: string;
          readonly endpoint?: { readonly baseUrl: string; readonly model: string; readonly label?: string; readonly contextLimit?: number };
      };

// Another provider's route on Codex (agent/providers/routes/model-routes.ts), as the per-thread provider block names it:
// its own `model_providers` entry rather than the translator's, the version path after `baseUrl`, and what Codex cannot
// know of a model outside OpenAI's catalog.
export interface CodexHostedProvider {
    // The `model_providers` key and name; one per provider, so a thread's rollout says whose model answered.
    readonly id: string;
    // The wire's version path after the base (`/v1`), which the gateway does not stand in for.
    readonly path: string;
    // The model's window where its catalog knows one; absent leaves Codex's own fallback for an unknown model.
    readonly contextWindow?: number;
    readonly acceptsImages?: boolean;
    readonly efforts?: readonly string[];
    // Headers the owner declared on an endpoint card.
    readonly headers?: Readonly<Record<string, string>>;
}

// The credentials each loop can spend; a runtime's loop takes a request of its own kind, so a foreign one does not type.
export type ContainerCredential = Extract<TurnCredential, { readonly kind: "container" }>;
export type HarnessCredential = Extract<TurnCredential, { readonly kind: "container" | "claude-oauth" | "routed" }>;
export type CodexCredential = Extract<TurnCredential, { readonly kind: "container" | "codex-endpoint" }>;
export type OpenCodeCredential = Extract<TurnCredential, { readonly kind: "container" | "opencode-route" }>;
export type CursorCredential = Extract<TurnCredential, { readonly kind: "cursor-key" }>;
export type MuseCredential = Extract<TurnCredential, { readonly kind: "muse" }>;

// What the daemon answers while the turn runs: attendance and restored grants, the per-edit reviewers, the repositories'
// `turn` checks, the safety judge and its log, and the child-agent and background-job seams.
// Findings from `turn` checks are delivered once at Stop (run/turn-checks.ts).
export interface TurnHooks {
    // Where the turn parks a card a person answers (a question, a plan, a permission), so a reply finds it.
    readonly cards: ParkedCards;
    // Whether a person has steered this turn since it started, asked live; absent for a turn nobody can steer.
    readonly steered?: () => boolean;
    // Takes the permission a card restored after a restart already granted for this tool, once.
    readonly restoredGrant?: (toolName: string) => { readonly always: boolean } | undefined;
    // "Don't ask again for <tool>", kept among the yeses (grants/grants.ts `tool`), for a runtime
    // that keeps no such yes itself. Absent on a turn of no conversation.
    readonly toolGrants?: {
        readonly allowed: (toolName: string) => Promise<boolean>;
        readonly allow: (toolName: string, by: string | undefined) => Promise<void>;
    };
    // Says words into the conversation: into this turn where its runtime takes them mid-turn, else as what comes next. For
    // an answer the loop cannot hand over itself (person/person.ts `wordless`); absent on a loop that always can.
    readonly tell?: (words: string) => Promise<void>;
    // Project-scoped dependency answer for the command-failure hook, so one project's error stays its own.
    readonly dependencyIssue?: (command: string) => Promise<DependencyIssue | undefined>;
    // Files the tree says are dirty, by both names, so a Bash edit gets the same diagnostics as a native Edit.
    readonly dirtyFiles?: DirtyFiles;
    // Owner's file.edited rules bound to this turn's placement, run on every file an edit tool or shell writes.
    readonly editReviewers?: readonly EditReviewer[];
    // Told how long each hook callback took (run/hook-timing.ts), for the perf log; absent times nothing.
    readonly hookTimed?: HookTimer;
    // The repositories' own `turn` checks bound to this turn's tree, run once when it is about to stop. Absent for a
    // turn in the shared tree, one no adopted repository declares a `turn` check for, and a runtime with no moment the
    // daemon can answer as the turn ends (the Claude Code loop's Stop hook; Pi's last prompt settling, pi-agent.ts).
    readonly turnChecks?: TurnChecks;
    // Every classified image-scoped install this turn attempts, for the install ledger; nothing reaches the model.
    readonly onImageInstall?: (installs: readonly ClassifiedInstall[], command: string) => void;
    // The turn's project-install rule, built once above the provider split (run/turn/turn-safety.ts) and handed to the
    // command gate every runtime consults, so Claude Code, Codex and Cursor meet one answer. Absent: no install rule,
    // which only a hand-built request has.
    readonly projectInstalls?: ProjectInstallGate;
    // The judge and its writes, as functions so no runtime reaches for them; absent skips the judge.
    readonly judge?: CommandGuardOptions["judge"];
    readonly logSafety?: CommandGuardOptions["log"];
    readonly safetyAnswered?: CommandGuardOptions["answered"];
    // Where the command gate asks a person, as a need its call may stop waiting on (guard/ask-person.ts); absent for a turn
    // with no conversation, whose call waits on its card until it settles.
    readonly commandCards?: CommandGuardOptions["held"];
    // The owner's guardrail on a declared outward command (guard/outbound-guard.ts), built above the provider split
    // (run/turn/turn-safety.ts) so every runtime's command gate asks the same gate; absent asks nothing.
    readonly outward?: CommandGuardOptions["outward"];
    // Rebases onto main when the turn parks for a person. Absent off-harness or main-tree.
    readonly resync?: () => Promise<AgentEvent | undefined>;
    // Keeps the turn on a main line that moves under it: after a tool call where that is clear, and once at its Stop
    // (run/main-catch-up.ts). Absent off-harness or main-tree.
    readonly catchUp?: MainCatchUp;
    // What the Claude Code loop's Stop notice reads of the turn's children (subagents/held-children-close.ts).
    readonly children?: Pick<ChildSupervisor, "held">;
    // The late half of the daemon's own tools served through the MCP door (runtimes/daemon-tools/daemon-servers.ts): the loop
    // attaches its event push, watchdog hold and command gate here when it starts. Absent where none were mounted.
    readonly relay?: TurnRelay;
    // Where a `run_in_background` job's completion is delivered once this turn is gone; absent, it dies with the turn.
    readonly backgroundJobs?: BackgroundJobSeed;
    // The privacy shield reading this turn channel by channel, on a runtime the gateway can't stand in front of but
    // whose every channel passes the daemon (privacy `hooks`: Cursor). Absent: nothing to read for (the shield off, the
    // provider trusted here) or the gateway covers the runtime.
    readonly privacy?: TurnShield;
    // The line after a tool result saying what the turn has spent (run/spend/meter-line.ts), on a Claude Code turn in
    // that experiment's arm (TurnSpec.meterLine); absent, none is said.
    readonly meterLine?: MeterLine;
    // Of the skills a call would load, the ones a test the owner started holds out of this conversation
    // (results/skill-trials.ts); absent, none is held.
    readonly skillsHeldOut?: (skills: readonly string[]) => Promise<readonly string[]>;
}

export interface AgentRequest<C extends TurnCredential = TurnCredential> {
    // Daemon-admitted execution authority, retained by identity; the spec alone cannot select an execution view.
    readonly execution: AgentExecutionContext;
    readonly spec: TurnSpec;
    readonly policy: TurnPolicy;
    readonly tools: TurnTools;
    readonly credential: C;
    readonly hooks: TurnHooks;
    // The turn's cancel: aborted by /agent/stop, and the lifetime every loop and card waits under.
    readonly signal: AbortSignal;
}

// What the route and the planner build before a runtime is picked: everything but the credential, which is the arm's.
export type TurnBase = Omit<AgentRequest, "credential">;
