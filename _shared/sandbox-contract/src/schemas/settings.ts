// Per-sandbox agent settings (.intentic/config/settings.json) and the repository checks they adopt.
import { z } from "zod";
import { ModelRoleSchema } from "../models/model-roles.js";
import { MODEL_SETUP_ID, ModelSetupSchema } from "../models/model-setups.js";
import { commitAttributionSetting } from "./commit-attribution.js";
import { autoResumeOnRestartSetting, contextContinuesSetting, continueWhenNeedMetSetting } from "./context-continues.js";
import { audioSetting } from "./audio.js";
import { gpuSetting, servedGpuSetting } from "./gpu-settings.js";
import { servedNightHoursSetting } from "./night-hours.js";
import { servedWhenAwaySetting, whenAwaySetting } from "./when-away.js";
import { LimitHandoffSchema } from "./providers/handoff.js";
import { SessionsPlacementSchema } from "./offload.js";
import { MemoryKillPolicySchema, RoomPolicySchema, TurnBreakOverridesSchema } from "./turn-break.js";
import { ZoneSchema } from "../time/zone.js";
import { DEFAULT_SEARCH_ENGINE, RecordAgentBrowsingSchema, SearchEngineSchema } from "./browsing.js";
import { DEFAULT_SANDBOX_MODE, SandboxModeSchema } from "./sandbox-mode.js";
import { BackupDestinationSchema } from "./git/backup.js";
import { givenFields } from "./given-fields.js";
import { servedVoiceSetting, voiceSetting } from "./voice.js";
import { ResultsBesideSchema, SKILL_TRIALS_MAX, SkillTrialReadingSchema, SkillTrialSchema } from "./results.js";
import {
    AiNoticeSchema,
    AuditSettingsSchema,
    RetentionSettingsSchema,
    HeldCheckoutDaysSchema,
    AgentRetentionDaysSchema,
} from "./data-protection.js";
// Which prompt base the agent runs before this turn composes anything on top: Intentic's own (default), Claude Code's
// preset, or the owner's text. Declared out here since both the daemon and the browser branch on it.
// Kept in the daemon's auth root, never in SandboxSettings: an agent cannot edit its execution boundary.
export const AgentDomainSchema = z.enum(["root", "unprivileged"]);
export const AgentDomainPolicySchema = z.object({ agentDomain: AgentDomainSchema.default("root") });
export type AgentDomainPolicy = z.infer<typeof AgentDomainPolicySchema>;

export const SystemPromptModeSchema = z.enum(["intentic", "claude", "custom"]);
export type SystemPromptMode = z.infer<typeof SystemPromptModeSchema>;
// Excludes "custom": there is nothing to fetch, it's whatever the owner already typed into the settings field.
export const BuiltinPromptSchema = z.object({ base: z.enum(["intentic", "claude"]) });
// Longest an owner's own system prompt may be, the sandbox's or a role's; named so an editor can refuse a save the
// daemon would refuse, rather than copy the number.
export const SYSTEM_PROMPT_MAX = 20_000;
// Longest the guidance the New chat routing job reads may be (`autoModelGuidance` below).
export const AUTO_MODEL_GUIDANCE_MAX = 2000;
// Rules: "at this moment, if this is true, do this". The owner's rules decide (land, hold, version); every command a
// moment runs is a repository's own check (`<repo>/.intentic/checks.json`), compiled into this same table by the daemon,
// so no command lives in settings. Nothing verifies after a land or on the way to a push, and nothing here holds
// anything: what a check finds inside a turn is said back to the model, and CI checks what the owner pushes
// (schemas/ci.ts).
export const RuleMomentSchema = z.enum([
    // A command here runs on the just-written file (`{file}` is its path); the cheapest moment to catch a defect.
    "file.edited",
    // An isolated turn about to stop: a repository's own `turn` check runs here once, on what the turn changed, and what
    // it finds is said back to the model, which may fix it or say why not. It holds and refuses nothing. Only what a
    // repository declares stands here; an owner's rule left here from before is inert, and no save stands a new one.
    "turn.ending",
    // An agent's turn is over and its delta is sitting on its branch. A rule here decides whether it lands.
    "agent.finished",
    // An agent's delta has just reached the main tree. A rule here decides what becomes of it there.
    "agent.landed",
]);
export type RuleMoment = z.infer<typeof RuleMomentSchema>;
// command: a repository's check; its exit code is the verdict.
// verdict: allows or holds what is about to happen.
// builtin: a daemon behaviour that reads a record only the daemon keeps.
// verify-ui-edits: retired with `turn.ending`, read only so older settings parse; whether a turn looked at the surfaces it
// changed is recorded on its card instead (AgentSummary.proof), never asked of the model.
// version-landed: commits what a land brought, in the main tree, under the subject drafted for it, and the tree's own
// remainder before the next isolated turn starts; the only way a person who never commits keeps every agent seeing
// the latest tree, since worktrees are cut from HEAD.
// push-landed: sends what version-landed just committed to each repository's remote, the way Back up does (its pre-push
// hook, its terminal, its refusal told to the owner), so a sandbox set to land and save on its own can also publish on
// its own. Opt-in, and inert without version-landed: it pushes only a commit a land made (2026-11-04).
export const RuleBuiltinSchema = z.enum(["verify-ui-edits", "version-landed", "push-landed"]);
export type RuleBuiltin = z.infer<typeof RuleBuiltinSchema>;
export const RuleActionSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("command"),
        command: z.string().max(500),
        // Past this, the process group is killed and the run is `failed`, never a silent pass.
        timeoutMs: z.number().min(60_000).max(3_600_000).default(900_000),
    }),
    z.object({ kind: z.literal("verdict"), verdict: z.enum(["allow", "hold"]) }),
    z.object({ kind: z.literal("builtin"), name: RuleBuiltinSchema }),
]);
export type RuleAction = z.infer<typeof RuleActionSchema>;
// `checks-failed` was a clean turn whose `turn.ending` check failed. Nothing produces it now: a `turn` check's findings
// are said back to the model and never decide whether its work lands. It stays so older rules naming it still read.
export const RuleOutcomeSchema = z.enum(["clean", "error", "conflict", "checks-failed"]);
export type RuleOutcome = z.infer<typeof RuleOutcomeSchema>;
// Every key absent means the rule always matches.
export const RuleConditionSchema = z.object({
    // A workspace repo id, or "root". Absent ⇒ any.
    repo: z.string().min(1).optional(),
    // Globs the change has to touch for the rule to fire. Absent/empty ⇒ any.
    paths: z.array(z.string().min(1)).max(20).optional(),
    // How the turn ended. Absent/empty ⇒ any.
    outcome: z.array(RuleOutcomeSchema).optional(),
    // The fraction of occasions a rule fires on, at a moment that draws one; absent ⇒ every occasion. No moment draws
    // one any more (`turn.ending` did, before it held only the checks a repository declares), so a sampled rule fires
    // every time.
    sample: z.number().gt(0).lt(1).optional(),
});
export type RuleCondition = z.infer<typeof RuleConditionSchema>;
// `id` is stable and owner-visible, so a rename doesn't orphan the firing history. Which actions fit which moment is
// validated here, not left to the consumer — the alternative is a rule that saves cleanly and silently does nothing.
const MOMENT_ACTIONS: Record<RuleMoment, readonly RuleAction["kind"][]> = {
    "file.edited": ["command"],
    "turn.ending": ["builtin", "command"],
    "agent.finished": ["verdict"],
    "agent.landed": ["builtin"],
};
// A built-in reads a record only one moment keeps, so it stands at that moment alone.
const MOMENT_BUILTINS: Partial<Record<RuleMoment, readonly RuleBuiltin[]>> = {
    "turn.ending": ["verify-ui-edits"],
    "agent.landed": ["version-landed", "push-landed"],
};
export const RuleSchema = z
    .object({
        id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
        label: z.string().min(1).max(80),
        moment: RuleMomentSchema,
        when: RuleConditionSchema.optional(),
        action: RuleActionSchema,
        enabled: z.boolean().default(true),
    })
    .refine((rule) => MOMENT_ACTIONS[rule.moment].includes(rule.action.kind), {
        message: "that action cannot stand at that moment",
        path: ["action"],
    })
    .refine((rule) => rule.action.kind !== "builtin" || (MOMENT_BUILTINS[rule.moment] ?? []).includes(rule.action.name), {
        message: "that built-in cannot stand at that moment",
        path: ["action"],
    });
