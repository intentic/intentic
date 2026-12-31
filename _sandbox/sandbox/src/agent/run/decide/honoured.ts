import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import { decideEffort, type ResolvedReasoning } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import type { CredentialGate } from "@intentic/sandbox-contract/schemas/secrets";
import type { SandboxSettings, SystemPromptMode } from "@intentic/sandbox-contract/schemas/settings";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { envSuffix } from "@intentic/sandbox-contract/policy/capability-env";
import { handedDirsOf } from "../../../conversations/worktrees/isolation.js";
import { jsExecutionPlanOf } from "../../../execution/js-runtime.js";
import { roleScopeOf } from "../../../roles/role-scope.js";
import { type TurnRole, roleCliEnv, roleDisallowedTools, roleNote, roleWithheldAccounts, unattendedAccountsNote } from "../../../roles/roles.js";
import { gatedCliEnv, gatedCredentialsNote, gatedSkills } from "../../../secrets/credential-gating.js";
import { outOfReachNote, reachCliEnv, withinReach } from "../../../secrets/credential-reach.js";
import { gatewayHeld, shellEnvOf } from "../../../capabilities/cli-env.js";
import { SKILL_CATALOG_NOTE_TITLE, skillCatalogNoteOf } from "../../../store/loaded-skills.js";
import { catalogFor } from "./turn-skills.js";
import { resolveWithin } from "../../../workspace/files/workspace-files-paths.js";
import { type InstallReach, setupNoticeFor, setupNoticeTitle } from "../../../workspace/layout/workspace-setup.js";
import { turnPromptPlacement } from "../../prompt/system-prompt.js";
import {
    fencedNote,
    fencedReminder,
    ownCheckoutNote,
    ownCheckoutReminder,
    sharedTreeNote,
    withKeptSeparate,
    worktreeNote,
    worktreeReminder,
} from "../../prompt/turn-preamble.js";
import { promptTrim } from "../../prompt/window/context-trim.js";
import { skillIndexCut } from "./harness-profile.js";
import { turnTimeoutsOf } from "./turn-timeouts.js";
import { WORKSPACE_MAP_NOTE_TITLE } from "@intentic/agent-context/workspace-map";
import type { TurnBase, TurnPolicy, TurnSpec, TurnTools } from "../../providers/agent-request.js";
import { opt } from "../../../opt.js";
import { awayNow, withAwayQuestions } from "../../away/away.js";
import { editorQuietMs, peopleAtEditor } from "../../../system/presence.js";
import type { TurnContext } from "../../providers/adapter.js";
import type { AdmittedTurnFacts } from "./turn-facts.js";
import { notesDue, type TurnPremise } from "./turn-premise.js";
import { SPAWN_NOTE_TITLE } from "../../../sessions/vocabulary/prompt-envelope.js";

// The one point every provider arm passes through: controls a runtime cannot honour are dropped, and every
// runtime-agnostic fact (worktree, dependency readiness, role shelves, credential gates, standing instructions) is
// applied once here rather than drifting per arm. Pure: whatever it needs from disk is already in the facts.

// Which system prompt the turn runs on: the role's answer, already resolved against the sandbox's (rolePrompt).
export interface TurnPrompt {
    readonly mode: SystemPromptMode;
    readonly systemPrompt: string;
}

// Through the workspace escape guard: a folder that fails it is dropped rather than refused, so a typo opens the root.
const startPathOf = (startIn: string | undefined, effectiveCwd: string): string | undefined =>
    startIn === undefined || startIn === "" ? undefined : resolveWithin(effectiveCwd, startIn);

