// A RUNNING COMMAND'S OUTPUT ON ITS WAY TO THE CARD. A `tool_call_update` replaces what its card holds, so every frame
// carries the whole output so far, and everything after it (the masking, the fold's copy, each follower's stream) costs
// that full length again. One frame per delta made n characters in k pieces cost n*k/2, and a fixed four frames a second
// still sent a 5 MB build log 240 times over a minute. So the wait grows with the output: four frames a second while it
// is short, then at most CHARS_PER_MS, and never longer than MAX_WAIT_MS, which keeps the card of a long log moving.
// What is held back here is never lost: the completion carries the whole output, or `end` answers it.

const MIN_WAIT_MS = 250;
const MAX_WAIT_MS = 5_000;
const CHARS_PER_MS = 256;

export interface RunningOutputs {
    /** Adds a piece of a command's output; answers all of it when a frame is due, undefined while one is held back. */
    readonly add: (id: string, piece: string, now?: number) => string | undefined;
    /** The command is over: answers its whole output where the last frame did not have it, undefined where it did. */
    readonly end: (id: string) => string | undefined;
}

export const runningOutputs = (): RunningOutputs => {
    const running = new Map<string, { text: string; sentAt: number | undefined; sent: number }>();
    return {
        add: (id, piece, now = Date.now()) => {
            const output = running.get(id) ?? { text: "", sentAt: undefined, sent: 0 };
            output.text += piece;
            running.set(id, output);
            const wait = Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, output.text.length / CHARS_PER_MS));
            if (output.sentAt !== undefined && now - output.sentAt < wait) {
                return undefined;
            }
            output.sentAt = now;
            output.sent = output.text.length;
            return output.text;
        },
        end: (id) => {
            const output = running.get(id);
            running.delete(id);
            return output === undefined || output.sent === output.text.length ? undefined : output.text;
        },
    };
};