export type Rule = z.infer<typeof RuleSchema>;
// A rule the owner's settings no longer take: one at `turn.ending`, where only a repository's own checks stand, or one
// with the retired `verify-ui-edits` built-in. Read, so an older file parses, but never written again.
export const isRetiredMomentRule = (rule: Pick<Rule, "moment" | "action">): boolean =>
    rule.moment === "turn.ending" || (rule.action.kind === "builtin" && rule.action.name === "verify-ui-edits");
// Kept out of the settings object on purpose: a firing is not an edit, and writing config on every push would make
// every run a settings save.
export const RuleFiringsSchema = z.record(z.string(), z.number());
export type RuleFirings = z.infer<typeof RuleFiringsSchema>;
// Where a skill came from, the fact that decides everything else about its row.
// builtin: this image ships it.
// own: the owner wrote it (.intentic/config/skills/); on while its loaded copy exists; only these are editable here.
// capability: something connected brought it (a CLI tool, a machine, a browser account, a VPN).
// extension: an installed extension ships it inside its checkout.
// plugin: a plugin capability cloned a repo that holds it.
// role: one card's own kit carries it; only turns wearing that card see it.
// dropped: sitting in the loaded folder by hand or by the agent, claimed by nothing else.
// Not a capability kind: a capability can be broken and wants a status light, a skill either exists or it doesn't.
// "role" was "persona" until personas were renamed roles (2026-11-18), which a daemon from before still answers.
export const SkillOriginSchema = z.preprocess(
    (origin) => (origin === "persona" ? "role" : origin),
    z.enum(["builtin", "own", "capability", "extension", "plugin", "role", "dropped"]),
);
export type SkillOrigin = z.infer<typeof SkillOriginSchema>;
// Same slug shape the SDK's loader accepts, checked here so a bad name is a refused save, not a skill that silently
// never loads.
export const SkillNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "a skill name is lowercase letters, digits and dashes");
// Counted from the turns that loaded the skill (a skill tool call naming it, or a read of its SKILL.md), so a skill that
// is only listed never counts. A window, not a lifetime total: the question is whether it still earns its place.
export const SKILL_USES_WINDOW_DAYS = 7;
export const SkillUsesSchema = z.object({
    week: z.number().int().nonnegative().describe("Turns that loaded it in the last seven days."),
    last: z.string().optional().describe("When a turn last loaded it, as an ISO time. Absent when no turn has since the count began."),
});
export type SkillUses = z.infer<typeof SkillUsesSchema>;
export const SkillSummarySchema = z.object({
    // Qualified as `<origin>:<owner>:<name>` for anything not `own`/`builtin`.
    id: z
        .string()
        .describe(
            "Its handle, which reading and deleting take. A skill of your own is simply its name; one belonging to something else is qualified, because two packages may each ship a review.",
        ),
    name: z.string().describe("Its name."),
    description: z
        .string()
        .describe(
            "What it is for, which is the line the agent reads to decide whether to reach for it. Empty when the skill declares none, which is worth showing as the blank it is: a skill with no description is rarely picked.",
        ),
    origin: SkillOriginSchema.describe("Where it came from."),
    // e.g. an extension's title, a plugin capability's id, a setting's name.
    owner: z.string().optional().describe("Who ships it, as the row would name them."),
    enabled: z.boolean().describe("Whether the agent can reach it."),
    // True for a baked tool (switched through the settings `skills` list) and the owner's own (through `skills.switch`).
    switchable: z
        .boolean()
        .describe(
            "Whether this surface can switch it. Everything else is on because its extension or its plugin is, and a switch here that silently did nothing would be worse than none, so the row names its owner instead.",
        ),
    editable: z
        .boolean()
        .describe(
            "Whether it can be rewritten here. Your own only: editing somebody else's in place would be undone the next time the thing that ships it catches up.",
        ),
    // Wider than `editable` by one case: a dropped skill isn't the owner's to edit, but is theirs to remove, with no
    // other way to short of the file tree.
    removable: z.boolean(),
    // Optional for the daemon-older-than-browser seam: a sandbox from before the count answers nothing, which is not zero.
    uses: SkillUsesSchema.optional().describe(
        "How often turns have loaded it lately. Absent where nothing counts (a sandbox from before the count), which is not the same as never.",
    ),
    results: ResultsBesideSchema.optional().describe("How the conversations that loaded it turned out for the people who started them. Absent until one has been judged."),
    trial: SkillTrialReadingSchema.optional().describe("The test of whether it helps, running or done. Absent for a skill nobody tests."),
    testable: z
        .boolean()
        .optional()
        .describe(
            "Whether a test may hold it out of half the conversations that reach for it. Never for one that only says how to use a computer, an account or a service that is connected: without it the agent cannot reach the thing at all.",
        ),
});
export type SkillSummary = z.infer<typeof SkillSummarySchema>;
export const SkillsListSchema = z.array(SkillSummarySchema);
// Its own route, not a field on the summary: bodies run to thousands of words, too costly to include in a list of
// one-line rows.
export const SkillBodySchema = z.object({
    id: z.string().describe("The skill's id, which can carry the owner it came from."),
    name: z.string().describe("Its name."),
    // Everything after the frontmatter.
    body: z.string().describe("The instructions themselves, as written."),
    // Only where the folder is what the agent reads, so a file opened from it is the file that matters: the loaded folder
    // (a dropped skill, a connection's cheatsheet) or a role kit's. The owner's own skill is written through this
    // contract instead, and a built-in's, an extension's or a plugin's lives outside the workspace.
    folder: z
        .string()
        .optional()
        .describe(
            "The workspace-relative folder holding it, when that folder is what the agent reads. Absent for your own skills, which are written here rather than as files, and for anything kept outside the workspace.",
        ),
    // Defaulted for the daemon-older-than-browser seam. Relative to the skill's folder, SKILL.md left out, capped.
    files: z
        .array(z.string())
        .default([])
        .describe("The other files in its folder (references, scripts, licences), relative to it, SKILL.md left out. Capped at 50."),
});
export type SkillBody = z.infer<typeof SkillBodySchema>;
export const SkillIdSchema = z.object({
    id: z
        .string()
        .min(1)
        .describe(
            "Which skill. It travels in the query rather than the address, because an id can name the owner it came from and that will not fit in a path.",
        ),
});
// The trigger line rides every turn's skill list, so it is capped; the form counts against the same number.
export const SKILL_DESCRIPTION_MAX = 1024;
// Three fields because a skill is three things: name, when to reach for it, what to do. The daemon assembles
// frontmatter from the first two, so a saved skill can never be one the loader skips.
export const SkillDraftSchema = z.object({
    name: SkillNameSchema.describe("What to call it. Saving over an existing name rewrites it, which is also how one is renamed."),
    description: z
        .string()
        .min(1)
        .max(SKILL_DESCRIPTION_MAX)
        .describe("What it is for, which is what the agent reads to decide whether to reach for it."),
    body: z.string().min(1).describe("The skill itself."),
});
export type SkillDraft = z.infer<typeof SkillDraftSchema>;
export const SkillRemoveSchema = z.object({
    name: SkillNameSchema.describe("Which skill to delete. The stored text and the agent's copy go together, so nothing is left half done."),
});
export const SkillSwitchSchema = z.object({
    name: SkillNameSchema.describe("Which skill of your own to switch."),
    on: z.boolean().describe("On writes the agent's copy from the stored text; off removes that copy and keeps the text."),
});
export type SkillSwitch = z.infer<typeof SkillSwitchSchema>;
// Opt-in settings the /settings routes edit and streamAgent reads, defaulting off so each can be A/B tested (`skills`
// defaults on for the baked tools worth having, since a skill file is the only thing that tells the agent a baked
// binary exists). Every default lives in the schema, so an older settings file still parses and keeps the owner's other
// picks rather than failing whole. A setting removed or reshaped here gets its conversion in settings-history.ts, which
// also names every retired setting, none of whose names may come back.

