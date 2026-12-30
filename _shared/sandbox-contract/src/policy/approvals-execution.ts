// A held item is dated this far out (an ordinary scheduledAt), to catch a mis-click before it's public: an undo window
// like a mail client's "Undo send", long enough to see the countdown and press Stop, short enough not to be a wait.
// The row's "Start now" skips it (ApprovalsView.vue). Was 60 s until 2026-12-17: a minute with no way past it was friction.
export const APPROVAL_HOLD_MS = 10_000;

/** What the conversation of every turn the approvals queue starts is named with. */
export const APPROVAL_RUN_PREFIX = "approvals-";

/**
 * Whether a conversation is one the approvals queue opened to carry out what the owner approved. The daemon re-reads the
 * queue as its turns end, and a window opening it does not ask for a plan first: the yes was already given.
 */
export const isApprovalRun = (conversationId: string): boolean => conversationId.startsWith(APPROVAL_RUN_PREFIX);

/** What the conversation of an agent put on a failed item's cause is named with, before the failure's own digest. */
export const APPROVAL_FIX_PREFIX = "approval-fix-";

// The workspace-relative directory both prompts below name, spelled once.
const APPROVALS_DIR = ".intentic/config/approvals";

// Status bookkeeping every executing turn is told, identical across kinds so the queue reads one shape back.
// 2026-12-22: until then it told the turn to write "running", which the executor had already written, so each turn found
// its own item started and went looking for the run that died on it.
const ALREADY_RUNNING = `Its "status" is "running" and its "startedAt" is set: the queue wrote both as it started this turn.`;
const WRITE_BACK = [
    `When it is done, set "status":"done" plus "finishedAt" (epoch ms) and, where there is one, "result": the`,
    `post's URL, a confirmation number, whatever a person would want to go and look at.`,
    `If nothing went out because of something only a person can clear (a login page, a passcode, a captcha),`,
    `set "status":"blocked" plus an "error" saying what they have to clear and where, on it and on every other`,
    `one listed that meets the same thing. The queue asks them once, holds what waits behind it, and starts a`,
    `new turn when they say it is cleared.`,
    `If it failed any other way, set "status":"failed" plus "finishedAt" and two fields read by two readers.`,
    `"error" is the owner's, shown on the card: one or two plain sentences on what did not happen and why, with`,
    `no address, id, path or measurement in them. "report" is Markdown for whoever puts it right, kept folded:`,
    `the run's address, the failing step, logs, numbers, what was ruled out. Then move to the next one instead of`,
    `retrying in a loop.`,
];
// The last numbered step of each brief, its later lines indented under the number.
const writeBackStep = (number: number): readonly string[] => WRITE_BACK.map((line, at) => (at === 0 ? `${number}. ${line}` : `   ${line}`));

// What a platform's own extension says a publishing turn should know about posting there (a card's `channel.posting`,
// 2026-11-26): the Reddit rule that a comment's permalink nests the reply under that comment lived here until then.
export interface PostingNote {
    // The platform as its card names it ("Reddit").
    readonly platform: string;
    readonly note: string;
}

// Names the files directly rather than saying "go look": the daemon already decided what's due, and a re-deriving turn
// could disagree. Writes the outcome back into the same file, since that's where the queue reads it.
export const publishTurnPrompt = (posts: readonly { readonly id: string; readonly platform: string }[], notes: readonly PostingNote[] = []): string =>
    [
        `Publish these approved posts, which are due now. They live in ${APPROVALS_DIR}/, one JSON file each:`,
        ``,
        ...posts.map((post) => `- ${post.id}.json (${post.platform})`),
        ``,
        `Take them ONE AT A TIME, and for each:`,
        `1. Read the file. ${ALREADY_RUNNING}`,
        `2. Post exactly its "content": with its "title", "target" and "media", using that platform's skill.`,
        `   A "target" that is a URL means this post is a REPLY to whatever is at it: open that exact URL and`,
        `   reply where it lands, under the one comment it names if it names one.`,
        ...writeBackStep(3),
        ...(notes.length === 0 ? [] : [``, `What each platform's own extension adds:`, ...notes.map(({ platform, note }) => `- ${platform}: ${note}`)]),
        ``,
        `Never rewrite the content: the owner approved these exact words. Never touch a file not listed above.`,
    ].join(`\n`);

// Same discipline as a publish turn, but the work comes from the file, written by the agent that proposed it since this
// turn has none of that conversation. Approval covers exactly summary/details; anything more is failed, not improvised.
export const actionTurnPrompt = (actions: readonly { readonly id: string; readonly summary: string }[]): string =>
    [
        `Carry out these approved actions, which are due now. They live in ${APPROVALS_DIR}/, one JSON file each:`,
        ``,
        ...actions.map((action) => `- ${action.id}.json: ${action.summary}`),
        ``,
        `Take them ONE AT A TIME, and for each:`,
        `1. Read the file. ${ALREADY_RUNNING}`,
        `2. Do exactly what its "instructions" say. The owner approved what "summary" and "details" describe and`,
        `   nothing more: if carrying it out would need something they do not say, stop and fail it with that`,
        `   reason rather than improvising.`,
        ...writeBackStep(3),
        ``,
        `Never touch a file not listed above.`,
    ].join(`\n`);
