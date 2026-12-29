// HOW LONG A CALL TO A SERVER THE OWNER CONNECTED IS WAITED ON, AT EACH HOP (2026-12-28). A remote mount named no limit,
// so Claude Code cut a call whose server answers in plain JSON at its 60 s default ("The operation timed out"), as it had
// every device call (peers/device-call-deadline.ts), while the server worked on. Two limits, and the door's decides:
// 1. the door's, on the server's silence and never on the call's length: fifteen minutes in which nothing of an answer has
//    arrived, each piece that does starting it again. MCP names no length for a call, and a server that reports progress may
//    rightly take longer than any figure chosen here. One that says nothing for as long as a device's longest call is given
//    has most likely lost the call, and must not hold a turn for good: the agent then reads which server and which tool, and
//    that it may still be at it, instead of an answer or as the end of the stream that had begun (mcp-waited-answer.ts).
//    A server that has asked the person something is waiting on them, however long they take (mcp-person-asks.ts);
// 2. the agent's MCP client, on the whole call, since that is the only limit the clients take: Claude Code's `timeout` is a
//    hard one that progress does not extend. So it is a day, what a card waiting on a person is given
//    (runtimes/daemon-tools/daemon-servers.ts CARD_WAIT_MS): far past any call still talking, so the door is the one that
//    ends a call, and well inside what a timer holds (2^31 ms, about 24.8 days), past which it would fire at once.

/** How long the door waits on a connected server that says nothing. */
export const REMOTE_SILENCE_MS = 15 * 60_000;

/** What the agent's MCP client is told to wait on one such call (the mount's `timeoutMs`): in effect, on the door. */
export const REMOTE_CLIENT_TIMEOUT_MS = 24 * 3_600_000;

/** The wait on one call's answer: `signal` fires once nothing was heard for `ms`. */
export interface SilenceLimit {
    readonly signal: AbortSignal;
    // Something of the answer arrived: the wait starts again.
    readonly heard: () => void;
    // The call is over, however it ended.
    readonly stop: () => void;
}

/** `excused` says, once the time is up, whether the silence is somebody else's: the wait then starts again. */
export const silenceLimit = (ms: number, excused: () => boolean): SilenceLimit => {
    const over = new AbortController();
    const timer = setTimeout(() => {
        if (excused()) {
            timer.refresh();
        } else {
            over.abort(new Error(`nothing arrived for ${String(ms)} ms`));
        }
    }, ms);
    return {
        signal: over.signal,
        heard: () => {
            // Rearms a timer still running; one that fired stays fired.
            if (!over.signal.aborted) {
                timer.refresh();
            }
        },
        stop: () => clearTimeout(timer),
    };
};