export {
    type CommitAttribution,
    CommitAttributionSchema,
    type CommitIdentityAnswer,
    CommitIdentityAnswerSchema,
    type CommitIdentityState,
    CommitIdentityStateSchema,
    type GitPerson,
    GitPersonSchema,
} from "./commit-attribution.js";
export { GPU_PAUSE_MAX, type GpuSettings, GpuSettingsSchema, GpuShellsSchema } from "./gpu-settings.js";

// Who the editor's screens are written for: `developer` reads git's own words (branch, land, commit), `maker` plain ones
// (draft, accept, save) over the same mechanisms. The editor's vocabulary, never anything an agent does. Decided by the
// sandbox's mode alone, for everyone on it (sandbox-mode.ts audienceOfMode). Until 2026-12-20 a person could choose their
// own words per sandbox; that choice is no longer read, and a choice sent by an older editor is no longer kept.
export const AudienceSchema = z.enum(["developer", "maker"]);
export type Audience = z.infer<typeof AudienceSchema>;

// The words the editor uses here and the mode they come from. A daemon from before the mode answered only `audience`,
// and only once the person had chosen. `override` stays in the shape for older readers and is never sent.
export const MemberAudienceSchema = z.object({
    audience: AudienceSchema.optional().describe("The words your editor uses here: developer for git's own, maker for plain ones. What this sandbox's mode speaks."),
    override: AudienceSchema.optional().describe("Never sent since 2026-12-20, when the sandbox's mode alone came to decide the words."),
    mode: SandboxModeSchema.optional().describe("How this sandbox runs, which decides the words for everyone: plain while hands-off, git's own while hands-on."),
});
export type MemberAudience = z.infer<typeof MemberAudienceSchema>;

