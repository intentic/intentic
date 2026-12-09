import type { HostDeviceReach } from "../../../hosts/self-host.js";
import { type FleetReadDeps, fleetPressure } from "../../../runners/fleet-advice.js";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { profileOf, type RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { browserFields } from "../../../browser/tools/browser-fields.js";
import { mcpToolsOf } from "../../../capabilities/mcp-tools.js";
import type { Services } from "../../../composition.js";
import { gatedPlugins, withSettingsHookGate } from "./settings-hook-gate.js";
import { type TurnRole, turnRole } from "../../../roles/roles.js";
import { declaredChecks } from "../../../rules/repo-checks.js";
import { standing } from "../../../rules/rules.js";
import { offloadRunEnabled } from "../../../offload/offload-prefix.js";
import { armPlan, type TurnArmPlan, type TurnContext } from "../../providers/adapter.js";
import type { HarnessCredential, TurnPolicy, TurnSpec, TurnTools } from "../../providers/agent-request.js";
import { commandListOf, isUnknownSlashCommand, publishedCommandOf } from "../../providers/agent-commands.js";
import {
    type HarnessCredentialDeps,
    type HarnessCredentials,
    harnessCredentialOf,
    resolveHarnessCredentials,
} from "../../providers/harness-credentials.js";
import { withAttachmentNote } from "../../../sessions/vocabulary/attachment-note.js";
import { shieldHarnessCredential } from "../../../privacy/harness-route.js";
import { LITERAL_SLASH_NOTE } from "../../prompt/turn-preamble.js";
import { releasingMounts } from "../../tools/turn-mounts.js";
import { turnToolsOf, type TurnToolsDeps } from "../../tools/turn-tools.js";
import { opt } from "../../../opt.js";
import { jobNewsStarter } from "../../subagents/waiting/job-news.js";
import type { BackgroundJobSeed } from "../../tools/jobs/background-jobs.js";
import { agentMounts } from "./agent-mounts.js";
import { devicesNoteOf } from "./devices-on-demand.js";
import { skillsOutOfReach } from "./withheld-tools.js";
import { harnessHooks, type HarnessHooksDeps } from "./harness-hooks.js";
import { harnessAccounts, harnessServers, type HarnessServersDeps, pagesOffered, turnSecretAccess } from "./harness-servers.js";
import { surroundingsNote } from "../../prompt/surroundings.js";
import { claudeCodeRuntime } from "../../prompt/guidance.js";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { pageMediaKeyPath } from "../../../workspace/files/stored/stored-page-media.js";
import { profileSettings } from "../decide/harness-profile.js";
import { turnResultCharsOf } from "../decide/profile-loop.js";

// The Claude Code loop's own arm: the request no single provider owns, built for native Claude and every provider routed
// through the harness. Everything it reads of the daemon is named in HarnessPlanDeps; the planner never imports it.

// What the harness arm reads of the daemon, so the adapter that owns it can declare no more than this.
export type HarnessPlanDeps = HarnessCredentialDeps &
    HarnessHooksDeps &
    HarnessServersDeps &
    TurnToolsDeps &
    FleetReadDeps &
    Pick<Services, "agent" | "capabilities" | "files" | "guardrails" | "heavyCommands" | "hostReach" | "perf" | "phoneReach" | "sandboxSettings" | "webextReach">;

// The schema's own defaults, so an untouched setting can be told from one the owner set to the same value; not restated
// here to avoid a second, driftable copy.
const SETTINGS_DEFAULTS = SandboxSettingsSchema.parse({});

// Credential resolution and the settings read, run together rather than chained, so a turn later refused for its
// credential doesn't also pay for an unused settings read first. The safety policy is planTurn's (turn-safety.ts).
const harnessReads = (deps: HarnessPlanDeps, input: RoutedAgentTurn, context: TurnContext) =>
    Promise.all([
        deps.perf.track("turn.plan.credentials", { provider: input.agent }, () =>
            resolveHarnessCredentials(deps, { agent: input.agent, ...opt("account", input.account), ...opt("model", input.model) }),
        ),
        // Per-sandbox agent toggles; stableSystemPrompt keeps the preset prompt byte-stable so the provider prompt cache
        // survives the turn.
        context.settings === undefined
            ? deps.perf.track("turn.plan.settings", {}, () => deps.sandboxSettings.get())
            : Promise.resolve(context.settings),
    ]);

// The last planning I/O, run together rather than chained: the plugin dirs the Skills list also derives from, and the
// turn's MCP mounts (the browsers filtered to this role's accounts, each call bound to its account's persisted profile).
const harnessMounts = (deps: HarnessPlanDeps, input: RoutedAgentTurn, granted: readonly Capability[], role: TurnRole, resultChars: number | undefined) =>
    Promise.all([
        deps.perf.track("turn.plan.extensions", {}, () =>
            agentMounts(deps, {
                capabilities: granted,
                roles: role.role === undefined ? [] : [role.role],
                extensions: role.powers.extensions,
            }),
        ),
        deps.perf.track("turn.plan.mounts", {}, () =>
            turnToolsOf(deps, granted, {
                conversationId: input.conversationId,
                cleanOutput: false,
                ...opt("resultChars", resultChars),
                anonymousBrowser: role.powers.browser,
                shell: role.powers.shell,
                extensions: role.powers.extensions,
            }),
        ),
    ]);

// The user's message with the attachment note folded in. A leading `/` naming no real command would otherwise be
// silently discarded by the CLI, so a note keeps the user's words in front of the model, last so `/` still leads. One
// naming a published command is marked, so the harness sends it ahead of the notes and the CLI runs it (agent.ts).
const wordsOf = (input: RoutedAgentTurn, context: TurnContext): Pick<TurnSpec, "prompt" | "notes" | "command"> => {
    const { prompt: typed, notes } = context.base.spec;
    const prompt = context.attachmentPaths.length > 0 ? withAttachmentNote(typed, [...context.attachmentPaths]) : typed;
    const list = commandListOf(input.agent, input.harness);
    const literalSlash = isUnknownSlashCommand(list, prompt);
    const command = publishedCommandOf(list, prompt);
    return { prompt, ...opt("notes", literalSlash ? [...(notes ?? []), LITERAL_SLASH_NOTE] : notes), ...opt("command", command) };
};

// A routed turn pins the endpoint's mapped model; a native Claude turn may go fast, and falls back to the daemon-wide
// default model when the turn pinned none. The harness refuses fast mode on a non-first-party endpoint.
const modelOf = (
    credentials: HarnessCredentials,
    input: RoutedAgentTurn,
    fast: boolean | undefined,
    defaultModel: string,
): Pick<TurnSpec, "model" | "fast"> =>
    credentials.endpoint !== undefined
        ? { model: credentials.endpoint.model }
        : { ...(input.model === undefined && defaultModel !== "" ? { model: defaultModel } : {}), ...(fast === true ? { fast } : {}) };

const harnessSpec = (
    deps: HarnessPlanDeps,
    input: RoutedAgentTurn,
    context: TurnContext,
    credentials: HarnessCredentials,
    surroundings: TurnNote | undefined,
): TurnSpec => {
    // Split off since the field's absence, not `fast: undefined`, is the meaning; modelOf puts it back where it applies.
    const { fast, ...spec } = context.base.spec;
    const words = wordsOf(input, context);
    // Last of the notes, nearest the words: it answers what this turn can reach, which the notes before it do not.
    const notes = surroundings === undefined ? words.notes : [...(words.notes ?? []), surroundings];
    return {
        ...spec,
        ...words,
        ...opt("notes", notes),
        ...modelOf(credentials, input, fast, deps.config.intenticAgentModel),
        ...opt("thinking", input.thinking),
        // Mid-turn steering (the /agent/steer queue streamAgent registered); Claude Code harness only.
        ...opt("steering", context.steering),
    };
};

// Forwarded only where the owner actually moved a cap: an untouched one is left for the harness to answer, since the
// nesting cap's real default is remote-config'd inside the CLI and restating today's value would pin it.
const delegationCaps = (settings: SandboxSettings): Pick<TurnPolicy, "subagentsAtOnce" | "subagentsPerTurn" | "subagentDepth"> => ({
    ...(settings.subagentsAtOnce !== SETTINGS_DEFAULTS.subagentsAtOnce ? { subagentsAtOnce: settings.subagentsAtOnce } : {}),
    ...(settings.subagentsPerTurn !== SETTINGS_DEFAULTS.subagentsPerTurn ? { subagentsPerTurn: settings.subagentsPerTurn } : {}),
    ...(settings.subagentDepth !== SETTINGS_DEFAULTS.subagentDepth ? { subagentDepth: settings.subagentDepth } : {}),
});

// What this arm denies beside what planning denied, never in its place: replacing the list once dropped every role and
// `Skill(<id>)` denial whenever hashlineEdits was on (2026-10-25). hashlineEdits owns file mutation via its own MCP
// server, so native Edit/Write go (Read stays, for viewing images/PDFs); the seeded skills out of this turn's reach go
// too, which also leaves them out of its skills list (withheld-tools.ts).
const disallowedOf = (base: TurnPolicy, settings: SandboxSettings, outOfReach: readonly string[]): Pick<TurnPolicy, "disallowedTools"> => {
    const added = [...(settings.hashlineEdits ? ["Edit", "Write"] : []), ...outOfReach];
    return added.length === 0 ? {} : { disallowedTools: [...new Set([...(base.disallowedTools ?? []), ...added])] };
};

const harnessPolicy = (base: TurnPolicy, settings: SandboxSettings, context: TurnContext, outOfReach: readonly string[]): TurnPolicy => ({
    ...base,
    ...opt("toolSearch", context.toolSearch),
    ...opt("toolHotSet", context.toolHotSet),
    ...disallowedOf(base, settings, outOfReach),
    ...delegationCaps(settings),
});

// The seeded skills this turn has no use for: what its role holds and may do, whether this sandbox is connected to its
// owner's account, and whether it mounted a linked sandbox or a contact.
const skillReachOf = (deps: HarnessPlanDeps, granted: readonly Capability[], role: TurnRole, guests: boolean): string[] =>
    skillsOutOfReach({ granted, powers: role.powers, platform: deps.config.platform.url !== "" && deps.config.connectToken !== "", guests });

// The Bash pipeline's filters: the output-cleaner spec (empty lets the filter's own default apply), the holdout fraction,
// and where heavy work may go instead. The heavy-command table itself rides every runtime's base (turn-safety.ts).
const shellTools = (deps: HarnessPlanDeps, settings: SandboxSettings): Pick<TurnTools, "outputCleaners" | "outputHoldout" | "offloadCommands"> => ({
    ...(settings.outputCleaners !== "" ? { outputCleaners: settings.outputCleaners } : {}),
    ...(settings.outputHoldout > 0 ? { outputHoldout: settings.outputHoldout } : {}),
    // Read per command like the rules, so sending a kind of work elsewhere binds on the next line.
    ...(offloadRunEnabled() ? { offloadCommands: async () => (await deps.sandboxSettings.get()).offload.commands } : {}),
});

// Under a stable prompt, who is watching and what of the owner's is online ride the message, and only when they moved.
// They are the guidance's moving half, so a profile that sends no guidance (the lean one) sends neither.
const surroundingsOf = (
    deps: HarnessPlanDeps,
    input: RoutedAgentTurn,
    context: TurnContext,
    tools: Pick<TurnTools, "hostDevices" | "ownBrowsers" | "ownPhones" | "fleetPressure">,
): TurnNote | undefined =>
    context.base.spec.stablePrompt === true && profileSettings(context.harnessProfile).guidance !== "none"
        ? surroundingsNote(
              deps.conversations,
              input.conversationId,
              { fresh: context.base.spec.sessionId === undefined || context.compacted === true },
              {
                  runtime: claudeCodeRuntime(context.toolSearch === true),
                  unattended: context.base.policy.unattended === true,
                  spawned: (context.base.spec.spawnDepth ?? 0) > 0,
                  onDemand: context.base.spec.guidanceOnDemand === true,
                  lean: context.base.spec.guidanceLean === true,
                  night: context.base.policy.night,
                  proceed: context.base.policy.proceed === true,
                  hostDevices: tools.hostDevices,
                  ownBrowsers: tools.ownBrowsers,
                  ownPhones: tools.ownPhones,
                  fleetPressure: tools.fleetPressure,
              },
          )
        : undefined;

// Where the page tools file what they show, the key their media manifests are signed under, and the connected MCP
// servers whose apps are drawn in the chat (agent/pages/).
const pagesPlan = (deps: HarnessPlanDeps, granted: readonly Capability[]) => ({
    workspaceRoot: deps.workspace.root,
    mediaKey: pageMediaKeyPath(deps.config.historyRoot),
    apps: mcpToolsOf(granted),
});

// The Claude Code harness: a native Claude turn's subscription OAuth (with mid-turn refresh) or the translator endpoint a
// routed provider rides. Credentials resolve through harness-credentials.ts; its refusals become the connect-gate's error.
// A Claude turn loads the devices server when it asks for it (devices-on-demand.ts), and its prompt says so.
const onDemandReach = (reach: HostDeviceReach | undefined): HostDeviceReach | undefined => (reach === undefined ? undefined : { ...reach, onDemand: true });

// The servers the prompt names, each only where its tools can actually be called.
const mountedFlags = (sdkServers: ReturnType<typeof harnessServers>): Pick<TurnTools, "diagnostics" | "audio" | "camera" | "watch"> => ({
    ...opt("diagnostics", sdkServers["diagnostics"] === undefined ? undefined : true),
    ...opt("audio", sdkServers["audio"] === undefined ? undefined : true),
    ...opt("camera", sdkServers["camera"] === undefined ? undefined : true),
    ...opt("watch", sdkServers["watch"] === undefined ? false : undefined),
});

// A `run_in_background` job outlives this turn, so its completion is delivered to a conversation rather than to the process
// that started it; the same profile the watch takes, for the same reason. A call filed as a job when it ran past its soft
// timeout is told about to this turn as it goes, where the runtime takes words mid-turn (job-news.ts).
const jobSeedOf = (deps: HarnessPlanDeps, input: RoutedAgentTurn): BackgroundJobSeed | undefined =>
    input.conversationId === undefined
        ? undefined
        : {
              historyRoot: deps.config.historyRoot,
              conversationId: input.conversationId,
              profile: profileOf(input),
              conversations: deps.conversations,
              ...opt("news", jobNewsStarter(deps.conversations, input)),
          };

export const planHarnessTurn = async (
    deps: HarnessPlanDeps,
    input: RoutedAgentTurn,
    context: TurnContext,
    granted: readonly Capability[],
): Promise<TurnArmPlan> => {
    const [resolved, settings] = await harnessReads(deps, input, context);
    if (!resolved.ok) {
        return { ok: false, ...opt("code", resolved.code), message: resolved.message, ...opt("account", resolved.account) };
    }
    // Behind the privacy shield's gateway while it is on or watching, and a stored Claude account's turn always, for the
    // account's current token to go in place of this one; a policy that can't be read refuses the turn rather than
    // letting it run unshielded.
    let credential: HarnessCredential;
    try {
        credential = await shieldHarnessCredential(deps.privacyShield, harnessCredentialOf(resolved.credentials), {
            provider: input.agent ?? "claude",
            conversationId: input.conversationId,
            account: resolved.credentials.account,
        });
    } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : "the privacy shield's policy could not be read" };
    }
    // A sealed request reads nothing past its prompt: nothing is mounted for it and no hook is wired, so its credential,
    // behind the gateway like a turn's, and the model that credential resolves to are all this arm decides for it.
    if (context.base.policy.sealed === true) {
        return armPlan(deps.agent, { ...context.base, spec: harnessSpec(deps, input, context, resolved.credentials, undefined), credential }, resolved.credentials.account);
    }
    // What this turn may reach out of the container, and the owner's own browsers: the cards peerToolsOf mounts, through
    // Services, since the hosts and webext subsystems reach back into this one.
    const hostDevices = onDemandReach(await deps.hostReach(granted));
    const ownBrowsers = await deps.webextReach(granted);
    const ownPhones = await deps.phoneReach(granted);
    // Said only while this sandbox is full and a runner is calm; a reading that fails says nothing.
    // allow(silent-catch): the paragraph is advice; a fleet that cannot be read leaves the turn as it was.
    const pressure = await fleetPressure(deps).catch(() => undefined);
    // Resolved by planTurn and already applied to `granted`; the open, attended fallback is only for the bench.
    const role = context.role ?? turnRole({ roles: [], actsAs: undefined, unattended: false });
    const [mounts, mounted] = await harnessMounts(deps, input, granted, role, turnResultCharsOf(context.base.spec));
    const { browser, tools: remote } = mounted;
    const plugins = mounts.map((mount) => mount.pluginDir);
    const secrets = turnSecretAccess(deps, input, context.base.signal);
    const sdkServers = harnessServers(deps, { input, context, role, browser, desktop: mounted.desktop, granted, secrets, hashlineEdits: settings.hashlineEdits });
    const tools: TurnTools = {
        ...context.base.tools,
        ...(plugins.length > 0 ? { plugins } : {}),
        ...(remote.length > 0 ? { remote } : {}),
        sdkServers,
        ...browserFields(deps.workspace.root, mounted),
        ...mountedFlags(sdkServers),
        ...opt("contextPrune", context.contextPrune === true ? true : undefined),
        hostDevices,
        ...opt("devicesNote", devicesNoteOf(deps.config.historyRoot, input.conversationId)),
        ownBrowsers,
        ownPhones,
        ...opt("fleetPressure", pressure),
        ...harnessAccounts(deps, input, context, granted),
        ...shellTools(deps, settings),
        outputLogsDir: join(deps.config.historyRoot, "logs"),
        // Pages drawn in the chat, unless the owner switched them off; an unattended turn still may, its card waiting, but
        // not a spawned child, whose parent reads its report rather than its chat.
        ...opt("pages", pagesOffered(settings.chatPages, context) ? pagesPlan(deps, granted) : undefined),
        // Every stored credential masked to its reference in tool results, unconditional since this isn't a saving worth
        // trading away.
        secrets,
    };
    const surroundings = surroundingsOf(deps, input, context, tools);
    // Hooks in Claude Code's settings files, or in a plugin the image does not ship, that the owner has not approved in
    // this form switch every hook off.
    const gated = await deps.perf.track("turn.plan.hooks", {}, () =>
        withSettingsHookGate(
            deps.config.historyRoot,
            input.conversationId,
            {
                spec: harnessSpec(deps, input, context, resolved.credentials, surroundings),
                policy: harnessPolicy(context.base.policy, settings, context, skillReachOf(deps, granted, role, mounted.guests)),
            },
            gatedPlugins(mounts),
            deps.guardrails.rule("capabilities.extensions").rule === "allow",
        ),
    );
    return armPlan(
        releasingMounts(deps.agent, mounted),
        {
            ...context.base,
            ...gated,
            tools,
            credential,
            hooks: {
                // At `turn.ending` only what a repository declared runs: an owner's rule left standing there from before
                // the moment came back stays inert (repo-checks.ts's declaredChecks).
                ...harnessHooks(deps, context, standing(settings.rules, "file.edited"), declaredChecks(standing(settings.rules, "turn.ending"))),
                ...opt("backgroundJobs", jobSeedOf(deps, input)),
            },
        },
        resolved.credentials.account,
    );
};
