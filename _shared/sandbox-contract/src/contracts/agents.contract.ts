import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import { AgentToolChildrenSchema, SessionTranscriptSchema } from "../events/transcript.js";
import { AgentTranscriptSchema } from "../events/agent-transcript.js";
import { AgentFamilyStoppedSchema, AgentStopFamilySchema } from "../schemas/agent-background.js";
import { TellWhenDoneSchema } from "../schemas/agent-people.js";
import { AgentAssignSchema, AgentAutoLandSchema, AgentNotifySchema, AgentBreakPolicySchema, AgentFileDiffQuerySchema, AgentIdSchema, AgentToolChildrenQuerySchema, AgentTranscriptQuerySchema, AgentIdsSchema, AgentLandSchema, AgentReactSchema, AgentRenameSchema, AgentSetAsideLeftOpenSchema, AgentStopAnswerSchema, AgentStopJobSchema, AgentStopWatchingSchema, AgentSubagentQuerySchema, AgentsArchivedSchema, AgentsMovedSchema, AgentsRemovedSchema, AgentSummarySchema, AgentUnsentSchema, LandResultSchema } from "../schemas/agents.js";
import { AgentSearchQuerySchema, AgentSearchResultSchema } from "../schemas/agent-search.js";
import { AgentsArchivedQuerySchema, AgentsArchiveSchema, AgentsAttentionSchema, AgentsListSchema, HomeConversationSchema } from "../schemas/agents-list.js";
import { AgentChangesSchema, AgentConflictsSchema, AgentIgnoredSchema, AgentScratchSchema, AgentHistorySchema } from "../schemas/git/git.js";
import { AgentCloneSchema } from "../schemas/git/clone.js";
import { AgentFileDiffsSchema, FileDiffsSchema } from "../schemas/git/file-diffs.js";
import { FileDiffSchema } from "../schemas/history.js";
import { OkSchema } from "../schemas/shared.js";
import { AgentPlacedSchema, AgentPlaceSchema } from "../schemas/agent-place.js";
import { ComposerDraftsSchema, DraftClearSchema, DraftReactionsSchema, DraftWriteSchema, DraftWrittenSchema } from "../schemas/composer-drafts.js";
import { AgentKeepWarmSchema } from "../schemas/keep-warm.js";
import { AgentAvoidAccountSchema } from "../schemas/avoid-accounts.js";
import { AgentProceedSchema } from "../schemas/proceed-without-asking.js";
import { AgentAutoApproveSchema } from "../schemas/auto-approve.js";
import { ConversationPromptSchema } from "../schemas/system-prompt.js";
import { agentsLongLivedContract } from "./agents-long-lived.contract.js";
import { agentsQueuedFixContract } from "./agents-queued-fix.contract.js";
import { agentsUndoContract } from "./agents-undo.contract.js";

// Answered once the conversations are loaded and turns may run (protocol/boot-areas.ts).
const agentsRoute = procedure.meta({ area: "agents" });