export const SandboxSettingsSchema = z.object({
    // How this sandbox runs (sandbox-mode.ts), first since it decides several settings below: hands-off owns the land,
    // version and back-up rules in `rules` and `followOrigin`, which the settings store keeps standing while it says so.
    mode: SandboxModeSchema.default(DEFAULT_SANDBOX_MODE).describe(
        "How this sandbox runs. hands-on: you review and ship the work, and every setting here is yours. hands-off: the sandbox lands finished work by itself, saves each landing as a version, keeps each repository up with its remote, and backs up whatever is saved: a branch ahead of its remote is sent once the repository has been quiet a moment, and a branch never sent before is published. Those rules and following the remote stay on for as long as it runs this way, and everyone on it reads plain words instead of git's. Switching back to hands-on keeps the rules as they stand, yours to change from then on.",
    ),
    // The zone every WALL-CLOCK RULE in this sandbox is meant in — an automation's cron, and anything else that says
    // "at 09:00" instead of naming an instant. It is not a display preference: nothing formats through it, and an
    // instant on screen is still drawn in the reader's own clock.
    // Empty means nobody has said, and the container's clock (UTC) answers. That is harmless for a sandbox where
    // nothing is scheduled and wrong the moment something is, which is why the editor offers its own zone on first
    // load and the automations screen names this one beside every schedule.
    // An IANA id rather than an offset, because an offset cannot express the summer-time rule that moves "09:00" twice
    // a year, and a chore set in March should still be right in November.
    timezone: z
        .union([z.literal(""), ZoneSchema])
        .default("")
        .describe(
            "Which clock this sandbox's schedules are set by, as a zone name like Europe/Warsaw. Automations that repeat on a clock fire by this, not by the machine's own time. Leave it empty and they fire by UTC, which is almost certainly not what you meant when you typed a time.",
        ),
    skills: z.array(z.string()).default(["lsp", "fileq"]).describe("Which built-in tools are switched on. A skill of your own is not listed here: it is on while the agent's copy of it exists."),
    // (2026-12-30) Of the conversations people start that reach for one of these, half are told it is held out, and the two
    // halves are compared on how they turned out for the person (the daemon's results/). Never one where they named it.
    skillTrials: z
        .array(SkillTrialSchema)
        .max(SKILL_TRIALS_MAX)
        .default([])
        .describe(
            "Which skills are being tested, and since when. Half the conversations that reach for one go without it, unless its person named it, and the two halves are compared on how they turned out.",
        ),
    // One half of the reading a new chat gets between send and its first turn (chat-router.ts): with this on, the
    // message and one line per card are put to the same model that chooses what the chat runs on, in the same call.
    // Never asked of a draft: only a sent message is a finished one. Attended chats only: routing onto a card would
    // grant an unwatched wake accounts nobody named for it.
    roleRouting: z
        .boolean()
        .default(true)
        .describe(
            "Whether a new chat is matched to one of your roles from its first message. It is read once the message is sent, in the same single call that chooses what the chat runs on (the New chat routing job under Models), and the chat says in its own transcript which role it landed on. Never applies to unwatched runs, which name their role themselves.",
        ),
    // The `show_page`/`ask_page` tools and the guidance that names them (agent/pages/page-tools.ts); off, a turn is
    // offered neither and draws no page, which costs it nothing.
    chatPages: z
        .boolean()
        .default(true)
        .describe(
            "Let the agent answer with a page drawn right in the chat: a chart, a table, a diagram, a mock-up, or a small form you answer it on. Off, the agent is not offered the tools at all, so it spends nothing on them.",
        ),
    // The daemon's shadow keeper (derived/shadow-keeper.ts) and the ripgrep config agents' shells get with it. On by
    // default: it renders without asking any model (OCR excepted, on this machine), one low-priority process at a time.
    documentSearch: z
        .boolean()
        .default(true)
        .describe(
            "Keep the text of every document in the workspace (pdf, Word, OpenDocument, spreadsheets, presentations, epub, and scans where OCR is installed) ready to search. In the background, one low-priority process at a time, each document is rendered to text when it appears or changes, so `rg` finds what documents say under their own paths, cited by page. Off, nothing renders until someone opens a document, and searches skip them.",
        ),
    // Whether the daemon tells its host it is unneeded (system/quiet-watch.ts): off, the work signal carries no
    // `quietSince` and says `keepAwake`, so the machine's keeper never puts it to sleep (ic's `sandbox sleep`). Only a
    // sandbox on somebody's own computer sleeps that way; a hosted machine's idle stop is the plan's and ignores this.
    sleepWhenUnused: z
        .boolean()
        .default(true)
        .describe(
            "Let the computer this sandbox runs on put it to sleep after a stretch nobody needs it (no editor open, no agent working, no terminal typed in, no app of it open), which frees its memory. It starts again when somebody opens it, and a few minutes before anything it has scheduled comes due, so automations still run on time. Off keeps it running. Applies only to a sandbox on your own computer.",
        ),
    // Whether the sandbox's own state folder is copied onto the computers that sync the workspace (sync/state-copy.ts;
    // hosts/sync/state-copy.ts says when). Off until a person turns it on, and theirs for this sandbox alone, so a
    // sandbox.toml and a runner go without it (definition.ts).
    stateCopy: z
        .boolean()
        .default(false)
        .describe(
            "Copy this sandbox's own folder (.intentic: conversations, attached files, records and settings, never passwords or sign-ins) onto every computer that syncs its files, into the same folder there. About every ten minutes, and only once the sandbox's disk has been quiet for a few minutes. Off copies nothing; a copy made before stays on the computer.",
        ),
    // intentic: Claude Code's preset, read the same way, with what this harness does not want cut out (intentic-prompt.ts).
    // Default.
    // claude: Claude Code's preset, read live from the installed CLI, not a stored copy — tracks whatever prompt ships
    // with it.
    // custom: `systemPrompt` below, and nothing else.
    systemPromptMode: SystemPromptModeSchema.default("intentic").describe(
        "Which instructions the agent starts from: intentic's own, the ones the installed Claude Code carries, or your own. The first two both get this product's own guidance added on top; your own gets nothing added, which is the point of it.",
    ),
    // The delegation note still survives (it lives in the user-message preamble, not here). Cap is roomy but finite —
    // every turn pays for it.
    systemPrompt: z
        .string()
        .max(SYSTEM_PROMPT_MAX)
        .default("")
        .describe(
            "Your own instructions, used only when the mode above says custom. Then it is the whole of them: both built-in bases go, and so does everything this product would otherwise add, including the guidance the chat's own cards are driven by. That is the price of total control.",
        ),
    // Rooted at the run's own starting folder (a role's, an isolated conversation's worktree), not the workspace
    // root — it maps the project containing that folder. On for new sandboxes from 2026-11-04, kept off for older ones
    // (the daemon's settings-store.ts pins the old default, settings/earlier-defaults-step.ts writes it down where never
    // saved).
    workspaceMap: z
        .boolean()
        .default(true)
        .describe(
            "Open every conversation with a map of the project it starts in: what is in it, what each part is for, and where the agent is standing. Worked out fresh each time rather than written down anywhere, because a written layout is wrong within a fortnight. It spends tokens on the first message of every conversation. On for new sandboxes; one made before November 2026 keeps it off until you switch it on.",
        ),
    outputCleaners: z
        .string()
        .default("")
        .describe("Which command outputs to trim before the agent reads them, cutting the noise a build tool prints without cutting what it said."),
    // The model lists jobs run on, edited once for every job put there (models/model-setups.ts). The three presets need
    // no entry: absent, each is worked out from what is connected, so a sandbox runs before anyone opens this page.
    modelSetups: z
        .array(ModelSetupSchema)
        .max(20)
        .default([])
        .describe(
            "The model ladder's rungs jobs run on: Low, Medium and High, which every sandbox has, and any you make (each called a setup in this file). Each is an ordered list of models, tried in order so one spent account does not take its jobs down. A preset left out of this list, or listed without models, is worked out from the accounts you have connected. A rung runs only the jobs put on it (`roleSetups`).",
        ),
    // Any job's id, an extension's too, kept as written while it is off; absent until a job is placed, every job on its
    // suggestion (2026-11-26: the schema wrote the core table at the first save, leaving later extensions' jobs on none).
    roleSetups: z
        .record(ModelRoleSchema, z.string().regex(MODEL_SETUP_ID))
        .optional()
        .describe(
            "Which rung of the model ladder each job runs on, keyed by job (the key keeps its old name): commit messages, conversation titles, the safety judge, the jobs your extensions start runs for (pipeline fixes, maintenance chores) and every other place this sandbox picks a model for you, and each role (`role-<id>`). Left out, every job runs on its suggested Low, Medium or High setup. In a saved map, a job left out, or on a setup with no models, has none, so a one-shot job does not run and a whole session opens on whatever your own chat is set to. A role is suggested none, and on none its conversations run on the model of the chat or job it is worn in. A choice for an extension's job is kept while the extension is switched off.",
        ),
    // Folded into the router's prompt (agent/prompt/chat-router.ts), never into a turn's own. Capped small on
    // purpose: the reading runs under a 5s deadline, and this text is paid for on every chat that opens on Auto.
    autoModelGuidance: z
        .string()
        .max(AUTO_MODEL_GUIDANCE_MAX)
        .default("")
        .describe(
            "What you would tell somebody choosing the model for a new chat on your behalf: which model you want the cheap work on, which account to leave alone, when to reach for the strongest one. Read once per chat, alongside the models and allowances this sandbox can actually run, and it overrides the product's own advice where the two disagree. It cannot invent a model: the answer is still a choice from that list.",
        ),
    // Named by repo id ("root" or discoverRepos's dir); a commit spanning repos gets the trailer only where one was
    // asked for.
    changelogRepos: z
        .array(z.string())
        .max(50)
        .default([])
        .describe(
            "Which repositories keep a changelog, and so get a user-facing note written alongside each merge. A list rather than a switch, and empty by default, because the commit writer's standing rule is to copy the house style rather than impose one, and a repository that has never written such a note gives it nothing to copy.",
        ),
    agentRetentionDays: AgentRetentionDaysSchema,
    heldCheckoutDays: HeldCheckoutDaysSchema,
    commitAttribution: commitAttributionSetting,
    // One answer per ending, never a set of switches over the same event: the chat's own question and these rows are
    // the same question at two scopes. A spent limit, a provider's outage and a stopped turn are the mode's to answer
    // (sandbox-mode.ts MODE_TURN_BREAKS: a hands-off sandbox goes again by itself on each one's bounded ladder, a hands-on
    // one waits for a press); what is set here is the owner's answer apart from the mode, one ending at a time. Until
    // 2026-12-19 these were `limitPolicy`, `outagePolicy` and `stopPolicy`, each saved as `wait` by every save.
    turnBreaks: TurnBreakOverridesSchema.default({}).describe(
        "What happens to a turn that stopped before it finished, where you answer apart from how the sandbox runs. Left out, an ending follows the mode: hands-off sends it again by itself (a spent limit once the allowance reopens, an outage on the provider's breaker, a stopped turn up to three times), hands-on holds it for a press. `limit`: `wait`, `resend` (again once the allowance reopens, for a provider that publishes a reset) or `move` (another connected account of the same provider with room, keeping the reset as its fallback). `outage` and `stopped`: `wait` or `retry`. Any one conversation can say otherwise.",
    ),
    // The one ending that defaults to going by itself: nothing ran, so sending it once there is room spends nothing twice,
    // and it is what the person meant when they pressed Send.
    memoryPolicy: RoomPolicySchema.default("resend").describe(
        "What happens to a message the sandbox held because it was short of memory: nothing ran, so nothing was spent. `resend` sends it by itself once memory has stayed free for a while, one held conversation at a time. `wait` holds it until somebody presses Send anyway. The sandbox-wide default; any one conversation can say otherwise.",
    ),
    // Both this and autoResumeOnRestart (below) re-run a turn which RAN without being asked, and both are on by default;
    // they differ in what the sandbox knows. A restart is any cause (an update, a rebuild, a crash nobody named), and its
    // switch resumes everything it cut, short of a restart storm. A memory kill is one named cause the sandbox can steer
    // around: its turns go one at a time, only once memory has stayed free, never the turn whose own process was the one
    // killed, and not after a second memory kill of the same request (MEMORY_KILL_RERUNS), so what comes back is the
    // victims and not the runaway. Held for a press instead, every victim of the 2026-11-05 runaway sat in Attention with
    // "autoResumeOnRestart is off" though only one conversation had caused it; and resuming everything the restart cut
    // would have re-run the cause too, all at once, into a machine still recovering.
    memoryKillPolicy: MemoryKillPolicySchema.default("resume").describe(
        "What happens to a turn the sandbox killed because it ran out of memory, whether only that turn was killed or the whole sandbox restarted. `resume` sends it again by itself once memory has stayed free for a while, one conversation at a time, and tells it what happened. Never a turn whose own process was the one using the memory, and never one killed for memory twice already: those wait for a press whatever this says. `wait` holds every such turn until somebody presses Continue. After a restart that ran out of memory this decides for the turns it cut, instead of the switch for resuming after a restart. The sandbox-wide default; any one conversation can say otherwise.",
    ),
    // How a held turn continues once its cache has gone cold (schemas/providers/handoff.ts). The card asks each time and
    // preselects this; a booked send (a move, a resend at the reset) uses it unless a person picked on the card.
    limitHandoff: LimitHandoffSchema.default("suggested").describe(
        "How a turn a spent usage limit held continues, on this account at the reset or on another: `carry` resumes the session as it is (the model keeps everything and re-reads all of it), `trim` resumes a copy with older tool output cleared (every message and tool call stays), `summary` opens a fresh session with a smaller model's summary and the last exchanges word for word. `suggested` picks by the conversation's size, using the two thresholds beside this. The chat's card preselects it and lets you pick another for that turn.",
    ),
    // What others push reaches the main tree in minutes (git/remote/follow-origin.ts), so a clash meets an agent at its own land.
    followOrigin: z.boolean().default(true).describe(
        "Whether each workspace repo keeps up with the remote branch it tracks. Every couple of minutes it is fetched, and what arrived is brought into the main tree: a fast-forward when you have no commits of your own, else a merge commit. Only while it is quiet (no turn working in the main tree, no merge or rebase of yours open), and never half-way: a conflict, or an uncommitted file in the way, leaves the repo exactly as it was until the next try, and a conflict is shown as a backup problem. Following never pushes by itself; backing up does that. Always on while the sandbox runs hands-off. Off, nothing is fetched.",
    ),
    // Where backups go (schemas/git/backup.ts); hands-off switches to pull-request by itself when a branch refuses a push.
    backupDestination: BackupDestinationSchema.default("branch").describe(
        "Where backed-up versions go. branch: straight onto the remote branch each repository tracks. pull-request: onto a review branch beside it, with a pull request into the tracked branch for somebody to review and merge; what is merged comes back by itself when the sandbox keeps up with the remote. A branch that only takes changes through a pull request needs the second.",
    ),
    // Where heavy work runs: a runner (the same image, on one of the owner's machines) instead of this sandbox. Keyed by
    // the heavy-command rule an agent's command matched (workload/heavy-commands.ts), each naming a runner id, or "auto"
    // (OFFLOAD_ANY_RUNNER) for whichever runner has the most room while this sandbox is busy. A
    // runner that is offline, outdated or full hands the work back here, which the command's output says. Never pushed
    // to a runner itself (definition/definition.ts), which must not pass work on again.
    // `sessions`: what a new conversation is told when this machine is busy and a runner has room
    // (runners/fleet-advice.ts). Suggesting is the default: it costs one line above the composer, and moving a session
    // without being asked is the owner's choice to make.
    offload: z
        .object({
            commands: z.record(z.string().min(1), z.string().min(1)).default({}),
            sessions: SessionsPlacementSchema.default("suggest"),
        })
        .default({ commands: {}, sessions: "suggest" })
        .describe(
            "Which work runs on a runner on one of your machines instead of this sandbox. `commands`: agents' heavy commands by the kind the heavy-command rules sort them into (tests, typechecks, verify…), each sent to one runner, or to `auto`: whichever runner has the most room at the moment the command starts, and only while this sandbox is busy (while it is calm the command runs here as usual). The code travels as it stands, uncommitted work included, the output streams back, and any file the command changed comes back with it, while a machine that is offline, outdated or busy hands the work back to this sandbox, and the output says so. `sessions`: what happens to a new conversation while this machine is busy and one of your runners has room: `suggest` offers that machine above the composer, `auto` starts it there unless you keep it here, `off` says nothing.",
        ),
    contextContinues: contextContinuesSetting,
    continueWhenNeedMet: continueWhenNeedMetSetting,
    autoResumeOnRestart: autoResumeOnRestartSetting,
    whenAway: whenAwaySetting,
    // Which repositories' own declarations (`<repo>/.intentic/checks.json`) the owner has switched on, each against the
    // fingerprint of what was declared when they did. A declaration that has since changed no longer matches its
    // fingerprint: the daemon finds the version that did in the repository's history, keeps running each check that is
    // still word for word one of its checks, and holds every new or rewritten one, which is what makes adoption a
    // decision about a command rather than a permanent permission on a folder, without one added check switching off
    // all the others. Keyed by repo id, so `/` in the key is ordinary.
    adoptedChecks: z
        .record(z.string(), z.string())
        .default({})
        .describe(
            "Which repositories may run the checks they declare for themselves, and exactly which version of those checks you agreed to. A repository's declaration does nothing until it appears here, the same rule git keeps for hooks, which are never cloned; and a check it adds or rewrites afterwards waits until you look at it again, while the ones you agreed to keep running.",
        ),
    // The owner's alone, since a rule can hold work. A command is refused here: it belongs to the repository it checks,
    // in that repository's `.intentic/checks.json`, never in settings.
    rules: z
        .array(RuleSchema)
        .max(50)
        .default([])
        .refine((rules) => rules.every((rule) => rule.action.kind !== "command"), {
            message: "a command belongs in the repository's own .intentic/checks.json, not in settings",
        })
        .describe(
            "Standing decisions about the sandbox's own work: land or hold finished work, save a version of what landed, back that version up to the remote. Empty is the default and is exactly the behaviour of a fresh hands-on sandbox, because each of those defaults is what no rule matched means at its own moment. A hands-off sandbox keeps auto-land, auto-version and auto-push standing here whatever is written, so change those by switching `mode` to hands-on first. A command to run is a repository's own check, declared in its .intentic/checks.json.",
        ),
    automationFailureLimit: z
        .number()
        .min(0)
        .max(20)
        .default(0)
        .describe(
            "How many failures in a row before an automation switches itself off. Zero means never, which is the default, because the failure is not always the automation's fault and a job disabled at three in the morning is one nobody re-enables. Only real errors count: a guard deciding there was nothing to do, or the sandbox dying mid-run, say nothing about the automation.",
        ),
    // What the sandbox may borrow from its host and the owner's computers (schemas/host-capabilities.ts), then how its
    // replies are spoken aloud (schemas/voice.ts).
    gpu: gpuSetting,
    audio: audioSetting,
    voice: voiceSetting,
    // What a data protection officer asks about (schemas/data-protection.ts): restore points and converted documents 30 days,
    // raw command output 14; the other policies keep the earlier behaviour until changed or the public-office preset.
    retention: RetentionSettingsSchema.prefault({}).describe(
        "How long this sandbox keeps each kind of copy it makes of what people and agents wrote: transcripts, restore points, the privacy shield's memory, converted documents and raw command output. Restore points default to 30 days, converted documents to 30 and raw command output to 14; the other copies default to forever.",
    ),
    audit: AuditSettingsSchema.prefault({}).describe(
        "The audit trail: who changed a policy, a member, a gate or a setting, and optionally who read what. How long it is kept, and where a copy is sent.",
    ),
    // Read by the editor, which honours it for as long as this sandbox is the one open, and (2026-12-15) by the daemon,
    // whose daily usage summary goes only while it is on (sandbox product-usage/usage-report.ts).
    productAnalytics: z
        .boolean()
        .default(true)
        .describe(
            "Let Intentic's product analytics run for this sandbox: usage events and session recordings in the editor, for people who agreed to them, while this sandbox is open, and the sandbox's own daily summary of how much each part of Intentic was used (counts only, keyed by names Intentic defines, never anything the workspace or its people named). Off sends nothing about any visit to this sandbox, whatever each person agreed to, and no daily summary for any day it was off.",
        ),
    // (2027-01-01) Read by the daemon (sandbox problem-reports/problem-reports.ts). A switch of its own, apart from product
    // analytics: what it sends goes to Intentic's platform rather than an analytics service and says what broke, not what
    // anybody did, and somebody who wants no analytics may still want what broke for them fixed.
    problemReports: z
        .boolean()
        .default(true)
        .describe(
            "Tell Intentic when something goes wrong in this sandbox, so it is fixed without anybody having to write in: a turn that failed, finished work that could not be landed, the sandbox itself going down. A report names the failure by its code, with the sandbox's version, the model provider and the agent runtime, and for a failure without a code its message with everything but common technical words starred out. It never holds a prompt, an answer, a file name, a path or any of the workspace's content. Off sends nothing and forgets what was waiting to be sent.",
        ),
    // searchEngine is the editor's (its address bar's searches, handed to the suggestion route on each call), and
    // recordAgentBrowsing the daemon's browser routers' (browser/media/recordings.ts); both in schemas/browsing.ts.
    searchEngine: SearchEngineSchema.default(DEFAULT_SEARCH_ENGINE).describe(
        "Where the sandbox's browser sends what is typed into its address bar when it is not an address, and whose suggestions it shows while typing.",
    ),
    recordAgentBrowsing: RecordAgentBrowsingSchema,
    aiNotice: AiNoticeSchema.prefault({}).describe(
        "A notice members confirm once, telling them they are working with an AI and what to check before relying on it.",
    ),
    // Whether the safety judge reads a flagged command, and whether an agent's own project install asks first, are the
    // guardrails' `sandbox.commands` and `sandbox.installs` (schemas/guardrails.ts); the command policy itself lives at
    // .intentic/config/safety.md, and which model judges is the `safety-judge` job's setup (`roleSetups`). So are what an
    // agent does out in the world, what the owner's own setup starts, and an automation accepting a contact: this file is
    // agent-writable, so none of what waits for a person is in it.
});
export type SandboxSettings = z.infer<typeof SandboxSettingsSchema>;
// What the routes serve: the choices, plus what the sandbox itself says beside them (a GPU pause, what the guardrails
// answer a question asked while the owner is away), and `whenAway` as clients from before it still read and write it
// (night-hours.ts).
export const ServedSettingsSchema = SandboxSettingsSchema.extend({
    gpu: servedGpuSetting,
    whenAway: servedWhenAwaySetting,
    nightHours: servedNightHoursSetting,
    voice: servedVoiceSetting,
});
export type ServedSettings = z.infer<typeof ServedSettingsSchema>;
// What a save takes: the settings as read, less what is only read. `turn.ending` holds only the checks a repository
// declares, which the daemon adds to a turn's rules and never saves, and the `verify-ui-edits` built-in is retired; a
// file written before still parses (and its conversion drops such rules), but no save may stand a new one.
export const SandboxSettingsWriteSchema = ServedSettingsSchema.refine((settings) => !settings.rules.some(isRetiredMomentRule), {
    message: "turn.ending runs only the checks a repository declares in its own .intentic/checks.json, so a rule cannot stand there",
    path: ["rules"],
});
// What a change takes (`settings.patch`): only the settings to change, each whole and each as a save would take it.
export const SettingsPatchSchema = z.object(givenFields(ServedSettingsSchema.shape)).superRefine((fields, context) => {
    for (const issue of SandboxSettingsWriteSchema.safeParse(fields).error?.issues ?? []) {
        context.addIssue({ code: "custom", message: issue.message, path: [...issue.path] });
    }
});
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