// What the turn may reach. The environment passes two filters, the role's and the gate's, and a connector caught by
// either loses every variable carrying its suffix; a withheld credential's skill is denied with it, since it would dangle.
// A third filter runs first and answers to nobody: what the people the conversation works for were not given loses its
// variables (the gateway's addresses too) and its skill, whatever the role or a release would say.
const turnAccess = (facts: AdmittedTurnFacts, base: TurnBase, role: TurnRole, withheldMounts: readonly CredentialGate[]) => {
    const outOfReach = withinReach(facts.installed, facts.reach).withheld;
    const reachEnv = base.tools.cliEnv === undefined ? undefined : reachCliEnv(base.tools.cliEnv, outOfReach, envSuffix);
    const roleEnv = reachEnv === undefined ? undefined : roleCliEnv(reachEnv, facts.installed, role, envSuffix);
    const gatedEnv =
        roleEnv === undefined
            ? undefined
            : gatedCliEnv(roleEnv, facts.installed, facts.gates, facts.releases, envSuffix, gatewayHeld);
    const withheld = [...withheldMounts, ...(gatedEnv?.withheld ?? [])];
    return {
        // Git's rewrites onto the credential gateway are folded in only now, from the cards both filters kept.
        shellEnv: gatedEnv === undefined ? undefined : shellEnvOf(gatedEnv.cliEnv),
        withheld,
        denied: [
            ...(base.policy.disallowedTools ?? []),
            ...roleDisallowedTools(role, facts.installed),
            ...gatedSkills(withheld),
            ...outOfReach.map((capability) => `Skill(${capability.id})`),
        ],
    };
};

// Composed by planning but not read off the facts: the teaching for a shell-only spawn door.
export interface PlannedNotes {
    readonly spawn: string | undefined;
}

// Where the turn's own install would write: a namespace gives it its own copy, a cwd-only runtime's dependency
// folders are links into the main tree, and a role without the power to change the workspace installs nothing.
const installReachOf = (isolated: boolean, capabilities: AgentCapabilities, canInstall: boolean): InstallReach =>
    !canInstall ? "ask-owner" : !isolated ? "main-tree" : capabilities.isolation === "namespace" ? "own-copy" : "ask-owner";

// The skills a denied list names (`Skill(<id>)`, written by the role, the gates and the reach filter alike), so the
// catalogue leaves out what the turn may not use instead of advertising it.
const deniedSkillNames = (denied: readonly string[]): ReadonlySet<string> =>
    new Set(denied.flatMap((rule) => /^Skill\((.+)\)$/.exec(rule)?.slice(1, 2) ?? []));

// Where the turn's files live, in full on a session's first turn and as a reminder after. Every placement is told one:
// a turn that guesses takes its own checkout for the shared one, or the reverse.
type RootKind = "fenced" | "own" | "jailed" | "shared";

// What the workspace root is to this turn. A fenced turn's sandbox holds only its folders and no git. A turn whose runtime
// sees its own worktree AT the root (a namespace's bind mount, or the whole-workspace jail) cannot see the shared
// checkout, and in the jail no other conversation's either. A main-tree turn's root is the shared checkout. A cwd
// runtime's root stays the shared one too, said by its own note below.
const rootKindOf = (isolation: TurnSpec["isolation"], capabilities: AgentCapabilities, isolated: boolean): RootKind | undefined => {
    const whole = isolation?.plan.fence?.whole !== undefined;
    if (isolation?.anchor?.sandbox !== undefined && !whole) {
        return "fenced";
    }
    if (!isolated) {
        return "shared";
    }
    if (whole) {
        return "jailed";
    }
    return capabilities.isolation === "namespace" ? "own" : undefined;
};

// A fenced or jailed turn is reminded on every turn, as a cwd runtime is: git failing or worktrees listed as prunable
// keep inviting it to go looking. A namespaced or main-tree turn is told once, and its session's history holds it.
const rootNote = (kind: RootKind, root: string, first: boolean): TurnNote | undefined => {
    switch (kind) {
        case "fenced":
            return first ? fencedNote(root) : fencedReminder(root);
        case "jailed":
            return first ? ownCheckoutNote(root, true) : ownCheckoutReminder(root);
        case "own":
            return first ? ownCheckoutNote(root, false) : undefined;
        case "shared":
            return first ? sharedTreeNote(root) : undefined;
    }
};