// Every registered conversation-agent (AgentSummarySchema); an unknown {id} is NOT_FOUND across this whole family.
// `archive` is the non-destructive counterpart to `discard` (worktree committed, entry kept); `purge` is `discard`
// applied to every already-archived agent.
export const agentsContract = {
    // The documents a conversation's calls recorded writing (producedDocumentPaths), which its owner may take as bytes at
    // GET /agents/{id}/documents/raw; a guest's too, since a guest has no Files to find them in.
    documents: agentsRoute.route({ method: "GET", path: "/agents/{id}/documents", summary: "Recorded result documents" })
        .meta({ guest: true }).input(AgentIdSchema).output(z.object({ paths: z.array(z.string()) })),
    list: agentsRoute
        .route({
            method: "GET",
            path: "/agents",
            summary: "Every live conversation",
            description:
                "The fleet as the board draws it: each conversation with its title, what it is doing, when it last moved and whether anybody has read it since. Archived conversations are not in here.",
        })
        .meta({ guest: true })
        .output(AgentsListSchema),
    // The owner's only, and never a program's or a panel's: it is how the machine that runs the sandbox reads it with a
    // session it minted for the owner (`ic sandbox attention`), and a member's count would not be the owner's anyway.
    attention: agentsRoute
        .route({
            method: "GET",
            path: "/agents/attention",
            summary: "What needs you, and what is working",
            description:
                "Two counts over the live fleet, by the board's own rules: the cards in its Attention lane plus the automations waiting for a yes, and the conversations producing something right now. What a status bar shows without reading the whole fleet.",
        })
        .meta({ floor: "owner", control: "never", panel: false })
        .output(AgentsAttentionSchema),
    // Every member's own, guests' too: the count a rail chip of the master view wears for this sandbox, by the rule the
    // Agents tile inside it counts by (models/board/places.ts needsReader), so a member's chip never counts somebody else's
    // waiting work and never misses theirs.
    attentionMine: agentsRoute
        .route({
            method: "GET",
            path: "/agents/attention/mine",
            summary: "What needs you yourself, and what of yours is working",
            description:
                "The same two counts as `attention`, for you: the cards waiting on you in the conversations you took part in (a subagent counted through its family's one card), plus, if you run the sandbox, those nobody took part in and the automations waiting for a yes; and which of the conversations you answer for are producing something. What a sandbox's icon shows in the master view without reading the whole fleet.",
        })
        .meta({ guest: true })
        .output(AgentsAttentionSchema),
    // The id is minted here, from the verified caller, never from a body: a client deriving it could name somebody else's.
    home: agentsRoute
        .route({
            method: "GET",
            path: "/agents/home",
            summary: "Your home conversation in this sandbox",
            description:
                "The one long-running conversation the master view opens on this sandbox, yours alone among its members: its id, its card once it has started, and whether the work it accepts lands by itself. It orchestrates subagents, judges their work with review and test sessions, and merges what it accepts.",
        })
        .meta({ guest: true })
        .output(HomeConversationSchema),
    // `startFresh` and `clearHistory` (agents-long-lived.contract.ts) on the caller's own home, for an app released before
    // those took any long-lived conversation by id.
    startFreshHome: agentsRoute
        .route({
            method: "POST",
            path: "/agents/home/fresh",
            summary: "Start your home conversation fresh",
            description:
                "Makes your next message to your home conversation open a fresh session: a summary of the conversation where a model is set for hand-off summaries, its latest messages and the work it has in hand, instead of the whole conversation re-read on every call. Every message stays in the chat; only what the model reads starts over. It also starts fresh by itself once it grows past the sandbox's `homeFreshOver`. Refused while it is working.",
        })
        .meta({ floor: "collaborator", guest: true })
        .output(OkSchema),
    clearHomeHistory: agentsRoute
        .route({
            method: "POST",
            path: "/agents/home/clear",
            summary: "Clear your home conversation's history",
            description:
                "Deletes every message of your home conversation and the saved points to go back to, and makes your next message open a fresh session that knows only the work it has in hand: its subagents and what they hold. Nothing it already landed or committed is touched, and neither are its subagents. Refused while it is working.",
        })
        .meta({ floor: "collaborator", guest: true, guided: false })
        .output(z.object({ dropped: z.number().describe("How many messages were deleted.") })),
    archived: agentsRoute
        .route({
            method: "GET",
            path: "/agents/archived",
            summary: "Conversations put away",
            description:
                "The same shape as the live fleet, for the conversations somebody has decided are finished. Their work is kept, and any one of them can be brought back. Name the copy you hold (`since`) to be sent only what changed in it.",
        })
        .meta({ guest: true })
        .input(AgentsArchivedQuerySchema.optional())
        .output(AgentsArchiveSchema),
    // Never-carded conversations (neither live nor archived) are `sessions.list`'s query, matching by the same rule.
    search: agentsRoute
        .route({
            method: "GET",
            path: "/agents/search",
            summary: "Find a conversation",
            description:
                "Searches the live fleet and the archive together. Both halves on purpose: the board hides finished work by design, and a filter that says it found nothing while the answer sits one click away is simply wrong.",
        })
        .input(AgentSearchQuerySchema)
        .output(AgentSearchResultSchema),
    get: agentsRoute
        .route({
            method: "GET",
            path: "/agents/{id}",
            summary: "One conversation's card",
            description: "Everything the board shows for a single conversation: its title, state, working branch, unread marker and timestamps.",
        })
        .meta({ guest: true })
        .input(AgentIdSchema)
        .output(AgentSummarySchema),
    transcript: agentsRoute
        .route({
            method: "GET",
            path: "/agents/{id}/transcript",
            summary: "One page of a conversation",
            description:
                "The most recent turns of one conversation, in order, including the tool calls and their results: what the chat replays and the next turn is seeded from. A page, not the whole record — pass the answer's `from` back as `before` to walk further back, until `more` reads false.",
        })
        .meta({ guest: true })
        .input(AgentTranscriptQuerySchema)
        .output(AgentTranscriptSchema),
    systemPrompt: agentsRoute
        .route({
            method: "GET",
            path: "/agents/{id}/system-prompt",
            summary: "What this conversation is told before it is asked anything",
            description:
                "The system prompt the most recent turn of this conversation actually ran on: which base it was, and every piece the sandbox added to it — this product's guidance, the role, the workspace's own standing rules — each with the exact words the model received. None of this appears in the transcript, so this is the only way to read it.",
        })
        .input(AgentIdSchema)
        .output(ConversationPromptSchema),
    toolChildren: agentsRoute
        .route({
            method: "GET",
            path: "/agents/{id}/transcript/tools/{toolId}",
            summary: "One delegation's own calls",
            description:
                "The calls a delegated agent made under one tool card. A transcript page leaves them behind and reports their count as `nested`, since a settled delegation draws collapsed; this is what fills the card in when it is opened. Empty when the record no longer holds that call.",
        })
        .input(AgentToolChildrenQuerySchema)
        .output(AgentToolChildrenSchema),
    subagentTranscript: agentsRoute
        .route({
            method: "GET",
            path: "/agents/{id}/subagents/{subagentId}/transcript",
            summary: "One in-process subagent's own record",
            description:
                "What a subagent this conversation's runtime ran in-process said and did, as a transcript of its own: its ask, its thinking, its calls and its words. Read from the runtime's own record of the subagent where it keeps one, which it writes as the subagent works, else from the calls the delegation's card holds in this conversation's record. A subagent spawned as a conversation of its own is read through `transcript` instead, once its first turn begins; until then (waiting for a seat, its lane, the owner's answer or memory) this answers its ask alone.",
        })
        .meta({ guest: true })
        .input(AgentSubagentQuerySchema)
        .output(SessionTranscriptSchema),
    // Also forgets the provider session, rewind-style, so the next fresh session reads the placed line as the agent's
    // own.
    place: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/place",
            summary: "Put words in the agent's mouth",
            description:
                "Writes a line into the record as though the agent had said it, with no turn behind it and no reply. Human readers see it marked as placed. The next real turn starts fresh from the record, where the line reads as the agent's own. Refused while a turn is running.",
        })
        .input(AgentPlaceSchema)
        .output(AgentPlacedSchema),
    rename: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/rename",
            summary: "Retitle a conversation",
            description:
                "Sets the title a person chose, replacing the one that was generated. Allowed while the conversation is working, and it does not count as activity.",
        })
        .meta({ agent: "managed", floor: "collaborator", guest: true })
        .input(AgentRenameSchema)
        .output(AgentSummarySchema),
    autoLand: agentsRoute
        .meta({ agent: "lasting" })
        .route({
            method: "POST",
            path: "/agents/{id}/auto-land",
            summary: "Whether this conversation merges its work automatically",
            description:
                "Overrides the sandbox-wide setting for one conversation; clear it to go back to following the default. Deliberately allowed mid-turn, because the setting is read when the turn finishes, so flipping it while the agent works means exactly hold this piece of work for review.",
        })
        .input(AgentAutoLandSchema)
        .output(AgentSummarySchema),
    // Legal for a workspace conversation too (unlike autoLand): an outage kills a main-tree chat just as readily.
    // Also offered on the card, not just in chat: a limit reopens hours later, so the decider is usually at a board.
    breakPolicy: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/break-policy",
            summary: "What this conversation does when a turn stops before it finished",
            description:
                "One answer per ending — a spent usage limit, a provider outage, a turn that stopped short — overriding the sandbox-wide policy for one conversation; clear it to follow the default again. The answers are mutually exclusive by construction, so nothing here can arm two automations over the same wall. Every ending starts at `wait` unless asked otherwise, because a re-run spends the user's own allowance on a turn they sent once.",
        })
        .meta({ floor: "collaborator" })
        .input(AgentBreakPolicySchema)
        .output(AgentSummarySchema),
    // A person's answer to what a turn's closing said it left undone (AgentSummary.leftOpen): carrying an item on is a
    // message like any other, so this is only the other answer.
    setAsideLeftOpen: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/left-open/set-aside",
            summary: "Set aside what a conversation's last turn left open",
            description:
                "Takes the named items (every item when none is named) off what the conversation's last turn said it left undone, so the card files as finished once none is left. How each was answered is kept: one turned down comes back only where a later turn asks it anew.",
        })
        .meta({ agent: "managed", floor: "collaborator" })
        .input(AgentSetAsideLeftOpenSchema)
        .output(AgentSummarySchema),
    // Legal for a workspace conversation too, and mid-turn: it is read as each turn is planned, so it holds from the next.
    proceed: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/proceed",
            summary: "Whether this conversation proceeds without asking for a go-ahead",
            description:
                "Overrides the guardrails' `agents.questions` (Comfort proceeds, Secure asks) for one conversation and the subagents it starts; clear it to follow the conversation that started it, or the guardrails, again. On, its turns are told to carry on with their own recommendation and to stop only before something destructive or outward-facing.",
        })
        // A person's answer over the owner's guardrails, so never a panel process's or an extension's: code in a repository
        // could otherwise turn Secure's questions off for the conversation working in it.
        .meta({ floor: "collaborator", panel: false, extension: false })
        .input(AgentProceedSchema)
        .output(AgentSummarySchema),
    // Legal mid-turn, like `proceed`: the running turn finishes on the account it holds.
    avoidAccount: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/avoid-account",
            summary: "Keep a conversation off one AI account",
            description:
                "Puts an account on the list this conversation keeps off, or takes it off. From the next turn, its own turns and those of everything it starts are placed on another account of the provider, and a spent allowance never moves them onto one listed here. Picking a listed account by hand runs on it and takes it off this conversation's list.",
        })
        .meta({ agent: "managed", floor: "collaborator" })
        .input(AgentAvoidAccountSchema)
        .output(AgentSummarySchema),
    // Never a program's, a panel's or a remote control's: a mark an agent could put on its own conversation would let it
    // answer every card it raises, the owner's hard rules included. Legal mid-turn; it answers the cards already waiting.
    autoApprove: agentsRoute
        .route({
            method: "POST",
            path: "/agents/auto-approve",
            summary: "Stop asking for permission in these conversations",
            description:
                "Marks conversations, or takes their mark off, several at once. While a conversation is marked, every permission card raised in it or in a subagent it starts is approved the moment it is raised, cards already waiting included, the owner's hard rules on the sandbox and on their computers too. A card whose consequence reaches other conversations (restarting the sandbox) and one addressed to a named person still wait, and nothing the owner's policy refuses is allowed. Listed and taken back under Access ▸ Allowed too.",
        })
        .meta({ floor: "maintainer", control: "never", panel: false, extension: false })
        .input(AgentAutoApproveSchema)
        .output(z.object({ agents: z.array(AgentSummarySchema).describe("Each conversation named, as its card reads with the mark on or off.") })),
    // Legal for a workspace conversation too, and only between turns in effect: a turn starting ends the hold.
    keepWarm: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/keep-warm",
            summary: "Keep this conversation's prompt cache warm while it sits idle",
            description:
                "Re-reads the conversation's cached context shortly before the provider would drop it, until the time asked for, so picking it back up costs a cache read instead of re-sending everything. Each refresh is a forked, unsaved request that adds nothing to the conversation. Stops by itself when the time runs out, when a turn starts, when the account nears its limit, or when the prompt the next turn would send has changed. Refused for a conversation whose cache is already cold or that this sandbox cannot replay. Null stops it.",
        })
        .meta({ agent: "managed", floor: "collaborator" })
        .input(AgentKeepWarmSchema)
        .output(AgentSummarySchema),
    seen: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/seen",
            summary: "Mark a conversation read",
            description:
                "Stamps your own read marker behind the unread badge on one card, on every device you use; nobody else's badge moves. Allowed while the conversation is working, and reading never counts as activity.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(AgentIdSchema)
        .output(AgentSummarySchema),
    unsent: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/unsent",
            summary: "Report that a composer holds an unsent message for a conversation",
            description:
                "For a client that keeps its drafts to itself rather than writing them with `writeDraft`: the sandbox only records since when some composer has held them, so a conversation waiting on a message nobody has sent yet is never archived for being idle. Null clears it once the message is sent or deleted. Does not count as activity. A draft written with `writeDraft` already counts.",
        })
        .meta({ floor: "collaborator" })
        .input(AgentUnsentSchema)
        .output(AgentSummarySchema),
    // The person's own unsent words, held here so every window and device opens the same composer (composer-drafts.ts).
    // Writes publish the `drafts` runtime domain, which carries no words: each window reads back only its caller's own.
    drafts: agentsRoute
        .route({
            method: "GET",
            path: "/agents/drafts",
            summary: "Your unsent composer drafts",
            description:
                "Every message you have started writing in this sandbox and not sent, one per conversation, newest first. Only yours: another member's drafts are never listed. A conversation a draft names may not exist yet.",
        })
        .meta({ floor: "collaborator", guest: true })
        .output(ComposerDraftsSchema),
    writeDraft: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/draft",
            summary: "Write your unsent message for a conversation",
            description:
                "Replaces your draft for the conversation with these words and files; empty words and no files clear it. Name the revision you edited from as `base`, and a draft written since elsewhere comes back as a conflict instead of being overwritten. Sending the message clears it (`agent.run` `draft`). Does not count as activity, and a conversation holding a draft is never archived for being idle.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(DraftWriteSchema)
        .output(DraftWrittenSchema),
    clearDraft: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/draft/clear",
            summary: "Clear your unsent message for a conversation",
            description: "Deletes your draft for the conversation, only while it is still the revision named, when one is. Clearing a draft that is already gone does nothing.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(DraftClearSchema)
        .output(DraftWrittenSchema),
    // A conversation no turn has started has no entry for `react` to mark, so its writer's marks wait beside their draft
    // (composer-drafts.ts) and move onto the card with the first turn. Floored as the draft is: a mark here is on your
    // own unsent conversation, which only someone who may start one ever holds.
    reactDraft: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/draft/react",
            summary: "Mark a conversation you have not started yet",
            description:
                "Puts your mark on a conversation no turn has started yet, or takes it back. Only you see it until the conversation's first turn, which carries your marks onto its card for everyone sharing the sandbox. Writing or clearing the draft's words leaves the marks alone. Refused for a conversation that has started: mark that one with `react`.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(AgentReactSchema)
        .output(DraftReactionsSchema),
    // A finer-grained ask (watch this, not that) goes through the chat, not a per-watch id here.
    stopWatching: agentsRoute
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/agents/{id}/stop-watching",
            summary: "Stop a conversation's condition watches",
            description:
                "Disarms this conversation's outside-condition watches, so they will not wake it. Named without a watch id it disarms all of them, because that is what the press means when it is made about a card; a press made about one watch's own row names that watch and leaves the rest armed. Nothing else about the conversation changes. The answer says whether anything was disarmed, and why not.",
        })
        .input(AgentStopWatchingSchema)
        .output(AgentStopAnswerSchema),
    stopJob: agentsRoute
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/agents/{id}/stop-job",
            summary: "Stop one of a conversation's background jobs",
            description:
                "Ends a command this conversation left running: the server it handed over, or the build it is waiting on. The watch that would have woken the conversation on its exit is disarmed first, so stopping it wakes nothing. Stopping a job that already ended is not an error: the answer says nothing was stopped, and why.",
        })
        .input(AgentStopJobSchema)
        .output(AgentStopAnswerSchema),
    stopFamily: agentsRoute
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/agents/{id}/stop-family",
            summary: "Stop a conversation and everything it started",
            description:
                "Stops this conversation's running turn, the workflow runs it started, and the work of every agent below it: their running turns, their starts still waiting and the re-runs the sandbox booked for them, and their own workflow runs. Stopped this way, none of their endings wakes the conversation, so nothing starts again by itself. Their conversations and what they wrote stay. Naming a workflow run stops only that run and the agents it started. Stopping what already ended is not an error.",
        })
        .input(AgentStopFamilySchema)
        .output(AgentFamilyStoppedSchema),
    seenAll: agentsRoute
        .route({
            method: "POST",
            path: "/agents/seen",
            summary: "Mark every conversation read",
            description: "Clears your unread badge on every conversation you are shown at once, and nobody else's, and hands the refreshed list back.",
        })
        .meta({ floor: "collaborator", guest: true })
        .output(AgentsListSchema),
    diff: agentsRoute
        .route({
            method: "GET",
            path: "/agents/{id}/diff",
            summary: "Everything a conversation has changed",
            description:
                "One flat set of changed files per repo, measured against where each repo stood when the conversation started, with every file flagged as already merged or not. Not the staged-and-unstaged shape a working copy has, because nobody ever checks this branch out to stage into it.",
        })
        .input(AgentIdSchema)
        .output(AgentChangesSchema),
    // For a press that needs only the verdict (asking the agent to resolve), without waiting on the review's per-file
    // line counts, which on a branch of hundreds of files take tens of seconds.
    conflicts: agentsRoute
        .route({
            method: "GET",
            path: "/agents/{id}/conflicts",
            summary: "Why a conversation's last merge refused",
            description:
                "What still blocks the conversation's last refused merge, checked again against your workspace as it stands now. Returns the same `conflicts` the full change list carries, without the change list itself. Empty when nothing refused, or when what refused before has since stopped being in the way.",
        })
        .input(AgentIdSchema)
        .output(AgentConflictsSchema),
    // A fix pressed while the conversation's turn runs, which the sandbox asks once that turn ends.
    ...agentsLongLivedContract,
    ...agentsQueuedFixContract,
    ...agentsUndoContract,
    // Costs a `git log` per repo: ask only once `diff` reports something absorbed. Reading a file here reuses
    // `fileDiff`.
    history: agentsRoute
        .route({
            method: "GET",
            path: "/agents/{id}/history",
            summary: "Where a conversation's committed work lives",
            description:
                "The commits in your own history that carry this conversation's work, with the files each one brought. Use it when the change list is empty or short because you already committed what it wrote: those files are not differences against the main line any more, so they are not in the review, and this is where they went.",
        })
        .input(AgentIdSchema)
        .output(AgentHistorySchema),
    fileDiff: agentsRoute
        .route({
            method: "GET",
            path: "/agents/{id}/{repo}/file-diff",
            summary: "One file's before and after in a conversation's work",
            description: "Both sides of a single file: what it held when the conversation started and what it holds on its branch now.",
        })
        .input(AgentFileDiffQuerySchema)
        .output(FileDiffSchema),
    // A read, asked by POST for the length of its list, so its floor is a read's.
    fileDiffs: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/{repo}/file-diffs",
            summary: "Several files' before and after in a conversation's work",
            description:
                "What the single-file call answers, for many files at once, so a review can have the diffs ready before somebody opens one. Bounded by size: a file too large to send among others comes back without its diff, and a full answer stops early.",
        })
        .meta({ floor: "viewer", control: "read" })
        .input(AgentFileDiffsSchema)
        .output(FileDiffsSchema),
    // Stages rather than commits: the next capture commits it like the rest of the work, with nothing to unwind if the
    // conversation's next turn moves it.
    includeScratch: agentsRoute
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/agents/{id}/scratch/include",
            summary: "Carry files set aside as scratch with a conversation's work",
            description:
                "Takes files the review lists as scratch and adds them to the conversation's work, so the next merge carries them like any other file. For the file that only looked like scratch. Refused for a checkout of its own, which no merge can carry, while a turn is running, and for a path that is not scratch right now.",
        })
        .input(AgentScratchSchema)
        .output(OkSchema),
    deleteScratch: agentsRoute
        .meta({ agent: "card" })
        .route({
            method: "POST",
            path: "/agents/{id}/scratch/delete",
            summary: "Delete a conversation's scratch",
            description:
                "Removes files the review lists as scratch from the conversation's copy. Nothing else is touched, and nothing of it was ever merged. Refused while a turn is running, and for a path that is not scratch right now.",
        })
        .input(AgentScratchSchema)
        .output(OkSchema),
    // Copied, never staged: an ignored file is ignored for a reason (a render past GitHub's file limit), so it reaches
    // the owner's tree beside git rather than through it.
    copyIgnored: agentsRoute
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/agents/{id}/ignored/copy",
            summary: "Copy files your .gitignore excludes from a conversation's copy into your tree",
            description:
                "Takes files the review lists as ignored and copies each to the same path in your tree, making the folders it needs and replacing a different file already there. Nothing is staged or committed, and the conversation's copy keeps its own. Refused while a turn is running, for a path that leaves the repository, and for a path that is not an ignored file the conversation wrote. A file your tree already holds as it is is left alone.",
        })
        .input(AgentIgnoredSchema)
        .output(OkSchema),
    // A turn that ran `git init` inside its copy left its work in a repository no land carries (TurnReach.stranded).
    settleClone: agentsRoute
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/agents/{id}/clones/settle",
            summary: "Fold a conversation's clone of its own into its repository, or make it a workspace repository",
            description:
                "Settles a repository the conversation created or cloned inside its own copy, which no land carries. `fold` removes the clone's `.git` so its files become ordinary work of the repository around it and land with the rest; a clone holding commits is folded only when `dropCommits` names their count, since that history goes. `adopt` moves the clone into your workspace at the same folder as a repository of its own, its `.git` and every file git does not ignore, and takes it out of the conversation's copy; refused where your workspace already has that folder. Refused while a turn is running or landing, and for a folder that is not a clone inside the conversation's copy.",
        })
        .input(AgentCloneSchema)
        .output(OkSchema),
    land: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/land",
            summary: "Merge a conversation's work into the workspace",
            description:
                "Brings the conversation's branches into the main tree, one repo at a time. A conflict is reported rather than raised and nothing is lost when it fails. Refused while a turn is running, and refused for a conversation that works directly in the shared tree, which has nothing to merge.",
        })
        // The irreversible press a program may hold, kept to its own rung apart from the work. A home-only member whose
        // home lands by itself may press it on that home alone (agents.routes.ts).
        .meta({ agent: "managed", control: "land", home: "land" })
        .input(AgentLandSchema)
        .output(LandResultSchema),
    // Stamps `AgentSummarySchema.landRequested` with the caller's identity.
    requestLand: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/request-land",
            summary: "Ask a maintainer to merge this work",
            description:
                "For a collaborator who is not allowed to merge: marks the conversation as waiting for review, with who asked. The request shows on every maintainer's board and clears when somebody merges or discards it.",
        })
        // A collaborator's landings are only requests.
        .meta({ floor: "collaborator" })
        .input(AgentIdSchema)
        .output(AgentSummarySchema),
    // Sets `AgentSummarySchema.owner`. Who may: the current owner (handing over), a maintainer or the sandbox owner
    // (taking over), and anyone at the driving tier when nobody owns it yet (claiming).
    assign: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/assign",
            summary: "Make a member answerable for this conversation",
            description:
                "Hands a conversation to a member: its owner is who answers its questions and who a reviewer asks about its work. Its owner may hand it to anyone; a maintainer may reassign any conversation; one nobody owns may be claimed by anyone allowed to drive agents. Refused for an address that is not a member's. Nothing about the conversation's own work changes.",
        })
        // Changing hands is driving, not shipping; the route itself decides whose hands may do it.
        .meta({ floor: "collaborator" })
        .input(AgentAssignSchema)
        .output(AgentSummarySchema),
    // Floored at viewer, unlike every other write here: marking a conversation is expression, not operating authority.
    react: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/react",
            summary: "Mark a conversation with an emoji",
            description:
                "Puts your mark on a conversation, or takes it back. Everyone sharing the sandbox sees it, with who left it, which is what makes it worth more than a private bookmark. One mark per person per emoji; nothing about the conversation's own work changes.",
        })
        .meta({ floor: "viewer", guest: true })
        .input(AgentReactSchema)
        .output(AgentSummarySchema),
    // Floored like `react`: what reaches a person's own devices is their own business, not operating authority.
    notify: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/notify",
            summary: "Choose how much of a conversation reaches you",
            description:
                "Sets how much of this conversation's news reaches your devices, your browser tab and the app's sounds: every finished turn and every card, only the cards that wait on you, or nothing. Clearing it goes back to the default, which is everything for a conversation you took part in and nothing for one you did not. Only you see your answer.",
        })
        .meta({ floor: "viewer", guest: true, guided: false })
        .input(AgentNotifySchema)
        .output(AgentSummarySchema),
    // Its own route rather than a fourth level of `notify`: it stands beside whatever level a person chose and is gone once
    // it was answered, and an app from before it would not read a level it does not know.
    tellWhenDone: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/tell-when-done",
            summary: "Be told when a conversation is next done",
            description:
                "Rings your devices for the next ending of this conversation, once, whatever else is running and however little you chose to hear. It is taken off as you are told. Only you see it.",
        })
        .meta({ floor: "viewer", guest: true, guided: false })
        .input(TellWhenDoneSchema)
        .output(AgentSummarySchema),
    discard: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/discard",
            summary: "Throw a conversation's work away",
            description:
                "Deletes the conversation's working copies, its branches and its entry. Nothing is kept. Refused while a turn is running, and refused for a conversation working in the shared tree.",
        })
        .meta({ agent: "card", control: "land" })
        .input(AgentIdSchema)
        .output(OkSchema),
    // The placement menu's "Move here" on a conversation latched to a runner (sandbox runners/move/move-here.ts).
    moveHere: agentsRoute
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/agents/{id}/move-here",
            summary: "Bring a runner conversation to this sandbox",
            description:
                "For a conversation that runs on a runner: the runner sends everything it holds of its work here (what its last turn left uncommitted, committed first), and the conversation goes on in this sandbox, in the same checkout, its next message opening a fresh session from its record. A turn its runner refused is carried on here by itself. The chat says who moved it, and an agent says why (`--why`); a turn on a runner may ask for its own conversation, moved once that turn ends. A move that would leave uncommitted work on the runner waits for a person. Refused while its turn runs, while the runner is out of reach or still holds a turn not shown here, and when the work cannot be sent; nothing moves then.",
        })
        .input(AgentIdSchema)
        .output(AgentSummarySchema),
    // For work somebody brought in themselves after a refused land: the review's "Already merged" press.
    settle: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/settle",
            summary: "Mark a conversation's held work as already merged",
            description:
                "For work brought in by hand after a land was refused (a patch applied, a merge resolved elsewhere): records it as landed where it was headed and clears the conflict report, so the card files as landed. Nothing is written into any tree, and the branch keeps every commit. Refused while a turn is running or a land is under way, and refused for a conversation working in the shared tree.",
        })
        .meta({ agent: "managed", control: "land" })
        .input(AgentIdSchema)
        .output(AgentSummarySchema),
    archive: agentsRoute
        .route({
            method: "POST",
            path: "/agents/archive",
            summary: "Put conversations away",
            description:
                "The gentle counterpart to discarding. Commits whatever the conversation still has in progress onto its own branch, releases its working copy, and keeps the entry and the record. Files the branch does not take (its scratch, ignored files) are moved to the trash, where the Storage card lists them; build output and caches go with the copy. It leaves the live fleet and joins the archive. Refused for a conversation that is running, except one somebody already stopped: that is archived once the stop has finished, and reported in `failed` if it is still stopping half a minute later.",
        })
        .meta({ agent: "managed", floor: "collaborator", guest: true, guided: false })
        .input(AgentIdsSchema)
        .output(AgentsArchivedSchema),
    unarchive: agentsRoute
        .route({
            method: "POST",
            path: "/agents/unarchive",
            summary: "Bring conversations back",
            description:
                "Returns archived conversations to the live fleet. The next turn picks up a fresh working copy from the branch that was kept.",
        })
        .meta({ agent: "managed", floor: "collaborator", guest: true })
        .input(AgentIdsSchema)
        .output(AgentsMovedSchema),
    purge: agentsRoute
        .route({
            method: "POST",
            path: "/agents/purge",
            summary: "Empty the archive for good",
            description:
                "Discards every conversation already in the archive: working copies, branches and entries. The whole archive rather than a chosen few, because the archive is the pile somebody has already decided is over. A teardown that fails on one conversation leaves that one behind instead of taking the rest down with it.",
        })
        .meta({ agent: "card", control: "land" })
        .output(AgentsRemovedSchema),
};