// A person's own choice of words on this sandbox, or null to follow its mode again. `offer` is what a browser from before
// the mode sends: the answer it kept on its own, handed to every sandbox it opened. The sandbox declines every offer now
// and answers the words it speaks, which that browser then adopts, so one browser's answer no longer travels to
// sandboxes it was never given for.
// What an editor from before 2026-12-20 sends when a person picks their words. Never kept: the mode decides.
export const AudienceAnswerSchema = z.object({
    audience: AudienceSchema.nullable().describe("The words asked for. Ignored: this sandbox's mode decides the words."),
    offer: z.boolean().optional().describe("A browser handing over an answer it kept on its own. Ignored like any other answer."),
});
export type AudienceAnswer = z.infer<typeof AudienceAnswerSchema>;

// The words the sandbox speaks, answered to an editor that asked for its own.
export const AudienceStateSchema = z.object({
    audience: AudienceSchema.describe("The words this sandbox's editor uses, which its mode decides."),
    adopted: z.boolean().describe("Always false: no choice of words is kept."),
    override: AudienceSchema.optional().describe("Never sent since 2026-12-20."),
});
export type AudienceState = z.infer<typeof AudienceStateSchema>;

// What a person has said about the editor's getting-started checklist on this sandbox, kept per member like the
// audience so it reads the same on every device. Only what the sandbox's own data cannot answer: whether a step is DONE
// is read from that data each time (a workspace with files, an agent started, a model connected, work landed), so this
// holds nothing but the reader's own choices. Step names are the editor's, opaque here.
export const GettingStartedSchema = z.object({
    hidden: z.boolean().optional().describe("Whether this person put the checklist away. Absent until they have."),
    skipped: z
        .array(z.string().min(1).max(40))
        .max(20)
        .optional()
        .describe("The checklist steps this person passed over, by the editor's own step names."),
});
export type GettingStarted = z.infer<typeof GettingStartedSchema>;