const treeNotes = (facts: AdmittedTurnFacts, context: TurnContext, capabilities: AgentCapabilities, isolated: boolean): TurnNote[] => {
    // In full whenever the model's session holds none of it: a fresh session, or a compaction that summarized it away.
    const first = notesDue(facts.entry?.totals.turns ?? 0, context.base.spec.sessionId, facts.entry);
    const kind = rootKindOf(context.base.spec.isolation, capabilities, isolated);
    const said = kind === undefined ? undefined : rootNote(kind, facts.root, first);
    const notes = [
        ...(isolated && capabilities.isolation === "cwd" ? [first ? worktreeNote(context.localCwd, facts.root) : worktreeReminder(facts.root)] : []),
        ...(said === undefined ? [] : [said]),
    ];
    // A home's own answer is not read at its land (turn-landing.ts homeOverride), so none is said of it.
    const kept = isolated && facts.entry?.identity.home !== true && facts.entry?.postures.autoLand === false;
    return kept ? withKeptSeparate(notes) : notes;
};

// What the turn is told about its tree and what the workspace holds, in the order it reads them.
const workspaceNotes = (
    facts: AdmittedTurnFacts,
    context: TurnContext,
    capabilities: AgentCapabilities,
    send: TurnPremise["send"],
    isolated: boolean,
    canInstall: boolean,
    access: { readonly denied: readonly string[]; readonly role: string | undefined },
): TurnNote[] => {
    const setupNotice = setupNoticeFor(facts.setup, installReachOf(isolated, capabilities, canInstall));
    const skillCatalogNote =
        facts.skillCatalog === undefined
            ? undefined
            : skillCatalogNoteOf(
                  catalogFor(facts.skillCatalog, access.role),
                  deniedSkillNames(access.denied),
                  skillIndexCut(context.harnessProfile, facts.declared?.window),
              );
    return [
        ...treeNotes(facts, context, capabilities, isolated),
        ...(send.map && facts.mapNote !== undefined ? [{ title: WORKSPACE_MAP_NOTE_TITLE, text: facts.mapNote }] : []),
        // After the map, which draws the tree, and before the skills: what the tree holds is the next question it raises.
        ...[facts.contextNote].filter((note) => note !== undefined),
        // Beside it: for a fresh session, the work it started from, which is the rest of what its tree holds; for a home
        // conversation, the policy it orchestrates by.
        ...[facts.fresh?.note, facts.homeNote].filter((note) => note !== undefined),
        ...(skillCatalogNote === undefined ? [] : [{ title: SKILL_CATALOG_NOTE_TITLE, text: skillCatalogNote }]),
        // Only where the runtime has no readiness tools and hooks, which would otherwise repeat these facts every turn.
        ...(setupNotice !== undefined && capabilities.mcp !== "full" ? [{ title: setupNoticeTitle(setupNotice), text: setupNotice }] : []),
    ];
};

// What the turn is taught, what it cannot reach and why, and what runs after its work lands.
const turnNotes = (facts: AdmittedTurnFacts, premise: TurnPremise, spawn: string | undefined, withheld: readonly CredentialGate[]): TurnNote[] => [
    ...(spawn === undefined ? [] : [{ title: SPAWN_NOTE_TITLE, text: spawn }]),
    // On every turn missing something, not once per conversation: the condition changes the moment someone clicks.
    ...[gatedCredentialsNote(withheld)].filter((note) => note !== undefined),
    // What the people it works for were not given, said apart from the gates: there is no one to ask for these.
    ...[outOfReachNote(facts.reach, withinReach(facts.installed, facts.reach).withheld)].filter((note) => note !== undefined),
    // The other reason an account can be missing: nobody is at the composer, so the turn acts as no one.
    ...[unattendedAccountsNote(premise.role, roleWithheldAccounts(facts.installed, premise.role))].filter((note) => note !== undefined),
    // Every runtime alike, isolated or not: no runtime runs a check at its end any more, so none is told of one.
    ...[facts.landingChecksNote].filter((note) => note !== undefined),
    // Who else is changing the files this conversation changed, each named once (conversations/files-in-flight.ts).
    ...[facts.inFlightNote].filter((note) => note !== undefined),
    // Its landed work a person took back out: what its own history says is in the workspace and is not.
    ...[facts.undoneNote].filter((note) => note !== undefined),
    // What was answered with no message, before the one there is.
    ...[facts.answeredNote].filter((note) => note !== undefined),
    // Right above the words it is about: whose they are (context/speaker-note.ts).
    ...[facts.speakerNote].filter((note) => note !== undefined),
    // Last, right above the brief it rides with: what a spawned child is told before its task (subagents/starting/child-preamble.ts).
    ...[facts.childNote].filter((note) => note !== undefined),
];

