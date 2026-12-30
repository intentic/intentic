import { z } from "zod";
import { withoutDefaults } from "../documents/choices.js";
import { at, drop, dropAll, fold, isJsonObject, type JsonObject, mapValue, rename, retype, transform } from "../documents/conversions.js";
import { type ModelRole, ROLES_BEFORE_CONTRIBUTIONS } from "../models/model-roles.js";
import { setupsFromRoleLists } from "../models/model-setups.js";
import { ModelPinSchema, type ModelPin } from "./agent.js";
import { CACHE_KEEP_DAYS_DEFAULT, RAW_OUTPUT_KEEP_DAYS_DEFAULT, RESTORE_POINT_KEEP_DAYS_DEFAULT } from "./data-protection.js";
import type { RuleSchema } from "./settings.js";
import { LimitPolicySchema, RetryPolicySchema } from "./turn-break.js";

// The conversions the settings shape has had, oldest first: what brings any earlier release's settings to
// SandboxSettingsSchema. Two documents carry this shape, the daemon's settings.json and a sandbox.toml's [settings]
// table, and both read through this one list; it sits beside the schema so that neither reader has to reach into the
// other for it. A name retired here stays retired: no later setting may take it to mean something else.

// Rules at a moment or with an action a later version withdrew (the `push.starting` moment, `instruct` actions, three
// built-in checks) can never run, and one of them made the whole file unreadable, every setting in it with it.
const RETIRED_MOMENTS: ReadonlySet<unknown> = new Set(["push.starting"]);
const RETIRED_ACTIONS: ReadonlySet<unknown> = new Set(["instruct"]);
const RETIRED_BUILTINS: ReadonlySet<unknown> = new Set(["verify-edits", "verify-removals", "verify-tests"]);

const isRetiredRule = (rule: unknown): boolean => {
    if (!isJsonObject(rule)) {
        return false;
    }
    const action = isJsonObject(rule["action"]) ? rule["action"] : {};
    return (
        RETIRED_MOMENTS.has(rule["moment"]) ||
        RETIRED_ACTIONS.has(action["kind"]) ||
        (action["kind"] === "builtin" && RETIRED_BUILTINS.has(action["name"]))
    );
};

const holdsRetiredRule = (value: unknown): value is readonly unknown[] => Array.isArray(value) && value.some(isRetiredRule);

// An owner's rule at the `turn.ending` moment reads and runs nothing, since only the checks a repository declares run
// there (its moment and the `verify-ui-edits` built-in stay in the read schema so a file written before reads); dropped,
// so it stops showing as a rule the owner has and stops travelling with the settings.
const isInertRule = (rule: unknown): boolean =>
    isJsonObject(rule) &&
    (rule["moment"] === "turn.ending" ||
        (isJsonObject(rule["action"]) && rule["action"]["kind"] === "builtin" && rule["action"]["name"] === "verify-ui-edits"));

const holdsInertRule = (value: unknown): value is readonly unknown[] => Array.isArray(value) && value.some(isInertRule);

// keep-warm's four top-level settings (2026-09-26), folded into the one `keepWarm` object; a value of the wrong type is
// left out, for the schema's own default to fill.
const KEEP_WARM_FLAT = ["keepWarm", "keepWarmHours", "keepWarmMinTokens", "keepWarmReserve"] as const;
const FlatSwitch = z.boolean();
const FlatNumber = z.number();
// keep-warm's knobs as the object held them until 2026-12-19, when every one became the sandbox's own decision. Exported so
// the conversion below, which a release shipped, keeps the text it shipped with.
export interface KeepWarmSettings {
    auto: boolean;
    subagents: boolean;
    hours: number;
    minTokens: number;
    reserve: number;
}
const keepWarmObject = fold("folds keepWarm, keepWarmHours, keepWarmMinTokens and keepWarmReserve into one keepWarm object", {
    from: KEEP_WARM_FLAT,
    into: "keepWarm",
    applies: (settings) => FlatSwitch.safeParse(settings["keepWarm"]).success || KEEP_WARM_FLAT.slice(1).some((key) => Object.hasOwn(settings, key)),
    convert: ({ keepWarm, keepWarmHours, keepWarmMinTokens, keepWarmReserve }): Partial<KeepWarmSettings> => {
        const folded: Partial<KeepWarmSettings> = {};
        const auto = FlatSwitch.safeParse(keepWarm);
        const hours = FlatNumber.safeParse(keepWarmHours);
        const minTokens = FlatNumber.safeParse(keepWarmMinTokens);
        const reserve = FlatNumber.safeParse(keepWarmReserve);
        if (auto.success) {
            folded.auto = auto.data;
        }
        if (hours.success) {
            folded.hours = hours.data;
        }
        if (minTokens.success) {
            folded.minTokens = minTokens.data;
        }
        if (reserve.success) {
            folded.reserve = reserve.data;
        }
        return folded;
    },
});

