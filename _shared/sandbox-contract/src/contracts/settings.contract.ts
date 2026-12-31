import { AiLiteracyConfirmSchema, AiLiteracyListSchema, AiLiteracyQuerySchema, AiLiteracyStatusSchema } from "../schemas/ai-literacy.js";
import { procedure } from "../protocol/route-meta.js";
import {
    AgentDomainPolicySchema,
    AudienceAnswerSchema,
    AudienceStateSchema,
    BuiltinPromptSchema,
    CommitIdentityAnswerSchema,
    CommitIdentityStateSchema,
    MemberAudienceSchema,
    BuiltinPromptTextSchema,
    GettingStartedSchema,
    REPO_CHECKS_FILE,
    RepoChecksAdoptSchema,
    RepoChecksListSchema,
    RuleFiringsSchema,
    SandboxSettingsWriteSchema,
    SavingsReportSchema,
    ServedSettingsSchema,
    SettingsPatchSchema,
    TimezoneOfferSchema,
    TimezoneStateSchema,
} from "../schemas/settings.js";
import { ModelRolesSchema, OwnJobPlacedSchema, OwnJobPlacementSchema } from "../models/model-roles.js";
import { OutwardActionsSchema } from "../schemas/data-protection.js";
import { OkSchema } from "../schemas/shared.js";
import { DayWindowQuerySchema } from "../schemas/providers/usage.js";