// The posture the route folded into the request, kept only where this runtime's record honours it; anything else
// travels as the absence that already meant its default.
export const honouredPolicy = (
    base: Pick<TurnBase, "policy">,
    capabilities: Pick<AgentCapabilities, "permissions">,
): Pick<TurnPolicy, "permissionMode"> =>
    // A "plan" runtime knows only propose-then-approve or run, and every other mode means the second.
    base.policy.permissionMode !== undefined && (capabilities.permissions === "modes" || base.policy.permissionMode === "plan")
        ? { permissionMode: base.policy.permissionMode }
        : {};

// The effort is the one decideEffort settles on for the model's profile and this runtime: the profile's default where the
// turn named none, nothing under `omit`, and nothing for a value the runtime cannot send (a stale pin's `27b`); one off a
// declared list was refused before this (turn-decision.ts).
const sentEffort = (base: TurnBase, capabilities: AgentCapabilities, profile: ResolvedReasoning | undefined): string | undefined => {
    if (!capabilities.effort) {
        return undefined;
    }
    const verdict = decideEffort(base.spec.effort, profile, capabilities.runtime);
    return verdict.kind === "send" ? verdict.effort : undefined;
};

const honouredReasoning = (
    base: TurnBase,
    capabilities: AgentCapabilities,
    profile: ResolvedReasoning | undefined,
): Pick<TurnSpec, "effort" | "fast"> => ({
    ...opt("effort", sentEffort(base, capabilities, profile)),
    // Only a loop that can ask for it (Claude Code, Codex); planHarnessTurn withholds it again from a Claude Code turn on a
    // non-first-party endpoint.
    ...(base.spec.fast === true && capabilities.fastMode ? { fast: base.spec.fast } : {}),
});

// The JS backend's plan, where role, tree and filtered environment are all in hand. Gated on the runtime hosting it
// and on the card, so an ungranted backend is absent rather than present-and-refused.
const jsExecutionFor = (
    capabilities: AgentCapabilities,
    role: TurnRole,
    context: TurnContext,
    startPath: string | undefined,
    shellEnv: Record<string, string> | undefined,
): TurnTools["jsExecution"] =>
    capabilities.execution.includes("js") ? ownedBy(jsExecutionPlanOf(role, { root: context.effectiveCwd, cwd: startPath ?? context.base.spec.cwd }, { ...shellEnv }), context) : undefined;

// The plan with the turn's conversation as the owner of what it runs.
const ownedBy = (plan: TurnTools["jsExecution"], context: TurnContext): TurnTools["jsExecution"] =>
    plan === undefined ? undefined : { ...plan, ...opt("owner", context.base.spec.conversationId) };