// The Refactors job (2026-10-09): a refactor started from a repository's Health tab used to name no job and opened on
// whatever model the composer last held. A file from before it inherits the Maintenance chores list, the job nearest in
// kind, so the owner's choice for work they start carries over instead of the new job opening empty. Only while the key
// is absent: an owner who later empties it stores [], which this leaves alone.
type RolesWithChores = JsonObject & { readonly "maintenance-chore": readonly unknown[] };
const holdsChoresWithoutRefactors = (roles: JsonObject): roles is RolesWithChores =>
    !Object.hasOwn(roles, "refactor-run") && Array.isArray(roles["maintenance-chore"]) && roles["maintenance-chore"].length > 0;
const refactorsFromChores = transform(
    "gives the new Refactors job the Maintenance chores list",
    holdsChoresWithoutRefactors,
    (roles): JsonObject => ({ ...roles, "refactor-run": roles["maintenance-chore"] }),
);

// Setups (2026-10-12): a job no longer holds a model list of its own (`modelRoles`) beside one default list
// (`modelDefault`); it runs on a named setup it shares with other jobs. Jobs that held the same list share one setup, a
// list most of whose jobs are suggested a preset becomes that preset, and a job that held none, or an empty one, is on
// none, which runs it exactly as before: not at all. A list that does not read (a role this version does not know, a malformed pin) is left out rather than refusing
// the whole file, the same reading the schema gave it. The jobs it reads are the table's of 2026-11-26, frozen
// (ROLES_BEFORE_CONTRIBUTIONS): six of them moved to their extensions' manifests that day, and a file this converts still
// names them.
const PinList = z.array(ModelPinSchema);
const holdsRoleLists = (settings: JsonObject): settings is JsonObject =>
    Object.hasOwn(settings, "modelRoles") || Object.hasOwn(settings, "modelDefault");
const roleListsIntoSetups = transform(
    "folds modelRoles and modelDefault into setups (modelSetups, roleSetups)",
    holdsRoleLists,
    (settings): JsonObject => {
        const { modelRoles, modelDefault, ...rest } = settings;
        const fallback = PinList.safeParse(modelDefault);
        const lists: Partial<Record<ModelRole, ModelPin[]>> = {};
        for (const { id } of ROLES_BEFORE_CONTRIBUTIONS) {
            const own = isJsonObject(modelRoles) ? PinList.safeParse(modelRoles[id]) : undefined;
            const list = own?.success === true ? own.data : fallback.success && fallback.data.length > 0 ? fallback.data : undefined;
            if (list !== undefined) {
                lists[id] = list;
            }
        }
        const { modelSetups, roleSetups } = setupsFromRoleLists(lists);
        return { ...rest, modelSetups, roleSetups };
    },
);

// The rules on starting a subagent (`agents.spawn`, `agents.spawn.<provider>`), which lived in the action rules' book and
// were read by no outward action's gate.
const isSpawnRule = (key: string): boolean => key === "agents.spawn" || key.startsWith("agents.spawn.");
const spawnRulesRetired = transform(
    "drops the rules on starting a subagent, replaced by the guardrails' agents.spawnAfterOutside",
    (rules): rules is JsonObject => Object.keys(rules).some(isSpawnRule),
    (rules): JsonObject => Object.fromEntries(Object.entries(rules).filter(([key]) => !isSpawnRule(key))),
);

