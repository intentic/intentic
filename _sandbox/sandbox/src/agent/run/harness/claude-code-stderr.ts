import { withStderrTail } from "../../../engines/failure-sentences.js";
import { type OutputTail, outputTail } from "../../../runtimes/stdio/child-output.js";

// What a Claude Code turn keeps of its CLI's stderr, and the error that folds it in when the turn fails.

// Cap the stderr tail folded into an error message so a chatty failure can't flood the UI.
const STDERR_TAIL = 2000;

export interface CliStderr extends OutputTail {
    // The reason with the stderr tail folded in, so a bare exit code becomes the actual reason; folded as every loop
    // folds one, so it is never read as what the failure said (codedFailure).
    readonly failure: (reason: string) => string;
}

// Only the tail is kept while the CLI runs, since one that talks for the whole turn would otherwise grow the daemon's
// copy without end. Twice what the message folds in, so the trim before the cut finds what it would have found in the
// whole stream (unless the stream ends in more than that many characters of whitespace).
export const cliStderr = (): CliStderr => {
    const tail = outputTail(STDERR_TAIL * 2);
    return { ...tail, failure: (reason) => withStderrTail(reason, tail.text().trim().slice(-STDERR_TAIL)) };
};