export const honoured = (
    facts: AdmittedTurnFacts,
    context: TurnContext,
    // The owner's settings with the repositories' declared checks merged into the rules.
    settings: SandboxSettings,
    capabilities: AgentCapabilities,
    premise: TurnPremise,
    prompt: TurnPrompt,
    // Mounts the gate filter already took from the manifest; the environment's own withholding is built here.
    withheldMounts: readonly CredentialGate[],
    planned: PlannedNotes,
): TurnBase => {
    const { role, send } = premise;
    const { base } = context;
    // The three controls come back only where the runtime honours them (honouredPolicy/Reasoning); the rest are rebuilt.
    const { effort: _effort, fast: _fast, ...spec } = base.spec;
    const { permissionMode: _mode, disallowedTools: _denied, ...policy } = base.policy;
    const { cliEnv: _env, ...tools } = base.tools;
    // An isolated conversation's worktree is not the workspace root; a main-tree turn has nothing to say about it.
    const isolated = context.localCwd !== facts.root;
    const startPath = startPathOf(premise.startIn, context.effectiveCwd);
    const placement = turnPromptPlacement({
        capabilities,
        ...prompt,
        ...opt("roleNote", roleNote(role)),
        ...opt("memoryNote", facts.memoryNote),
        // What the window will not pay for: this product's guidance, and on the smallest windows the base prompt too.
        ...opt("trim", promptTrim(context.contextTrim)),
    });
    const access = turnAccess(facts, base, role, withheldMounts);
    return {
        ...base,
        spec: {
            ...spec,
            // The card's briefing applied to the whole list, so a note it dropped cannot survive on a path nobody guarded.
            notes: premise.briefing.keep([
                // First, when there is one: who the turn acts as belongs ahead of anything about files or tools.
                ...(placement.userNotes ?? []),
                ...workspaceNotes(facts, context, capabilities, send, isolated, role.powers.files === "write" && role.powers.shell, {
                    denied: access.denied,
                    role: role.role?.id,
                }),
                ...turnNotes(facts, premise, planned.spawn, access.withheld),
            ]),
            systemPromptMode: prompt.mode,
            ...opt("systemPrompt", placement.systemPrompt),
            ...opt("systemAppend", placement.systemAppend),
            ...opt("stablePrompt", premise.stablePrompt),
            ...opt("guidanceOnDemand", premise.guidanceOnDemand),
            ...opt("meterLine", premise.meterLine),
            harnessProfile: premise.harnessProfile,
            ...opt("declaredWindow", facts.declared?.window),
            // A server on the owner's own hardware may take minutes to its first token: every loop waits for it.
            ...opt("timeouts", turnTimeoutsOf(premise.harnessProfile, facts.harness.endpoint)),
            ...opt("reviewScope", facts.fresh?.review),
            sessionStore: facts.sessionStore,
            ...opt("cwd", startPath),
            // A fact about that cwd: only an isolated turn works in a copy of its own. Read by the command gate.
            ownCheckout: isolated,
            ...honouredReasoning(base, capabilities, facts.reasoning?.profile),
        },
        policy: {
            ...policy,
            // Read from the pair's own record, so a lying row changes turn behavior and not just what the composer shows.
            rulebook: capabilities.rulebook,
            dependencyInstallAllowed: role.powers.files === "write" && role.powers.shell,
            // Whether the owner is away as the turn starts, which its instructions say (agent/away). A runner reads the
            // parent's editor, captured with planning, never its own empty roster. What a question gets then is the
            // guardrails' answer (away.ts withAwayQuestions).
            ...opt(
                "away",
                (() => {
                    const presence = facts.editorPresence ?? { atEditor: peopleAtEditor, quietMs: editorQuietMs };
                    return awayNow(withAwayQuestions(settings, facts.awayRule ?? "allow"), presence.atEditor(), presence.quietMs());
                })(),
            ),
            // Whether the owner has said to carry on without stopping for a go-ahead (decide/proceed.ts).
            ...opt("proceed", facts.proceed === true ? true : undefined),
            // The owner's guardrail posture, which its guidance names.
            ...opt("posture", facts.posture),
            // Whether the sandbox runs hands-off, which its guidance and its command gate read (TurnPolicy.handsOff).
            ...opt("handsOff", settings.mode === "hands-off" ? true : undefined),
            // Anchored at the workspace root, not the start folder: a role may start in one repo and read a sibling. The
            // start folder goes along, since that is where the turn runs and what a relative path is read from.
            ...opt(
                "roleScope",
                roleScopeOf(role, context.effectiveCwd, {
                    root: facts.root,
                    ...opt("start", startPath),
                    ...opt("checkout", base.spec.isolation?.plan),
                    ...opt("visitors", facts.visitors),
                    copies: {
                        ...facts.copies,
                        ...opt("conversationId", base.spec.conversationId),
                        handed: handedDirsOf(base.spec.isolation?.anchor),
                    },
                }),
            ),
            ...(access.denied.length > 0 ? { disallowedTools: access.denied } : {}),
            ...honouredPolicy(base, capabilities),
        },
        tools: {
            ...tools,
            ...(access.shellEnv !== undefined && Object.keys(access.shellEnv).length > 0 ? { cliEnv: access.shellEnv } : {}),
            ...opt("jsExecution", jsExecutionFor(capabilities, role, context, startPath, access.shellEnv)),
        },
    };
};