const restorePointsKept = fold("carries restorePointDays into restorePointKeepDays, a stored zero taking the 30-day default", {
    from: ["restorePointDays"],
    into: "restorePointKeepDays",
    applies: (retention) => Object.hasOwn(retention, "restorePointDays"),
    convert: ({ restorePointDays }, retention) => {
        // A file that already names the new key (a definition written for both) keeps it.
        const kept = FlatNumber.safeParse(retention["restorePointKeepDays"]);
        if (kept.success) {
            return kept.data;
        }
        const chosen = FlatNumber.safeParse(restorePointDays);
        return chosen.success && chosen.data > 0 ? chosen.data : RESTORE_POINT_KEEP_DAYS_DEFAULT;
    },
});

// Turn breaks follow the mode (2026-12-19, sandbox-mode.ts MODE_TURN_BREAKS). `limitPolicy`, `outagePolicy` and
// `stopPolicy` held `wait` both where the owner chose to wait and where a save wrote the default, which no reading can
// tell apart: a stored `wait` follows the mode (which, hands-on, still waits), and any other answer stays the owner's own,
// in `turnBreaks`. One that does not read is left out, to follow the mode, rather than refusing the whole file.
const BREAK_KEYS = { limitPolicy: "limit", outagePolicy: "outage", stopPolicy: "stopped" } as const;
const BREAK_ANSWERS = { limit: LimitPolicySchema, outage: RetryPolicySchema, stopped: RetryPolicySchema } as const;
const turnBreaksFolded = fold("folds limitPolicy, outagePolicy and stopPolicy into turnBreaks, a stored wait following the mode", {
    from: ["limitPolicy", "outagePolicy", "stopPolicy"],
    into: "turnBreaks",
    applies: (settings) => Object.keys(BREAK_KEYS).some((key) => Object.hasOwn(settings, key)),
    convert: (fields, settings): JsonObject => {
        // A file written for both shapes (a definition) keeps what it already says in the new one.
        const kept: JsonObject = isJsonObject(settings["turnBreaks"]) ? { ...settings["turnBreaks"] } : {};
        for (const [from, ending] of Object.entries(BREAK_KEYS)) {
            const answer = BREAK_ANSWERS[ending].safeParse(fields[from as keyof typeof BREAK_KEYS]);
            if (answer.success && answer.data !== "wait" && !Object.hasOwn(kept, ending)) {
                kept[ending] = answer.data;
            }
        }
        return kept;
    },
});

// Night hours on for every sandbox (2026-12-20). Their switch, `on`, held false both where the owner turned night hours off
// and where a save wrote what was the default until 2026-12-19, which no reading can tell apart: it is retired into
// `daily`, a stored value takes the new default and keeps its own hours, and an owner who wants no nights switches it off.
const nightHoursDaily = fold("carries on into daily, a stored value taking the new default (on) and keeping its hours", {
    from: ["on"],
    into: "daily",
    applies: (hours) => Object.hasOwn(hours, "on"),
    convert: (_fields, hours) => {
        // A value that already names the new key (a definition written for both) keeps it.
        const kept = FlatSwitch.safeParse(hours["daily"]);
        return kept.success ? kept.data : true;
    },
});

// Converted documents and raw command output kept 30 and 14 days by every sandbox (2026-12-20), as restore points were
// on 2026-10-18: `cacheDays` and `rawOutputDays` held zero both where the owner chose to keep every copy and where a
// save wrote the old default, so each is retired, a positive choice carries over, and a stored zero takes the default.
const daysKept = <const From extends string, const Into extends string>(from: From, into: Into, fallback: number) =>
    fold(`carries ${from} into ${into}, a stored zero taking the ${fallback}-day default`, {
        from: [from],
        into,
        applies: (retention) => Object.hasOwn(retention, from),
        convert: (fields, retention) => {
            const kept = FlatNumber.safeParse(retention[into]);
            if (kept.success) {
                return kept.data;
            }
            const chosen = FlatNumber.safeParse(fields[from]);
            return chosen.success && chosen.data > 0 ? chosen.data : fallback;
        },
    });

