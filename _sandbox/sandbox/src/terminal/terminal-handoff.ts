/* HANDING A COMMAND'S PROMPT TO THE OWNER, SAID WHEN ONE IS THERE (2026-12-04).

   Until then every turn's system prompt carried a paragraph on the terminal hand-off (`request_help` on the `terminal`
   server, guidance-reach.ts terminalFull): when a command sits at a prompt only a person can answer, hand them its
   terminal, and run such a command with `</dev/tty` since its stdin is empty. Transcripts of 917 conversations since
   11-15 held no call to the tool at all. So the shell's own answer says it instead, on the one call that needs it: a
   command handed back still running whose output tail reads like such a prompt, one the kernel says sits reading its
   terminal (input-wait.ts), or one that ended at once at such a prompt because nothing could answer it. A comparable
   harness (OpenClaw 2a8e0b3c6ed) moved its "the exit wakes you" rule from its prompt into the exec result the same way,
   and its poll calls went from 76 to 0. Said only where the turn holds the tool, by the name its tool list shows. */

/** The terminal hand-off as this turn's tool list names it, where its `terminal` server is mounted. */
export interface TerminalHandoff {
    // The tool's name as listed: `mcp__terminal__request_help`, or OpenCode's prefixed spelling.
    readonly tool: string;
    // Its schema waits behind ToolSearch, so the hint says how to load it.
    readonly deferred: boolean;
}

/** The hand-off for a turn whose tool list puts `toolPrefix` before `<server>_<tool>` (OpenCode), else `mcp__<server>__<tool>`. Pure. */
export const terminalHandoff = (toolPrefix: string | undefined, deferred: boolean): TerminalHandoff => ({
    tool: toolPrefix === undefined ? "mcp__terminal__request_help" : `${toolPrefix}terminal_request_help`,
    deferred,
});

// How many of the output's last lines are read: a prompt is the last thing a command printed before it waited or died.
const TAIL_LINES = 4;

// What a question only a person can answer looks like at the end of a line, conservatively: words that ask for a secret
// as a prompt ends, a yes/no choice, a key to press, a security key to touch, npm wanting its one-time password. Not a
// mention anywhere in a log: a test named "rejects a wrong password" passes, a line ending "Password:" does not.
const PERSON_PROMPTS: readonly RegExp[] = [
    /\b(?:password|passphrase|passcode|pin|one-time (?:password|code)|otp|verification code|security code|authentication code|2fa code|mfa code)\b[^\n]{0,60}[:?]\s*$/iu,
    /(?:\[(?:y\/n|yes\/no)\]|\((?:y\/n|yes\/no)(?:\/[^)\n]*)?\))\s*[:?]?\s*$/iu,
    /\bpress (?:enter|return|any key)\b/iu,
    /\b(?:touch|tap) (?:your|the) (?:security key|yubikey|fido|authenticator)|\bconfirm user presence\b/iu,
    /\bEOTP\b|\brequires a one-time password\b/iu,
];

// Colour and cursor codes a terminal program prints, which a prompt's line may end in.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]/gu;

// The lines the sandbox's own wrapper adds after a command's output (bin/tmux-run's `--- command still running …`,
// the output filter's `--- [exit 0, 3s] …`), which are not the command's.
const WRAPPER_LINE = /^--- /u;

/** Whether a command's output ends at a prompt only a person can answer. Pure. */
export const endsAtPersonPrompt = (output: string): boolean => {
    const lines = output
        .replaceAll(ANSI, "")
        .split(/\r?\n|\r/u)
        .map((line) => line.trimEnd())
        .filter((line) => line !== "" && !WRAPPER_LINE.test(line));
    return lines.slice(-TAIL_LINES).some((line) => PERSON_PROMPTS.some((prompt) => prompt.test(line)));
};

// The tool by name, with how to load it where it waits behind ToolSearch.
const named = ({ tool, deferred }: TerminalHandoff): string => (deferred ? `\`${tool}\` (load it first with ToolSearch \`select:${tool}\`)` : `\`${tool}\``);

/**
 * What a command still running at a prompt is told of the hand-off: `waiting` where the kernel says it sits reading its
 * terminal, so it may be a question a flag answers too; otherwise its output reads like one. Pure.
 */
export const stillRunningHint = (handoff: TerminalHandoff, waiting: boolean): string =>
    `${waiting ? "If only a person can answer it" : "Its output ends at what looks like a prompt: if only a person can answer it"} ` +
    "(a password, a one-time code, a security-key touch, a confirmation you cannot give), " +
    `${waiting ? `leave it running and hand them its terminal with ${named(handoff)} instead` : `hand them its terminal with ${named(handoff)}`}: ` +
    "say precisely what to type or do, rather than writing the command out for them to run in their own shell.";

/** What a command that ended at such a prompt is told: its stdin was empty, so the prompt read nothing and gave up. Pure. */
export const endedHint = (handoff: TerminalHandoff): string =>
    "Its output ends at a prompt only a person can answer, and a command's stdin here is empty, so a prompt that reads " +
    "stdin ends at once instead of waiting. If the owner should answer it (npm's one-time password, a passphrase), run it " +
    `again with \`</dev/tty\` so it waits at the prompt, then hand them its terminal with ${named(handoff)} and say ` +
    "precisely what to type.";