// Per-sandbox agent settings (.intentic/config/settings.json), which holds only what differs from the defaults: `get`
// answers every setting, `patch` changes the ones it is sent, `set` is sent them all. `savings` measures each token-reduction mechanism's worth over the same UTC day window the spend
// ledger takes. `builtinPrompt` returns a built-in prompt's actual text to show or fork.
export const settingsContract = {
    agentDomain: procedure
        .route({ method: "GET", path: "/settings/agent-domain", summary: "Read the agent execution domain" })
        .meta({ area: "settings", panel: false, control: "never" })
        .output(AgentDomainPolicySchema),
    setAgentDomain: procedure
        .route({ method: "POST", path: "/settings/agent-domain", summary: "Choose the agent execution domain" })
        .meta({ area: "settings", floor: "maintainer", panel: false, control: "never" })
        .input(AgentDomainPolicySchema)
        .output(OkSchema),
    aiLiteracy: procedure.route({ method: "GET", path: "/settings/ai-literacy/{locale}", summary: "Read the AI literacy notice and your confirmation" })
        .meta({ area: "settings", guest: true }).input(AiLiteracyQuerySchema).output(AiLiteracyStatusSchema),
    confirmAiLiteracy: procedure.route({ method: "POST", path: "/settings/ai-literacy/confirm", summary: "Confirm your own AI literacy notice" })
        .meta({ area: "settings", guest: true, floor: "viewer" }).input(AiLiteracyConfirmSchema).output(AiLiteracyStatusSchema),
    aiLiteracyConfirmations: procedure.route({ method: "GET", path: "/settings/ai-literacy/confirmations", summary: "List AI literacy confirmations" })
        .meta({ area: "settings", floor: "maintainer" }).output(AiLiteracyListSchema),
    get: procedure
        .route({
            method: "GET",
            path: "/settings",
            summary: "How this sandbox is configured",
            description: "Every setting that governs how agents behave here, with the defaults filled in for anything nobody has chosen.",
        })
        .meta({ area: "settings", guest: true })
        .output(ServedSettingsSchema),
    set: procedure
        .route({
            method: "POST",
            path: "/settings",
            summary: "Change the sandbox settings",
            description: "Writes the settings whole, so send the complete object rather than the fields you changed.",
        })
        // The command judge, auto-approval and the rest of what holds the agent back: never a panel process's or an
        // extension's to change.
        .meta({ area: "settings", panel: false, extension: false })
        .input(SandboxSettingsWriteSchema)
        .output(OkSchema),
    // Beside `set` rather than in its place: an editor sends only what a person changed, so two windows, or a window and
    // the sandbox itself, no longer write each other's settings back.
    patch: procedure
        .route({
            method: "POST",
            path: "/settings/patch",
            summary: "Change some of the sandbox settings",
            description: "Changes the settings you send and leaves the rest as they stand. Each one is replaced whole, so send a group (`retention`, `whenAway`) with all its fields.",
        })
        .meta({ area: "settings", panel: false, extension: false })
        .input(SettingsPatchSchema)
        .output(OkSchema),
    savings: procedure
        .route({
            method: "GET",
            path: "/settings/savings",
            summary: "What the token-saving measures were worth",
            description:
                "Measured rather than estimated: what each mechanism actually saved over a range of days. The same day range the spending ledger takes, so one calendar filters both.",
        })
        .input(DayWindowQuerySchema)
        .output(SavingsReportSchema),
    builtinPrompt: procedure
        .route({
            method: "GET",
            path: "/settings/system-prompt/{base}",
            summary: "Read a built-in system prompt",
            description:
                "The actual text behind one of the built-in modes, so a settings screen can show the prompt instead of asking anyone to trust a description of it, and so either can be forked into a custom one.",
        })
        .input(BuiltinPromptSchema)
        .output(BuiltinPromptTextSchema),
    // Own route, not a settings field: a firing isn't an edit, so it shouldn't cost a settings write.
    firings: procedure
        .meta({ area: "settings" })
        .route({
            method: "GET",
            path: "/settings/rule-firings",
            summary: "When each rule last did something",
            description:
                "A separate read rather than a field on the settings, because a rule firing is not somebody editing anything: folding it in would turn every firing into a settings write and put a self-changing value inside the object a screen edits.",
        })
        .output(RuleFiringsSchema),
    // Read off the enabled extensions' manifests, not out of the settings file: the rules are the owner's, the actions
    // they can be written for are each extension's own declaration (2026-11-25).
    outwardActions: procedure
        .meta({ area: "settings" })
        .route({
            method: "GET",
            path: "/settings/outward-actions",
            summary: "What the action rules can be written for",
            description:
                "Every outward action the enabled extensions declare (send a Slack message, upload to OneDrive), by the key an action rule for it is written under. Reads are left out: a rule on one would hold a bot reading its own channel.",
        })
        .output(OutwardActionsSchema),
    // Read off the extensions' manifests, not out of the settings file: which setup a job runs on is the owner's, the jobs
    // there are are the sandbox's own and each extension's declaration (2026-11-26).
    modelRoles: procedure
        .meta({ area: "settings" })
        .route({
            method: "GET",
            path: "/settings/model-roles",
            summary: "The jobs a model setup can be chosen for",
            description:
                "Every job this sandbox picks a model for: its own (commit messages, the safety judge, loop iterations), then each installed extension's (`contributes.modelRoles`: pipeline fixes, documentation runs), with whether that extension is switched on and the setup the job is on now (`on`; absent for a job on none). A switched-off extension's job stays listed so the owner's choice for it is kept, and is not shown. Beside them (`worn`), each role you may see, with the setup its conversations open on.",
        })
        .output(ModelRolesSchema),
    // (2026-12-21) Only an extension's own token, and only for a job that extension declares: beside another of its own
    // jobs, or off the ladder. What it cannot do is reach a rung the owner gave it none of its jobs.
    ownJob: procedure
        .route({
            method: "POST",
            path: "/settings/model-roles/own",
            summary: "Arrange one of the calling extension's own jobs",
            description:
                "Puts one of the calling extension's jobs on the setup another of its own jobs is on now (`beside`, for a job split out of that one), or takes it off every setup (no `beside`, to carry an off switch the extension kept itself). Refused for a job the calling extension does not declare. In a sandbox that never placed its jobs, `beside` writes nothing: both run on their suggested setups already.",
        })
        .meta({ control: "never", panel: false })
        .input(OwnJobPlacementSchema)
        .output(OwnJobPlacedSchema),
    // Read off the repositories themselves, not out of the settings file: the declaration is a tracked file in each
    // repository, and only the owner's answer to it lives here.
    repoChecks: procedure
        .route({
            method: "GET",
            path: "/settings/repo-checks",
            summary: "What each repository asks to run on its own code",
            description: `Every repository that declares its own checks at \`${REPO_CHECKS_FILE}\`, what it declares, and whether you have switched it on. A repository declares what to run because the command belongs beside the scripts it names; nothing it declares runs until you say so.`,
        })
        .output(RepoChecksListSchema),
    // Its own route rather than a field on `set`, for one reason: this is the only write that must NOT overwrite. The
    // browser offers the zone it is in; the daemon takes it only if nobody has chosen one. Folding it into the
    // whole-object `set` would mean the second machine to open the workspace silently moved every schedule to its own
    // clock, and an owner in Warsaw would find their chores on a colleague's Tokyo hours.
    adoptTimezone: procedure
        .meta({ area: "settings" })
        .route({
            method: "POST",
            path: "/settings/timezone",
            summary: "Offer this sandbox a clock, if it has none",
            description:
                "Sets which timezone this sandbox's schedules are meant in, but only while it has none set. Already answered, the stored zone wins and comes back unchanged, so any number of browsers can offer theirs without fighting over it. To change a zone that is already set, write the settings.",
        })
        .input(TimezoneOfferSchema)
        .output(TimezoneStateSchema),
    // The words follow the sandbox's mode alone (2026-12-20). Anyone signed in may read them, a guest included.
    audience: procedure
        .route({
            method: "GET",
            path: "/settings/audience",
            summary: "Which words the editor uses here",
            description:
                "Whether the editor speaks git's own words (developer) or plain ones (maker) on this sandbox: plain while it runs hands-off, git's own while hands-on. Also says the mode.",
        })
        .meta({ area: "settings", guest: true })
        .output(MemberAudienceSchema),
    // What an editor from before 2026-12-20 calls when a person picks their words: nothing is kept, and the words come back
    // as the sandbox speaks them, which that editor then wears.
    setAudience: procedure
        .route({
            method: "POST",
            path: "/settings/audience",
            summary: "Ask for other words (changes nothing)",
            description:
                "Kept for older editors and changes nothing: this sandbox's mode decides the words for everyone. Answers the words it speaks.",
        })
        .meta({ area: "settings", guest: true, floor: "viewer" })
        .input(AudienceAnswerSchema)
        .output(AudienceStateSchema),
    // A person's own: the name and address commits made for them carry (settings.commitAttribution
    // says whether they appear at all). Never another member's, and never their sign-in address unless they type it.
    commitIdentity: procedure
        .meta({ area: "settings" })
        .route({
            method: "GET",
            path: "/settings/commit-identity",
            summary: "The name and address your commits here carry",
            description:
                "The commit name and address you set on this sandbox, a suggestion when you have none (the connected git account's, for the owner), and how this sandbox's commits use it. Until you set one, commits made for you name nobody.",
        })
        .output(CommitIdentityStateSchema),
    setCommitIdentity: procedure
        .route({
            method: "POST",
            path: "/settings/commit-identity",
            summary: "Set the name and address your commits here carry",
            description:
                "Sets the commit name and address used for the work you do and ask for on this sandbox, when its settings name people in commits. Pushed commits publish the address; a provider's noreply address keeps yours private. Null forgets it. Other members keep their own.",
        })
        .meta({ area: "settings", floor: "viewer" })
        .input(CommitIdentityAnswerSchema)
        .output(CommitIdentityStateSchema),
    // Like the audience, a person's own and not a sandbox setting: nobody's choice to put the checklist away or pass a
    // step over changes another member's screen.
    gettingStarted: procedure
        .meta({ area: "settings" })
        .route({
            method: "GET",
            path: "/settings/getting-started",
            summary: "What you said about the getting-started checklist here",
            description:
                "Whether you put the editor's getting-started checklist away on this sandbox, and which of its steps you passed over. Whether a step is done is not kept here: the editor reads that from the sandbox itself.",
        })
        .output(GettingStartedSchema),
    setGettingStarted: procedure
        .route({
            method: "POST",
            path: "/settings/getting-started",
            summary: "Put away or bring back the getting-started checklist",
            description:
                "Replaces what you said about the editor's getting-started checklist on this sandbox: whether it is put away, and which steps you passed over. Other members keep their own.",
        })
        .meta({ area: "settings", floor: "viewer" })
        .input(GettingStartedSchema)
        .output(GettingStartedSchema),
    adoptRepoChecks: procedure
        .meta({ agent: "lasting" })
        .route({
            method: "POST",
            path: "/settings/repo-checks/adopt",
            summary: "Switch a repository's own checks on or off",
            description:
                "Adopts exactly what that repository declares as it stands now. If the declaration changes afterwards it stops running until you adopt it again, so a command nobody has read cannot inherit the answer given to a different one.",
        })
        .input(RepoChecksAdoptSchema)
        .output(OkSchema),
};