// A browser telling the sandbox which clock IT is on. An offer, not an instruction: see `adoptTimezone`.
export const TimezoneOfferSchema = z.object({
    timezone: ZoneSchema.describe("The zone the offering machine is in, as an IANA name like Europe/Warsaw."),
});
export type TimezoneOffer = z.infer<typeof TimezoneOfferSchema>;

// What the sandbox's clock is after the offer, and whether the offer is what set it. `adopted: false` with a zone
// back means somebody had already chosen, which is the normal answer for every browser after the first.
export const TimezoneStateSchema = z.object({
    timezone: z.string().describe("The zone this sandbox's schedules are now read in. Empty only if none could be resolved."),
    adopted: z.boolean().describe("Whether this call is what set it. False means it was already answered and the stored zone stands."),
});
export type TimezoneState = z.infer<typeof TimezoneStateSchema>;
// Read live from the installed CLI (preset-prompt.ts), not a stored transcription. `version` is the CLI build it came
// from, so a fork from an older build reads as a snapshot.
export const BuiltinPromptTextSchema = z.object({ text: z.string(), version: z.string() });
export type BuiltinPromptText = z.infer<typeof BuiltinPromptTextSchema>;
// What each token-reduction mechanism saved, and the comparisons that measure the turn-level ones, in a file of their own.
export * from "./settings-savings.js";

export * from "./repo-checks.js";