// SETTINGS HOLD ONLY WHAT WAS CHOSEN (2026-12-21). Until then every save wrote every setting, so a file named the default
// of the day whether the owner chose it or never went near it, and a default could change only by retiring its key. A file
// such a save wrote is told by naming settings that have been there from the start and that nobody names to leave empty;
// what it holds at the default those builds shared is dropped, and reads as the default from then on. It runs on every
// read, so a file an older build rewrote after a rollback, or one a bundle brought, comes through the same way.
//
// The defaults are those builds' own, frozen: a default changed later must not be compared with here, or a file written
// before it would keep the old one as if it had been chosen. `workspaceMap` is left out, the one key a stored default is
// told apart from no choice by: settings.json reads it as off where the file does not name it (settings-store.ts), so a
// stored `true` is kept.
const WHOLE_SAVES_NAMED = ["systemPrompt", "outputCleaners", "changelogRepos", "actionRules"] as const;
const WHOLE_SAVES_DEFAULTS: JsonObject = {
    mode: "hands-on",
    timezone: "",
    skills: ["lsp", "fileq"],
    roleRouting: true,
    chatPages: true,
    documentSearch: true,
    sleepWhenUnused: true,
    systemPromptMode: "intentic",
    systemPrompt: "",
    outputCleaners: "",
    modelSetups: [],
    autoModelGuidance: "",
    changelogRepos: [],
    agentRetentionDays: 3,
    heldCheckoutDays: 7,
    commitAttribution: "trailer",
    turnBreaks: {},
    memoryPolicy: "resend",
    memoryKillPolicy: "resume",
    limitHandoff: "suggested",
    followOrigin: true,
    backupDestination: "branch",
    offload: { commands: {}, sessions: "suggest" },
    contextContinues: 0,
    continueWhenNeedMet: true,
    autoResumeOnRestart: true,
    nightHours: { daily: true, from: "23:00", to: "07:00", questions: "decide" },
    adoptedChecks: {},
    rules: [],
    automationFailureLimit: 0,
    gpu: { shells: "on-request" },
    audio: { engine: "auto", diarize: false },
    voice: { replies: true, interrupt: false, speed: 1, voices: {}, wake: { word: "Leon" } },
    retention: { transcriptDays: 0, restorePointKeepDays: 30, privacyVaultDays: 0, cacheKeepDays: 30, rawOutputKeepDays: 14 },
    audit: { retentionDays: 365, recordReads: false, forwardUrl: "", forwardSecret: "" },
    productAnalytics: true,
    searchEngine: "brave",
    recordAgentBrowsing: false,
    aiNotice: { show: false, text: "" },
    admission: { schedule: "allow", event: "allow", listener: "allow", workspace: "allow", workflow: "allow" },
    actionRules: {},
    contacts: { agentMayAccept: false },
};
const chosenOnly = (settings: JsonObject): JsonObject => withoutDefaults(settings, WHOLE_SAVES_DEFAULTS);
const wholeSavesPruned = transform(
    "drops the settings a whole save wrote at their default",
    (settings): settings is JsonObject =>
        WHOLE_SAVES_NAMED.every((key) => Object.hasOwn(settings, key)) && Object.keys(chosenOnly(settings)).length < Object.keys(settings).length,
    chosenOnly,
);

// Night hours became being away (2026-12-22, when-away.ts): the hours are gone, so what carries over is the owner's own off
// (`daily`, which nothing but a person's switch ever wrote false) and a question they kept for the morning. A night begun
// by hand is not carried: nothing took its stamp out after its morning, and one from weeks ago would read as just left.
const nightHoursIntoAway = transform(
    "folds nightHours into whenAway, its hours dropped",
    (settings): settings is JsonObject => Object.hasOwn(settings, "nightHours"),
    (settings): JsonObject => {
        const { nightHours, whenAway, ...rest } = settings;
        const hours = isJsonObject(nightHours) ? nightHours : {};
        const carried: JsonObject = {
            ...(hours["daily"] === false ? { carryOn: false } : {}),
            ...(hours["questions"] === "defer" ? { questions: "defer" } : {}),
            // A file written for both shapes (a definition) keeps what it already says in the new one.
            ...(isJsonObject(whenAway) ? whenAway : {}),
        };
        return Object.keys(carried).length === 0 ? rest : { ...rest, whenAway: carried };
    },
);

