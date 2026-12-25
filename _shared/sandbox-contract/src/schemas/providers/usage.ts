// Durable spend ledger: per-account token and cost totals.
import { z } from "zod";
import { FreshStartWhySchema } from "./handoff.js";
import { TurnTimeSchema } from "../../time/turn-time.js";
// One rarely used capability's use in one turn, the turn's own agent's calls alone (agent-context capability-use.ts):
// its calls, the ones that ended in error, and the ToolSearch queries that named its tools before the first of its calls
// came back without error.
const CapabilityTallySchema = z.object({ calls: z.number(), failedCalls: z.number(), lookups: z.number() });
// By family, each present when the turn called it or looked its tools up: the sandbox's own browser, the signed-in one its
// accounts drive, the desktop, an Electron app attached through the browser, the daemon's records, the terminal hand-off,
// the owner's computers (their loader, their server, `devices exec|copy` and `gpu-run --on`), the owner's own browser, and
// their computers' sound and cameras (tools, `host-audio`, `host-camera`).
export const CapabilityUseSchema = z.object({
    webBrowser: CapabilityTallySchema.optional(),
    browserAccounts: CapabilityTallySchema.optional(),
    desktop: CapabilityTallySchema.optional(),
    appAttach: CapabilityTallySchema.optional(),
    diagnostics: CapabilityTallySchema.optional(),
    terminalHandoff: CapabilityTallySchema.optional(),
    devices: CapabilityTallySchema.optional(),
    ownBrowser: CapabilityTallySchema.optional(),
    audio: CapabilityTallySchema.optional(),
    camera: CapabilityTallySchema.optional(),
});
// What the daemon's Pi extension did about a weak model's output in one turn (sandbox runtimes/pi/pi-output.ts), by
// intervention, each present when it happened at least once: what a real-model eval reads to see which guards fire.
const repairCount = (what: string) => z.number().int().nonnegative().optional().describe(what);
export const OutputRepairsSchema = z.object({
    toolNameFixed: repairCount("Calls whose garbled tool name (case, separators, a prefix, a suffix, XML) was put right."),
    toolNameUnknown: repairCount("Calls to a tool that does not exist, answered with the tools there are."),
    toolNameStop: repairCount("Runs stopped after three calls to tools that do not exist."),
    textCallPromoted: repairCount("Tool calls written as text that were run as real calls."),
    textCallNudged: repairCount("Nudges to call a tool the model had written out as text."),
    thinkStripped: repairCount("Replies whose leaked reasoning tags were taken out of what the person reads."),
    emptyNudged: repairCount("Empty or reasoning-only replies retried with a nudge."),
    continueNudged: repairCount("Replies that announced an action or stopped mid-sentence without a call, nudged to go on."),
    repeatNoted: repairCount("Results of a call that kept failing the same way (or a cycle of them) that got a note."),
    repeatStop: repairCount("Runs stopped at the sixth identical failing call or cycle."),
    repetitionCut: repairCount("Replies cut off because they kept repeating the same text."),
});
export type OutputRepairs = z.infer<typeof OutputRepairsSchema>;
export const OutputRepairKindSchema = OutputRepairsSchema.keyof();
export type OutputRepairKind = z.infer<typeof OutputRepairKindSchema>;
// What a Claude Code turn's agent cleared from its own context with the context prune tool (sandbox
// agent/run/harness/prune/context-prune.ts), summed over its prunes: what the context-prune experiment is read on.
const pruneCount = (what: string) => z.number().int().nonnegative().describe(what);
export const ContextPruneSchema = z.object({
    calls: pruneCount("Prunes applied: the session restarted from a trimmed copy, or tried to and fell back."),
    cleared: pruneCount("Tool results cleared, over the prunes the API took."),
    tokensBefore: pruneCount("The context each prune the API took started from, measured at its call, summed.").optional(),
    tokensAfter: pruneCount("The trimmed copy each of those prunes went on from, estimated, summed.").optional(),
    fellBack: pruneCount("Prunes that went on in the untrimmed session instead: the API refused the copy, or none could be written.").optional(),
});
export type ContextPrune = z.infer<typeof ContextPruneSchema>;
// One row per attributed turn, appended at turn end and never pruned, unlike the activity log which shrinks as it
// prunes. Rollups project this on read, so a new grouping needs no new storage.
export const UsageTurnSchema = z.object({
    // Epoch ms when the turn ended; kept alongside `day` so a timezone-aware rollup needs no data migration.
    at: z.number().describe("When the turn ended, in milliseconds."),
    // UTC calendar day (YYYY-MM-DD) `at` fell in, precomputed so rollups skip timezone arithmetic.
    day: z.string().describe("The day it fell in, as YYYY-MM-DD in UTC, worked out once so nothing downstream has to do timezone arithmetic."),
    provider: z.string().describe("Which model provider served it."),
    // Absent on an env-token turn, which has no account to attribute to.
    account: z.string().optional().describe("Which account paid. Absent for a turn run on a plain key, which belongs to no account."),
    // Written on every row since the ledger began (the turn's attribution, as activity.jsonl's `actor`) and read since
    // 2026-12-09, when the experiments began counting a spawned child in its root's sample (usage/turn-experiments.ts).
    actor: z
        .string()
        .optional()
        .describe(
            "Who asked for the turn, as the sandbox verified it: a member's email, token:<label> for a program's control token, or agent:<conversation id> for a parent conversation's child. Absent for a wake nothing asked for.",
        ),
    // The model that actually ran, past the pick and every default; absent only when an unnamed default served it.
    model: z
        .string()
        .optional()
        .describe(
            "The model that actually ran, past whatever was asked for and every default. Absent only when the provider's own default served it without being named.",
        ),
    // What was asked for, distinct from `model` (what ran); differs when something resolved or substituted it.
    modelRequested: z
        .string()
        .optional()
        .describe("The model that was asked for, when one was named. Differs from `model` when something resolved it."),
    harness: z.string().describe("Which agentic loop it ran on."),
    // The runtime that served it, resolved from provider and harness: `harness` is what was asked for, and rows written
    // before requests were normalized carry "claude-code" for providers that only ever run their own loop.
    runtime: z
        .string()
        .optional()
        .describe(
            "The runtime that actually served it (claude-code, codex, opencode, cursor, acp, pi…). Absent on rows written before it was recorded.",
        ),
    // cancelled: stopped before it finished, not a failure: the user pressed Stop, or a daemon restart cut it (then
    // `errorCode` is `interrupted` and `errorMessage` says what became of it).
    // error: the provider or request killed the turn.
    // Absent means the row predates recording, not that the turn succeeded.
    outcome: z
        .enum(["ok", "error", "cancelled"])
        .optional()
        .describe("How it ended: finished, failed, or stopped before it finished (by the user, or by a restart, whose errorCode is `interrupted`)."),
    // The failing frame's code (e.g. rate_limit, provider-outage); absent even on error means unclassified.
    errorCode: z.string().optional().describe("The failure's code, when it had one."),
    // The failing frame's own sentence, capped at ERROR_MESSAGE_CHARS.
    errorMessage: z.string().optional().describe("What the failure said, trimmed."),
    // What the turn was for (2026-12-14): the job it ran (`AgentTurn.job ?? runRole`, as turn-routing.ts reads it) and the
    // extension it is spent for (the one that opened its conversation, else the one that declares its job), so the owner can
    // see what each job and each extension spent. Absent on a turn a person started, and on every row before.
    job: z.string().optional().describe("The job the turn ran (`commit-message`, an extension's `pipeline-fix`). Absent on a turn a person started."),
    extension: z
        .string()
        .optional()
        .describe(
            "The extension it was spent for (publisher.name): the one that opened its conversation, else the one that declares its job. Absent for the sandbox's own work.",
        ),
    // Which conversation this turn belonged to; absent only for an internal one-shot with no conversation.
    conversationId: z
        .string()
        .optional()
        .describe(
            "Which conversation it belonged to, so spending can be traced to a card. Absent only for an internal one-off with no conversation at all.",
        ),
    // The ids a turn is followed by elsewhere: its turn id (activity log, failure lines), the run its transcript rows are
    // stamped with, and the provider session it ran in. Absent on rows written before they were recorded.
    turnId: z.string().optional().describe("The turn's id in the activity log and the daemon's log lines."),
    run: z.string().optional().describe("The run whose id the turn's transcript rows carry."),
    sessionId: z.string().optional().describe("The provider session the turn ran in."),
    // The provider's own count for the request, since one exchange can be several; 1 when unreported.
    turns: z
        .number()
        .describe("The provider's own count for the request, since one exchange can be several under the hood. One when it reported none."),
    inputTokens: z.number().describe("Uncached input tokens, excluding cache reads and cache writes."),
    outputTokens: z.number().describe("Tokens received."),
    cacheReadTokens: z.number().describe("Tokens served from cache, which cost less."),
    cacheCreationTokens: z.number().describe("Tokens written to cache, which cost more up front and less afterwards."),
    costUsd: z.number().describe("What it cost, in dollars."),
    // Whether `costUsd` was reported by the vendor (true or absent) or is zero only because the vendor does not price
    // its calls (false). Old rows before this field was added carry no marker, which readers treat as known: they
    // already recorded a real number. Runtimes like Codex and Cursor report tokens but no cost, so their turns land
    // with `costUsd: 0, costKnown: false` rather than silently claiming they were free.
    costKnown: z
        .boolean()
        .optional()
        .describe(
            "False when the vendor did not report a cost and the recorded zero is a placeholder, not a price. Absent or true means the cost is real.",
        ),
    durationMs: z.number().describe("How long it took, in milliseconds."),
    // Every tool call that searched, including CLI searches like `rg`; absent means unmeasured, not zero. Rows written
    // before 2026-11-18 can also carry the iq teaching's arm, cohort and uptake (iqSearchArm, iqSearchCohort,
    // iqSearches) and its pre-turn retrieval (turnContext, turnContextMs), which nothing reads now that iq is gone.
    searchCalls: z.number().optional(),
    // Search calls before the first file touch; absent as searchCalls; a turn touching nothing counts them all.
    openingSearches: z.number().optional(),
    // Directory listings (ls, tree, LS tool) before the turn's first file touch, same window as openingSearches.
    openingListings: z.number().optional(),
    // Tool calls before the turn first touched a file it later edited; absent (not zero) if it edited nothing.
    callsBeforeTarget: z.number().optional(),
    // Calls that ended in error, counted once each however many updates reported it; absent means unmeasured, not a
    // clean turn.
    failedCalls: z.number().optional(),
    // ToolSearch calls the turn's own agent made, loading deferred tools' schemas; absent means unmeasured, not zero.
    toolLookups: z.number().optional(),
    // The rarely used capabilities the turn's own agent reached for, and what each cost (CapabilityUseSchema): what the
    // on-demand guidance experiment is read on. Absent when it reached for none, and on every row before 2026-12-04.
    capabilityUse: CapabilityUseSchema.optional(),
    // What the Pi extension repaired or guarded in a weak model's output (OutputRepairsSchema). Absent when it did
    // nothing, on every turn whose profile leaves output to the loop, and on every row before 2026-12-05.
    outputRepairs: OutputRepairsSchema.optional(),
    // Arm of the context-prune experiment, stable per conversation: true offers the agent the tool that clears tool
    // results from its own context, false withholds it. Absent outside the Claude Code loop on the full harness.
    contextPruneArm: z.boolean().optional(),
    // What the agent cleared with it (ContextPruneSchema). Absent when it never called it, the arm's turns included.
    contextPrune: ContextPruneSchema.optional(),
    // Arm of the project-map experiment, stable per conversation; mapChars is the note's length when sent.
    mapArm: z.boolean().optional(),
    mapChars: z.number().optional(),
    // Which comparison `mapArm` belongs to: absent on the first map-or-none rows; "compact-vs-full" from 2026-10-06 to
    // 10-12, when the arm was the compact map and the holdout the full one; "map-vs-none" for 2026-10-12 to 10-13, the map
    // against none; "map-vs-none-2" for 2026-10-13 to 11-18, the same with readings off the main agent's calls and spawned
    // children out; "map-vs-none-3" since, the map pointing at `rg --files` once iq was gone.
    mapCohort: z.string().optional(),
    // Arm of the tool-search experiment, stable per conversation: true loads connected tools' schemas on demand, false
    // sends them all with every request. Absent where the turn was not a native Claude one on the Claude Code loop.
    toolSearchArm: z.boolean().optional(),
    // Arm of the stable-prompt experiment, stable per conversation: true says the guidance that moves between turns on
    // the message when it changed, false keeps it in the system block. Absent outside the Claude Code loop.
    stablePromptArm: z.boolean().optional(),
    // Arm of the hot-set experiment, stable per conversation: true keeps only the hot daemon tools loaded and defers the
    // rest of their servers behind ToolSearch, false loads every one. Absent where the turn had no tool search.
    toolHotSetArm: z.boolean().optional(),
    // Arm of the on-demand guidance experiment, stable per conversation: true says the rarely needed capabilities in one
    // line each, pointing at the intentic skill's references; false tells them in full. Absent outside the Claude Code
    // loop.
    guidanceOnDemandArm: z.boolean().optional(),
    // Which revision of that treatment the arm saw (decide/experiments.ts GUIDANCE_ON_DEMAND_REVISION): absent on the
    // first rows (2026-12-01 to 12-04), whose one-line paragraphs were the browsers, an attached app, the desktop, the
    // daemon's records and the terminal hand-off; "capabilities-2" since, which adds the owner's computers, their own
    // browser, their sound and their cameras, and stamps `capabilityUse`.
    guidanceOnDemandCohort: z.string().optional(),
    // Historical stamps from the retired lean/full guidance experiment. New turns do not write them.
    guidanceLeanArm: z.boolean().optional(),
    guidanceChars: z.number().int().min(0).optional(),
    // Arm of the meter-line experiment, stable per conversation: true says the context's size, the turn's spend and its
    // minutes after each tool result, false says nothing. Absent outside the Claude Code loop.
    meterLineArm: z.boolean().optional(),
    // Assigned on cold-eligible follow-ups only, including controls; cleared results only when a copy was resumed.
    coldTrimArm: z.boolean().optional(),
    coldTrimmed: z.number().int().min(0).optional(),
    // A turn that opened a fresh session of its conversation rather than resuming its old one, and why (handoff.ts
    // FreshStartSchema): a home's by any of the reasons, any other conversation's only `asked` (2026-12-22), under the name
    // it had when only a home could. Absent on every other turn. What `bench:home` reads the rollover's cost off.
    homeFresh: FreshStartWhySchema.optional(),
    // Zero-based turn count in its conversation; 0 marks the opening turn. Absent means unmeasured.
    turnIndex: z.number().optional(),
    // outcome alone can't tell a turn that finished from one that stopped talking; these fields carry the difference
    // instead of a single stop-reason word.
    // verification: verified/failing (check passed/failed after the last edit), unproven (nothing ran), no-code
    // (nothing editable changed). Folded from tool-call frames, subagents included.
    // check: the command that spoke, so a targeted test is never read as the whole suite.
    // filesEdited: every file written, prose included; verification speaks only about code.
    // toolCalls: every call the turn made, subagents' included; zero is a turn that spoke and acted on nothing.
    verification: z.enum(["verified", "unproven", "failing", "no-code"]).optional(),
    check: z.string().optional(),
    filesEdited: z.number().optional(),
    toolCalls: z.number().optional(),
    // The agent's own checklist at turn end (Task tool frames); checklistOpen is pending plus in-progress. Absent means
    // the turn kept no checklist at all.
    checklistTotal: z.number().optional(),
    checklistOpen: z.number().optional(),
    // compactions counts context compactions this turn. contextTokens/contextWindow are the last context_usage frame,
    // absent if unreported; raw numbers, not a percentage, since window size varies by model.
    compactions: z.number().optional(),
    contextTokens: z.number().optional(),
    contextWindow: z.number().optional(),
    // Absent is a turn; `keep-warm` is a cache refresh sent while the conversation sat idle or its turn waited, billed
    // but not a turn, and `request` one the sandbox sent a provider itself for sound or a picture (2026-12-24), with no
    // agent and no tokens.
    purpose: z
        .enum(["keep-warm", "request"])
        .optional()
        .describe(
            "What the row is when it is not a turn: `keep-warm` is a cache refresh sent while the conversation sat idle or its turn waited, `request` one the sandbox sent a provider itself to speak, write down speech or draw.",
        ),
    // The first request alone: a warm resume reads nearly the whole context here, a cold one writes it.
    openingCacheReadTokens: z.number().optional().describe("Tokens the turn's first request read from the provider's cache."),
    openingCacheCreationTokens: z.number().optional().describe("Tokens the turn's first request wrote to the provider's cache."),
    // Equal on two turns means the prefix both sent was assembled from the same parts (PromptFingerprintSchema).
    promptFingerprint: z
        .string()
        .optional()
        .describe(
            "A short hash over the parts of the prompt a cache is keyed on; a change between two turns names why the second could not reuse the first's cache.",
        ),
    // Where its wall time went: the model, commands, memory waits, children, a person, other tools, the sandbox itself
    // (time/turn-time.ts). Absent on rows written before it was measured.
    time: TurnTimeSchema.optional().describe("Where the turn's wall time went, split by what held it."),
    // This turn's model was chosen by the Auto judge reading the conversation's opening message, not picked by hand.
    // Marked on that one turn only; a later row of the same conversation naming a different model is the user
    // overruling it, which is the escalation rate this feature has to be able to answer for.
    autoPicked: z.boolean().optional(),
});
export type UsageTurn = z.infer<typeof UsageTurnSchema>;
// Ledger grouped by day, provider, account, model, harness, conversation, job and extension, one panel's worth of rows
// per active day. Conversation is part of the key so cost-by-agent can be windowed like every other panel; job and
// extension so cost-by-job can.
export const UsageRollupRowSchema = z.object({
    day: z.string().describe("The day, as YYYY-MM-DD in UTC."),
    provider: z.string().describe("Which model provider."),
    account: z.string().optional().describe("Which account. Absent for work run on a plain key."),
    model: z.string().optional().describe("Which model."),
    harness: z.string().describe("Which agentic loop."),
    conversationId: z.string().optional().describe("Which conversation."),
    job: z.string().optional().describe("Which job. Absent for turns a person started."),
    extension: z.string().optional().describe("Which extension it was spent for (publisher.name). Absent for the sandbox's own work."),
    turns: z.number().describe("Turns in this group."),
    inputTokens: z.number().describe("Uncached input tokens, excluding cache reads and cache writes."),
    outputTokens: z.number().describe("Tokens received."),
    cacheReadTokens: z.number().describe("Tokens served from cache."),
    cacheCreationTokens: z.number().describe("Tokens written to cache."),
    costUsd: z.number().describe("What the group cost, in dollars."),
    // True when every turn in the group reported its cost; false when at least one did not, making `costUsd` a
    // lower bound rather than the true total. Absent on rollups from before this field existed.
    costKnown: z.boolean().optional().describe("False when the cost includes unpriced turns and is a lower bound rather than the true total."),
    durationMs: z.number().describe("Time spent, in milliseconds."),
});
export type UsageRollupRow = z.infer<typeof UsageRollupRowSchema>;
// Inclusive UTC day bounds (YYYY-MM-DD); both absent means the whole ledger. Shared by every windowed ledger read, so
// filters stay in step.
export const DayWindowQuerySchema = z.object({
    from: z.string().optional().describe("First day to include, as YYYY-MM-DD in UTC. Leave it out for everything up to the end day."),
    to: z
        .string()
        .optional()
        .describe(
            "Last day to include, as YYYY-MM-DD in UTC, and it is included rather than excluded. Leave it out for everything from the start day onwards.",
        ),
});
export type DayWindowQuery = z.infer<typeof DayWindowQuerySchema>;
export const UsageRollupSchema = z.object({
    rows: z
        .array(UsageRollupRowSchema)
        .describe(
            "Spending grouped by day, provider, account, model, conversation, job and extension. Everything a cost screen shows is a rearrangement of these rows, which is why there is no second call for any of it.",
        ),
});
// Account picker's headroom readout, folded from the ledger all-time (not a windowed log), grouped by provider and
// account. Env-token turns are excluded, not pooled under a blank id.
export const UsageAccountSchema = z.object({
    provider: z.string(),
    account: z.string(),
    turns: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadTokens: z.number(),
    cacheCreationTokens: z.number(),
    costUsd: z.number(),
});
export type UsageAccount = z.infer<typeof UsageAccountSchema>;
export const UsageSummarySchema = z.object({ accounts: z.array(UsageAccountSchema) });
