import { forkedExec } from "@intentic/base/git";
import type { Logger } from "pino";
import { endWholeSession } from "../../seams/session-processes.js";
import { isNoTmuxTarget } from "../tmux-server.js";

// KILLING A TMUX SESSION SO NOTHING IT RAN OUTLIVES IT, for every terminal the daemon ends (terminal-end.ts) and the
// process manager's panels (processes/managed-processes.ts).
//
// `kill-session` alone hangs up the pane's terminal, which reaches its shell and the job in front and nothing else: a
// turbo worker or a `bun test` worker in a process group of its own, or a dev server whose launcher exited, kept running
// after the tab was gone (2026-12-07). Every pane leads a kernel session (tmux starts each with setsid) that whatever it
// starts keeps, so the panes' first pids are read before the kill, and what is left in those sessions afterwards is
// ended by session id (seams/session-processes.ts): SIGTERM, a grace, then SIGKILL. The tab goes at once; the ladder
// runs behind it.

/** Each pane's first process in `session`: the leader of the kernel session that pane's processes keep. */
export const sessionPanePids = async (session: string): Promise<number[]> => {
    const listed = await forkedExec("tmux", ["list-panes", "-s", "-t", `=${session}:`, "-F", "#{pane_pid}"]).catch((cause: unknown) => {
        // A session that is not there has no panes, and no tmux server means no sessions at all.
        if (isNoTmuxTarget(cause)) {
            return undefined;
        }
        throw cause;
    });
    return (listed?.stdout ?? "")
        .split("\n")
        .map(Number)
        .filter((pid) => Number.isInteger(pid) && pid > 0);
};

/**
 * Kills a tmux session now and its panes' leftovers in the background: resolves once tmux has dropped the session,
 * never on the ladder, whose failure is logged rather than thrown. Killing a session already gone is a no-op.
 */
export const killTmuxSession = async (session: string, logger: Pick<Logger, "warn">): Promise<void> => {
    // A listing that failed for another reason still lets the kill go ahead: the tab goes, only the leftovers are unknown.
    const leaders = await sessionPanePids(session).catch((cause: unknown) => {
        logger.warn({ err: cause, session }, "terminals: a session's panes could not be listed, so what they leave running is not ended");
        return [];
    });
    // `=` forces an exact target match: a bare `-t web-a` would prefix-match `web-ab` once `web-a` is gone. A session
    // already gone is what the kill was for; anything else is said, and the leftovers are still ended below.
    await forkedExec("tmux", ["kill-session", "-t", `=${session}`]).catch((cause: unknown) => {
        if (!isNoTmuxTarget(cause)) {
            logger.warn({ err: cause, session }, "terminals: tmux would not kill a session");
        }
    });
    if (leaders.length > 0) {
        void Promise.all(leaders.map((leader) => endWholeSession(leader))).catch((cause: unknown) =>
            logger.warn({ err: cause, session }, "terminals: what a closed session left running could not all be ended"),
        );
    }
};