export const SETTINGS_HISTORY = [
    // Every setting a release since 2026-08-10 had and this one does not (read off the contract lock's history):
    // retired, so passthrough stops carrying them, a definition naming one still applies, and no later setting may
    // take one of these names to mean something else.
    ...dropAll([
        "agentRunEffort",
        "agentRunModel",
        "agentRunModels",
        "autoFastModels",
        "autoTier",
        "autoTierEagerness",
        "commandJudgeModels",
        "commandRules",
        "contextShelf",
        "dependencyFreshness",
        "explainCommands",
        "iqContext",
        "iqContextHoldout",
        "moveAfterLimit",
        "quickModel",
        "resumeAfterLimit",
        "resumeAfterOutage",
        "sidecars",
        "terseHoldout",
        "terseOutput",
        "testFaultDetection",
    ]),
    retype(
        "rules",
        holdsRetiredRule,
        // What survives the filter is every rule this version can read; the parse after the chain says so.
        (rules) => rules.filter((rule) => !isRetiredRule(rule)) as z.input<typeof RuleSchema>[],
        "drops rules at a withdrawn moment or with a withdrawn action (push.starting, instruct, three built-in checks)",
    ),
    // suggest, the old default, becomes the new default: routing on.
    mapValue("personaRouting", { off: false, suggest: true, auto: true }),
    retype(
        "rules",
        holdsInertRule,
        (rules) => rules.filter((rule) => !isInertRule(rule)) as z.input<typeof RuleSchema>[],
        "drops rules at the retired turn.ending moment (and the verify-ui-edits built-in), which run nothing",
    ),
    keepWarmObject,
    // Where the check after landing ran (2026-09-27): nothing checks work after it lands any more, CI does.
    at("offload", drop("landCheck")),
    // The model list for the fix a refused push offered (2026-09-28): a refused push now says why and offers nothing.
    at("modelRoles", drop("pre-push-fix")),
    // The short guidance form (2026-10-06): it lost its A/B to the full one, which every turn now gets.
    ...dropAll(["leanGuidance", "leanGuidanceHoldout"]),
    // Tool-result clearing (2026-10-12): it lost its A/B, rewriting more of the cache than it saved and failing more calls.
    ...dropAll(["toolResultClearing", "toolResultClearingHoldout"]),
    at("modelRoles", refactorsFromChores),
    roleListsIntoSetups,
    // Restore points kept 30 days by default (2026-10-18). `restorePointDays` held zero both where the owner chose to keep
    // every point and where the settings page had saved the old default, which no reading could tell apart: the key is
    // retired, a positive choice carries over, and a stored zero takes the new default.
    at("retention", restorePointsKept),
    // The field notes (2026-11-06): a ranked brief on this place's traps sent with every turn moved neither failed calls
    // nor calls before the edited file against a held-out half, across two revisions of it, while every call carried it.
    ...dropAll(["fieldNotes", "fieldNotesBudget", "fieldNotesHoldout"]),
    // iq (2026-11-18): teaching agents the workspace search tool moved neither cost, calls nor searches against a held-out
    // half over 1,480 conversations, and the tool itself was removed.
    ...dropAll(["iqSearch", "iqSearchHoldout"]),
    // Personas were renamed roles (2026-11-18): the switch that matches a new chat to one moves with them.
    rename("personaRouting", "roleRouting"),
    // Planning fan-outs by allowance became the only way (2026-11-25): off, a second child started on an account that could
    // not carry it, ran its allowance out and waited for the reset anyway. `subagentReservePercent` at 0 is the loosest plan.
    ...dropAll(["subagentBudget"]),
    // The guardrails (2026-12-02): what the sandbox stops for is the owner's document under
    // the auth root, never this agent-writable file, so the settings it replaced are retired rather than carried over: the
    // safety judge's switch (`sandbox.commands`), the project-install rule (`sandbox.installs`), proceeding without asking
    // (`agents.questions`), the floors for what strangers start (`outside.strangers`), and the rules on subagents
    // (`agents.spawnAfterOutside`).
    ...dropAll(["commandJudge", "projectInstalls", "proceedWithoutAsking"]),
    at("admission", drop("webchat")),
    at("admission", drop("issues")),
    at("admission", drop("contact")),
    at("actionRules", spawnRulesRetired),
    // Guidance has one factual form; the prescription experiment is retired (2026-12-15).
    ...dropAll(["guidanceLean", "guidanceLeanHoldout"]),
    // Settings the engine owns (2026-12-19): each was a switch or a number nobody had a reason to choose differently, or an
    // A/B experiment's share, which now lives in the daemon's own configuration (agent/run/decide/experiments.ts). The
    // fold of keep-warm's flat keys above still runs first, so a file from before it converges, then loses the object too.
    ...dropAll([
        // The five prompt and tool-loading experiments' switches and every holdout share.
        "toolSearch",
        "toolSearchHoldout",
        "stableSystemPrompt",
        "stableSystemPromptHoldout",
        "toolHotSet",
        "toolHotSetHoldout",
        "guidanceOnDemand",
        "guidanceOnDemandHoldout",
        "meterLine",
        "meterLineHoldout",
        "coldTrim",
        "coldTrimHoldout",
        "coldTrimMinTokens",
        "contextPrune",
        "contextPruneHoldout",
        "workspaceMapHoldout",
        "outputHoldout",
        // Tuning numbers: the hand-off lines, how far a subagent reaches, how long a turn runs, a runner's idle time.
        "limitMoveCarryUnder",
        "handoffSummaryOver",
        "homeFreshOver",
        "childRerunHorizonHours",
        "subagentReservePercent",
        "subagentsAtOnce",
        "subagentsPerTurn",
        "subagentDepth",
        "automationThreadsAtOnce",
        "turnCapMinutes",
        "runnerReclaimHours",
        "hashlineEdits",
        "remoteIceServers",
        // Keeping caches warm is decided from the account's remaining allowance.
        "keepWarm",
        // The disk's own rules: what the sandbox does under disk pressure.
        "leanRustBuilds",
        "rustIncrementalOff",
        "sharedCargoTargets",
        "buildOutputIdleHours",
        "diskReapBelowPercent",
        // Replaced by the Pipelines extension's own setting of the same name (2026-11-26); the hand-over that carried an
        // owner's choice into it has had three weeks.
        "autoRepair",
        // The camera's two limits were its only settings.
        "camera",
    ]),
    at("gpu", drop("timeoutMinutes")),
    at("audio", drop("maxListenMinutes")),
    at("audio", drop("keepRecordingsDays")),
    turnBreaksFolded,
    // Night hours on, converted documents kept 30 days and raw command output 14, for every sandbox (2026-12-20).
    at("nightHours", nightHoursDaily),
    at("retention", daysKept("cacheDays", "cacheKeepDays", CACHE_KEEP_DAYS_DEFAULT)),
    at("retention", daysKept("rawOutputDays", "rawOutputKeepDays", RAW_OUTPUT_KEEP_DAYS_DEFAULT)),
    // A GPU pause is what the sandbox found, not what the owner chose (2026-12-21): kept on the history volume since
    // (the daemon's hosts/gpu/gpu-pause.ts, whose boot step takes one still written here).
    at("gpu", drop("pausedFor")),
    wholeSavesPruned,
    nightHoursIntoAway,
    // The rest of what waits for a person (2026-12-24): what an agent does out in the world, what the owner's own setup
    // starts, a question asked while they are away, and an automation accepting a contact. Whatever held something back is
    // carried into the guardrails by the daemon's boot step (guardrails/guardrails-from-settings-step.ts).
    ...dropAll(["actionRules", "admission", "contacts"]),
    at("whenAway", drop("questions")),
    // The name the sandbox was called by (2026-12-30): each role has its own now, and the daemon's boot step
    // (roles/first-role-step.ts) gives the one set here to the role that answers for it.
    at("voice", drop("wake")),
] as const;
