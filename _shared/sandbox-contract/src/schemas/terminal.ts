import { z } from "zod";
import { BrowserDownloadSchema, BrowserFileChooserSchema, BrowserPermissionAskSchema, BrowserRecordingSchema } from "./browser-tools.js";
import { LinkLandingSchema, LinkWorkersSchema } from "./links.js";
import { SubagentWaitSchema } from "./subagent-wait.js";
// Every live surface the sandbox's one global panel can show: tmux sessions, plus the agent's browser (not a terminal,
// but the same question, what is running and can I look at it).
// shell: a session the user opened.
// panel: a repo's dev-server session, started via Start; running:false means untracked.
// agent: the agent's Bash commands; running:false once every pane is a finished command's dead one.
// job: work the sandbox runs to completion rather than keeps, so it stops being a tab once it ends: the terminal
// runner's flows (capability add, infra check) and the process manager's one-shot runs (install, a project's checks,
// a scaffold), whose lingering shell is what the `panel` kind above would otherwise read as an idle dev server.
// process: a managed background process, shown read-only, never as a killable tab.
export const TerminalSessionSchema = z.object({
    name: z.string().describe("Its id, and what the close route takes."),
    label: z.string().optional().describe("What to call it on screen."),
    kind: z
        .enum(["shell", "panel", "agent", "job", "process"])
        .describe(
            "What sort of thing it is: a terminal somebody opened, a repository's dev server, where an agent's commands run, a job the sandbox started, or a background process that is watched rather than typed into.",
        ),
    running: z
        .boolean()
        .describe("Whether it is alive. A finished one-shot job leaves a dead shell behind, which reads as false and is how it gets swept up."),
    activityAt: z.number().describe("When it last produced output, in milliseconds. Zero means it did not say, which is unknown rather than 1970."),
    exitCode: z.number().optional().describe("How the last thing in it ended. Absent while that pane is still alive."),
    // pane_current_command; absent at a prompt. Distinct from running, which only says the session is alive.
    command: z
        .string()
        .optional()
        .describe(
            "What is running in it right now. Absent when it is sitting at a prompt. Not a second spelling of whether it is alive: this says whether anything is happening, which is what a close button should ask about before it ends something.",
        ),
    extensionId: z.string().optional().describe("Which extension declared this process, when one did."),
    processName: z
        .string()
        .optional()
        .describe("Which of that extension's processes it is, which together with the id above addresses its start and stop routes."),
    // Agent waiting on a person (OTP, key touch, confirm); settled via POST /agent/reply. Present only while open.
    help: z
        .object({
            requestId: z.string().describe("What to send back when you answer, through the agent reply route."),
            message: z.string().describe("What the agent needs, in its own words."),
            requestedAt: z.number().describe("When it asked, in milliseconds."),
        })
        .optional()
        .describe("The agent has stopped at something only a person can clear, and is waiting at this terminal. Present only while it is waiting."),
});
export const TerminalsListSchema = z.object({
    sessions: z
        .array(TerminalSessionSchema)
        .describe("Every live surface the sandbox is holding, in one list, because the question they all answer is the same one."),
});
export type TerminalsList = z.infer<typeof TerminalsListSchema>;
export const TerminalNameParamSchema = z.object({ name: z.string().describe("Which terminal.") });
// A close the person can take back (2026-12-07): the session leaves every list at once and is ended only at `closeAt`,
// so a busy terminal closes on one press with Undo in place of a question. `reopenTerminal` before then brings it back
// untouched, its program never having been signalled.
export const TerminalCloseSchema = z.object({
    closeAt: z
        .number()
        .describe("When the terminal is ended for good, in milliseconds. Until then it is hidden but still running, and reopening brings it back as it was."),
});
export const TerminalReopenSchema = z.object({
    reopened: z.boolean().describe("It was still waiting to be ended and is back. False once it has been ended, or when it was never closed."),
});
// Force quit after a Ctrl+C the program is slow to honour: SIGKILL to the pane's foreground process group and what it
// started, the shell spared, so the tab is back at its prompt.
export const TerminalForceQuitSchema = z.object({
    killed: z.boolean().describe("Something was running in front and was killed. False when the shell was already at its prompt."),
    command: z.string().optional().describe("What was killed, by its process name."),
});
// Pane history as plain text: the browser cannot read tmux's alternate-screen scrollback any other way. `lines` bounds
// how far back to ask; `truncated` marks a request-bound stop, not history's end.
export const TerminalScrollbackQuerySchema = z.object({
    name: z.string().describe("Which terminal."),
    lines: z.coerce.number().min(1).max(100_000).default(20_000).describe("How far back to ask for. Clamped to the history that actually exists."),
});
export const TerminalScrollbackSchema = z.object({
    name: z.string().describe("Which terminal this is from."),
    // Oldest line first, wrapped lines rejoined so a copied URL or path comes back whole.
    text: z.string().describe("The history, oldest line first, with wrapped lines rejoined so a copied address or path comes back whole."),
    lines: z.number().describe("How many lines you got."),
    truncated: z.boolean().describe("It stopped because you asked for that many, not because the history ran out."),
});
export type TerminalScrollback = z.infer<typeof TerminalScrollbackSchema>;
// The Chromium the agent drives via @playwright/mcp, listed apart from terminals since it holds several pages at once,
// not one stream. `active` is the tab the window has in front, which is what its picture shows.
export const BrowserPageSchema = z.object({
    id: z
        .string()
        .describe(
            "Stable for the life of the page, which is what lets a tab survive a refresh of this list. Its address changes as the agent navigates and its position changes when a sibling closes.",
        ),
    // The page's title; absent mid-navigation, when a tab still needs to render.
    title: z.string().optional().describe("The page's title. Absent mid-navigation, which is exactly when a tab still has to be drawn."),
    url: z.string().describe("Where it is. On the browser's error page, the address that failed to load."),
    // The tab the window has in front, which its picture shows, whoever brought it there (the agent, the person, a
    // popup opening); for a finished session, the one it ended on. Exactly one page has it.
    active: z
        .boolean()
        .describe("The tab the window has in front, which is what its picture shows; for a closed browser, the one it ended on. Exactly one page has this."),
    // What a browser's own chrome says about a tab between two addresses, which the picture crops away: it turns, it
    // names the host it waits on, and it says why it gave up. All absent from a daemon older than them.
    loading: z
        .boolean()
        .optional()
        .describe("It is on its way somewhere: a navigation in flight, or its page still loading. Absent once it has finished."),
    navigation: z
        .object({
            url: z.string().describe("The address being fetched now; each redirect along the way replaces it."),
            since: z.number().describe("When the navigation set off, in milliseconds."),
        })
        .optional()
        .describe("A navigation that has set off and not arrived yet: where it is waiting, and for how long. Absent once it arrives or fails."),
    error: z
        .string()
        .optional()
        .describe("Why the last navigation failed, in the browser's own words (net::ERR_CONNECTION_TIMED_OUT), while the page shows its error page."),
    // Whether the tab's history has somewhere to go, read off Chromium after each arrival; absent from an older daemon
    // and before the first arrival, when the buttons stay as they were.
    canGoBack: z.boolean().optional().describe("Its history has a page before this one to go back to."),
    canGoForward: z.boolean().optional().describe("Its history has a page after this one to go forward to."),
    // The site's icon, fetched by the sandbox through the window itself and sent inline, so the editor draws it without
    // the person's own browser ever asking the site for anything. Absent from an older daemon.
    favicon: z
        .string()
        .optional()
        .describe(
            "The page's icon as a small data: URL, fetched inside the sandbox so drawing it asks nothing of the site. Absent when the page has none, it has not loaded yet, or its icon was too large to send.",
        ),
    // Read off Chromium's own tab state where the window can ask it (the person's own window); absent elsewhere.
    audible: z.boolean().optional().describe("It is playing sound now. Absent where the window cannot tell, and from an older daemon."),
    muted: z.boolean().optional().describe("Its sound is muted. Absent where the window cannot tell, and from an older daemon."),
});
// A tab closed in a window that is still open: what Reopen closed tab brings back, at the place it had.
export const BrowserClosedTabSchema = z.object({
    id: z.string().describe("What the reopen route takes to bring this one back rather than the newest."),
    url: z.string().describe("Where it was when it closed."),
    title: z.string().optional().describe("Its title when it closed. Absent when it had none."),
    favicon: z.string().optional().describe("Its icon when it closed, as the open tab carried it."),
    closedAt: z.number().describe("When it closed, in milliseconds."),
});
export type BrowserClosedTab = z.infer<typeof BrowserClosedTabSchema>;
export const BrowserSessionSchema = z.object({
    name: z.string().describe("Its id, and what the close route takes."),
    // Rises on every change to the window, across daemon restarts too. The same window arrives two ways, in this list
    // and on its own view socket's `state` (browser-wire): the higher `seq` is the newer. Absent from an older daemon.
    seq: z.number().optional().describe("Rises with every change to this window; of two copies of it, the one with the higher number is the newer."),
    // The pill's text: the active page's title, else its host, else which browser this is.
    label: z.string().describe("What to call it on screen: the open page's title, or its site, or which browser this is."),
    // Which MCP server drives it: the credential-free browser, or a signed-in capability's id.
    server: z
        .string()
        .describe(
            "Which browser drives it: the credential-free one, or a signed-in account's. The difference between a throwaway page and one logged in as you, which is worth saying out loud.",
        ),
    // False once the Chromium is gone; a finished session still lists briefly with the pages it had.
    running: z
        .boolean()
        .describe("Whether it is still open. A closed one is listed for a while with the pages it had, as the record of where the agent went."),
    activityAt: z.number().describe("When it last did anything, in milliseconds."),
    // When the Chromium closed; absent while running, for the "closed 20m ago" line.
    finishedAt: z.number().optional().describe("When it closed, in milliseconds. Absent while it is open."),
    // Agent stuck on a captcha, password or phone check; settled via POST /agent/reply. Present only while open.
    help: z
        .object({
            requestId: z.string().describe("What to send back when you answer, through the agent reply route."),
            message: z.string().describe("What the agent needs, in its own words."),
            requestedAt: z.number().describe("When it asked, in milliseconds."),
        })
        .optional()
        .describe(
            "The agent has hit something only a person can clear: a captcha, a password it does not hold, a check on your phone. Present only while it is waiting.",
        ),
    // A JavaScript dialog a page has open; held by the daemon for whoever answers first, the owner over the live view
    // or the agent through its tool. Present only while open.
    dialog: z
        .object({
            pageId: z.string().describe("Which page opened it."),
            kind: z.enum(["alert", "confirm", "prompt", "beforeunload"]).describe("What it asks: an alert wants dismissing, a confirm a yes or no, a prompt a text."),
            message: z.string().describe("What the page says."),
            defaultValue: z.string().optional().describe("A prompt's prefilled answer."),
        })
        .optional()
        .describe("A dialog a page has open and is waiting on. You or the agent answers it; present only while it is open."),
    // What the browser's own chrome would show and the picture never does (schemas/browser-tools.ts): the downloads of
    // the window's profile, a file a page asked for, and a permission a site asked for. Each absent when there is none,
    // and from an older daemon.
    downloads: z
        .array(BrowserDownloadSchema)
        .optional()
        .describe("This window's profile's recent downloads, newest first. Absent for a window whose downloads this browser does not keep."),
    fileChooser: BrowserFileChooserSchema.optional().describe("A page asked for files and is waiting; present only while it is."),
    permissionAsk: BrowserPermissionAskSchema.optional().describe("A site asked for a permission and is waiting on the answer; present only while it is."),
    recording: BrowserRecordingSchema.optional().describe("The window's picture is being recorded; present only while it is."),
    pages: z
        .array(BrowserPageSchema)
        .describe(
            "Every page it has open, in the order its tab strip shows them. A browser holds several at once, which is the reason it is listed apart from the terminals.",
        ),
    // Kept by the daemon per window while it runs, newest first and capped; absent when none, and from an older daemon.
    closed: z
        .array(BrowserClosedTabSchema)
        .optional()
        .describe("Tabs closed in this window while it ran, newest first: what Reopen closed tab brings back. Absent when there are none."),
    // Opened from the browser view by the person, not by an agent's tool; absent on an agent's and from an older daemon.
    own: z
        .boolean()
        .optional()
        .describe("Your own window, opened from the browser view rather than by an agent. Yours to use whenever it is open; no agent drives it."),
    // (2026-11-23) A window on one of this sandbox's runners, listed by the parent beside its own: its `name` is then
    // `<runner>~<the runner's own name>`, so the two never collide, and its view opens through `runners.openView`.
    runner: z
        .string()
        .optional()
        .describe("The runner this window is open on, for a conversation that runs there. Absent means this sandbox."),
    // The conversation whose agent opened it; the client reads that agent's turn to know whether it is driving now.
    owner: z
        .string()
        .optional()
        .describe(
            "The conversation whose agent opened it. While that conversation has a turn running the agent may act in this window at any moment; once it has not, the window is yours to use.",
        ),
});
export type BrowserPage = z.infer<typeof BrowserPageSchema>;
export type BrowserSession = z.infer<typeof BrowserSessionSchema>;
export const BrowsersListSchema = z.object({
    sessions: z.array(BrowserSessionSchema).describe("Every browser the agents have running, open or recently closed."),
});
export type BrowsersList = z.infer<typeof BrowsersListSchema>;
export const BrowserNameParamSchema = z.object({ name: z.string().describe("Which browser.") });
export const BrowserPageParamSchema = z.object({
    name: z.string().describe("Which browser."),
    pageId: z.string().describe("Which of its tabs: a page id from the roster."),
});
export const OpenBrowserInputSchema = z.object({
    url: z.string().optional().describe("Where the new tab goes. Absent opens a blank tab, the way a browser's own new tab does."),
    // (2026-11-23) The runner's own window instead, for a conversation that runs there; answered by its merged name.
    runner: z.string().optional().describe("Open the tab in this runner's own window instead of this sandbox's. Absent means this sandbox."),
});
export type OpenBrowserInput = z.infer<typeof OpenBrowserInputSchema>;
export const OpenBrowserResultSchema = z.object({
    name: z.string().describe("The window it opened in: what the browser view, the live picture and the close route take."),
    pageId: z.string().optional().describe("The tab it opened, once the window has it. Absent when the tab had not appeared in time."),
});
export type OpenBrowserResult = z.infer<typeof OpenBrowserResultSchema>;
export const ReopenBrowserPageInputSchema = z.object({
    name: z.string().describe("Which browser."),
    closedId: z.string().optional().describe("Which closed tab, from the window's `closed` list. Absent brings back the one closed last."),
});
export type ReopenBrowserPageInput = z.infer<typeof ReopenBrowserPageInputSchema>;
export const MoveBrowserPageInputSchema = z.object({
    name: z.string().describe("Which browser."),
    pageId: z.string().describe("Which of its tabs."),
    index: z.number().int().min(0).describe("Where it goes among the window's open tabs, counted from the first; past the end is the end."),
});
export type MoveBrowserPageInput = z.infer<typeof MoveBrowserPageInputSchema>;
// What a tab's own menu does to one tab, whichever window it is in and whether or not it is in front.
export const BrowserPageActionSchema = z.enum(["reload", "duplicate", "mute", "unmute"]);
export type BrowserPageAction = z.infer<typeof BrowserPageActionSchema>;
export const BrowserPageActionInputSchema = z.object({
    name: z.string().describe("Which browser."),
    pageId: z.string().describe("Which of its tabs."),
    action: BrowserPageActionSchema.describe("Reload it, open a copy of it beside it, or silence or unsilence it."),
});
export type BrowserPageActionInput = z.infer<typeof BrowserPageActionInputSchema>;
// One window on the sandbox's desktop, as its window manager lists it. The id is what /system/desktop-view takes as
// `window` to stream that window alone, and what the agent's own desktop tools name it by.
export const DesktopWindowSchema = z.object({
    id: z.string().describe("The window, as the desktop's window manager names it. Open a picture of it alone by passing this to the desktop view."),
    app: z.string().describe("The program it belongs to, as the system names it (`xterm`, `Code`), not what a person calls it."),
    title: z.string().describe("What its title bar says. Empty for a window that has none."),
    focused: z.boolean().describe("Whether it has the keyboard: typing on the desktop goes to this window."),
});
export type DesktopWindow = z.infer<typeof DesktopWindowSchema>;
// The sandbox's own desktop (desktop/agent-desktop.ts): one screen, so a state rather than a roster. `windows` is what
// tells an empty desktop from a broken picture of one, and what puts its tile on the rail; `list` is what each of them
// is, for a tab that shows one window alone.
export const DesktopStateSchema = z.object({
    running: z
        .boolean()
        .describe("Whether the desktop is up. It starts the first time anyone looks at it, you or an agent, and stays up until the sandbox restarts."),
    display: z.string().optional().describe("The X display it is, present while it runs: a program started with DISPLAY set to this opens its window there."),
    windows: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("How many windows are open on it. None is an empty desktop. Absent while it is not running, or when it has no window manager to ask."),
    list: z
        .array(DesktopWindowSchema)
        .optional()
        .describe("Each window open on it, absent when it is not running or has no window manager to ask."),
});
export type DesktopState = z.infer<typeof DesktopStateSchema>;
// (2026-11-23) The sandbox's desktop as `system.desktop` answers it: its own, and each connected runner's, for a
// conversation that runs there. A runner's picture opens through `runners.openView` with `desktop-view`.
export const RunnerDesktopSchema = z.object({
    runner: z.string().describe("The runner whose desktop this is."),
    state: DesktopStateSchema.describe("Its desktop, as the runner says."),
});
export type RunnerDesktop = z.infer<typeof RunnerDesktopSchema>;
export const SystemDesktopSchema = DesktopStateSchema.extend({
    runners: z
        .array(RunnerDesktopSchema)
        .optional()
        .describe("Each connected runner's desktop, for the conversations that run there. Absent when this sandbox has no runner connected."),
});
export type SystemDesktop = z.infer<typeof SystemDesktopSchema>;
// A subagent is any agent another agent started, and every surface shows one the same way whichever mechanism started
// it. The kind names the mechanism, never a second sort of thing:
// subagent: in-process, the runtime's own Agent/Task tool, tracked via SubagentStart/Stop hooks and task_* messages
// joined on toolUseId; it works in its parent's turn and tree, on its parent's provider.
// spawned: a full agent on any provider, started through the daemon's spawn door (agent/subagents/children.ts) as a
// conversation of its own, in its own worktree; the daemon reports its life directly, and it can outlive its parent's
// turn, be steered, and land its own work.
// id is the spawning tool call's id for an in-process one, its own conversation id for a spawned one. The kind changes
// only where its record is read from and what else can be done with it, never how it looks.
// `linked`: a task handed to another of the owner's sandboxes over a link; it runs and lands there, never in this checkout.
export const SubagentKindSchema = z.enum(["subagent", "spawned", "linked"]);
export type SubagentKind = z.infer<typeof SubagentKindSchema>;
// pending/running/blocked/paused are live, the rest terminal. Uses the SDK's own task vocabulary rather than AgentStatus.
// `blocked` is one addition: a spawned child's question/permission/plan card raises it. `paused` the other: a spawned
// child whose turn stopped at a wall the sandbox re-runs it past by itself, its report still to come.
export const SubagentStatusSchema = z.enum(["pending", "running", "blocked", "completed", "failed", "killed", "paused"]);
export type SubagentStatus = z.infer<typeof SubagentStatusSchema>;
// Whether anything checked what the subagent did, computed from its edits against the checks that ran after them; works
// on every provider. Absent means the daemon saw no tool calls from it.
// verified / failing: names the check that spoke, so a targeted test is never read as the whole suite.
// unproven: it changed code and nothing checked it.
// no-code: it edited nothing, the honest answer for a research subagent, not to be read as approval.
export const SubagentVerificationSchema = z.object({
    state: z
        .enum(["verified", "unproven", "failing", "no-code"])
        .describe(
            "Whether anything proved its work: a check passed after its last edit, it changed code and nothing checked it, a check ran and failed, or it changed no code at all.",
        ),
    paths: z.array(z.string()).optional().describe("The code files it changed, most recent last. The first few; the record holds the rest."),
    check: z
        .string()
        .optional()
        .describe(
            "The command that spoke: the one that cleared it, or the one that failed. Named rather than summarised, so a targeted test is not read as the whole suite.",
        ),
});
export type SubagentVerification = z.infer<typeof SubagentVerificationSchema>;
// Where the Claude runtime keeps an in-process subagent's own record: beside the session it ran in, under the runtime's
// own id for it. The daemon pairs the two while the subagent runs and writes them onto its delegation's card, so the
// subagent's whole run reads back from that record after a restart, when nothing in memory still knows where it is.
export const SubagentSdkRecordSchema = z.object({
    sessionId: z.string().describe("The provider session the subagent ran in."),
    agentId: z.string().describe("The runtime's own id for the subagent, which names its record beside that session."),
});
export type SubagentSdkRecord = z.infer<typeof SubagentSdkRecordSchema>;
export const SubagentSessionSchema = z.object({
    id: z
        .string()
        .describe(
            "The id of the tool call that started it (an SDK child) or the child's own conversation id (a spawned one); either way both sides already hold it, so a card links to its subagent with the id it has and the subagent points back the same way.",
        ),
    kind: SubagentKindSchema.describe(
        "How it was started: in-process by the runtime's own Agent/Task tool, spawned by the daemon as a conversation of its own, on any provider, or handed to another of the owner's sandboxes over a link, where it runs and lands. It changes where its record is read from and what else can be done with it, never what it is.",
    ),
    // The conversation whose turn started it; how a card links back to the chat it belongs to.
    conversationId: z.string().describe("The conversation whose turn started it, and the way back to the chat it belongs to."),
    // Subagent type (Explore, general-purpose) or a child's provider label; description is the one-line ask.
    agentType: z.string().optional().describe("What kind of subagent it is."),
    description: z.string().optional().describe("What it was asked to do, in one line."),
    model: z
        .string()
        .optional()
        .describe(
            "Which model it runs on: the exact id its provider served once its own record says so, where the call that started it named only an alias or nothing.",
        ),
    effort: z
        .string()
        .optional()
        .describe("How hard it was told to think: its own definition's tier, else the one it inherited from its parent's turn."),
    // Which provider serves a spawned child; an SDK subagent implies its own (its parent's).
    provider: z.string().optional().describe("Which provider serves it, for a subagent spawned across providers."),
    // How deep in the spawn tree; 1 means the turn itself started it. A subagent can itself delegate further.
    spawnDepth: z
        .number()
        .optional()
        .describe(
            "How deep in the chain it sits, where one means the turn itself started it. A subagent can start subagents, and a flat list that could not say so would read as though the turn started all of them.",
        ),
    // True when the parent kept working instead of waiting for it to finish.
    background: z
        .boolean()
        .optional()
        .describe(
            "The parent carried on working instead of waiting for it. Such a subagent is otherwise invisible until its result lands, sometimes minutes later.",
        ),
    status: SubagentStatusSchema.describe(
        "How it is going. Blocked means it needs an answer, which a parent and an operator act on differently from it simply working.",
    ),
    startedAt: z.number().describe("When it started, in milliseconds."),
    endedAt: z.number().optional().describe("When it finished, in milliseconds. Absent while it works."),
    activityAt: z.number().describe("When it last did anything, in milliseconds."),
    // What it has spent, its own count; a parent's cost and the sum of its children's are different numbers.
    tokens: z
        .number()
        .optional()
        .describe("What it has spent. Its own, so a parent's cost and the sum of its subagents' are two different true numbers."),
    toolUses: z.number().optional().describe("How many tools it has used."),
    lastTool: z.string().optional().describe("The last one it reached for."),
    // Its report: the last assistant message or task summary, what it concluded without opening the transcript.
    summary: z
        .string()
        .optional()
        .describe("Its report: what it concluded, without opening its record. The question a finished subagent gets read for."),
    error: z.string().optional().describe("Why it failed, when it did."),
    // A kind of wait a newer daemon names reads as absent, since one unknown word would refuse the whole roster.
    waits: SubagentWaitSchema.optional()
        .catch(undefined)
        .describe("On one that is pending, what it waits on, as figures to draw. Its summary says the same in words, for the agent that started it."),
    // Filled once the subagent ends; a standing read mid-work would judge a job not yet done.
    verification: SubagentVerificationSchema.optional().describe("Whether anything proved the work its report describes."),
    // A `linked` one's far end: where its conversation lives, so a row opens it there rather than here.
    linked: z
        .object({
            link: z.string().describe("The link card it went through: the agent's name for that sandbox."),
            sandbox: z.string().describe("What that sandbox is called."),
            sandboxId: z.string().optional().describe("That sandbox's id on the owner's account, when the card knows it."),
            conversationId: z.string().describe("The conversation it opened there."),
            via: z
                .literal("person")
                .optional()
                .describe(
                    "Handed over as the person the asking conversation acts for, not over a link card: that person is in the conversation there and reads it, and nothing waits for that sandbox's owner to allow it.",
                ),
            contact: z
                .string()
                .optional()
                .describe(
                    "Handed to a contact, not over a link card: the contact's id here. A task waiting for its owner is allowed on this sandbox's contact over there, on its Messages tab; `conversationId` is empty until the far side says which conversation it opened.",
                ),
            landing: LinkLandingSchema.optional().describe("Where what it changed stands over there, once it said. Absent while it runs, and when it changed nothing."),
            workers: LinkWorkersSchema.optional().describe("The subagents it started over there, as it last said."),
        })
        .optional()
        .describe("For a task handed to another sandbox: which one, and the conversation it runs in there."),
});
export type SubagentSession = z.infer<typeof SubagentSessionSchema>;
export const SubagentsListSchema = z.object({
    sessions: z
        .array(SubagentSessionSchema)
        .describe(
            "The subagents conversations the caller can see have started, in-process and spawned alike: every one still working, and the most recent that have settled. Working ones first, then the most recently active.",
        ),
});
export type SubagentsList = z.infer<typeof SubagentsListSchema>;
