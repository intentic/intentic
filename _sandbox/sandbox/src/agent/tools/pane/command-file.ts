import { constants } from "node:fs";
import { open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { COMMAND_FILE, STATUS_FILE } from "../jobs/job-files.js";
import { writeRunFiles } from "../jobs/run-files.js";

// The file a pane's shell runs an agent's command from, written the same way by every runtime whose commands run in one
// (agent-terminals.ts for the Claude Code loop and those that borrow its hook, cursor-terminal.ts, opencode-shell.ts).
//
// A command that named a stored secret holds its value here, and the dir it sits in outlives the call: a background job's,
// and that of a call that came back early, stay a day for their output (2026-12-23: 2,057 of them in one sandbox's /tmp).
// So such a file removes itself as its shell starts, which goes on reading it through the descriptor it has open, and one
// no shell ever opened is removed when a `|file` reference's would be (secrets/secret-files.ts).

const AGENT_FILE = "agent";
const UNREAD_TTL_MS = 15 * 60_000;

// Leaves the last pipeline's per-stage statuses where bin/tmux-run's pane exports INTENTIC_PIPESTATUS_FILE. An EXIT
// trap on the command's first line: its text, line numbers and exit status stay the agent's own.
export const PIPESTATUS_TRAP = `trap 'printf "%s " "\${PIPESTATUS[@]}" 2>/dev/null >"\${INTENTIC_PIPESTATUS_FILE:-/dev/null}"' EXIT; `;

/**
 * Removes a resolved command nothing will run any more: its call was refused after this was written, or it never parsed.
 * One whose run was started and has not ended still waits its turn in the heavy-command queue, and stays. Reached through
 * the dir as opened, as run-files.ts reaches every file here, so a link a fenced turn plants in its place is refused.
 */
export const removeUnread = async (dir: string): Promise<void> => {
    try {
        const opened = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        try {
            const at = `/proc/self/fd/${String(opened.fd)}`;
            const names = await readdir(at);
            if (!names.includes(COMMAND_FILE) || names.includes(STATUS_FILE)) {
                await unlink(join(at, AGENT_FILE));
            }
        } finally {
            await opened.close();
        }
    } catch {
        // allow(silent-catch): gone with its dir, or removed by its own shell, is the outcome wanted.
    }
};

/** Writes what the pane runs into the run's `dir` and answers its path: `executed`, where `said` is the agent's own text. */
export const writeAgentFile = async (dir: string, executed: string, said: string): Promise<string> => {
    const file = join(dir, AGENT_FILE);
    const resolved = executed !== said;
    await writeRunFiles(dir, [{ name: AGENT_FILE, content: `${resolved ? `rm -f -- ${shellQuote(file)}; ` : ""}${PIPESTATUS_TRAP}${executed}\n` }]);
    if (resolved) {
        setTimeout(() => void removeUnread(dir), UNREAD_TTL_MS).unref();
    }
    return file;
};
