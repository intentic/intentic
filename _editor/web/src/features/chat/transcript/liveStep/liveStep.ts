import { namesCommand } from "../../../../lib/toolWords/toolWords";
import { readShell, type ShellReading } from "../../tools/shell/shellOutput";

// The step a live turn is on, read for its status line (ChatTurnStatus) and for the card that shows it whole
// (LiveStepPeek). A command is read as its finished row reads it: past the `cd` it leads with, one statement per row.

export interface LiveStep {
    // The tool as the roster names it ("Bash", "Read").
    readonly tool: string;
    // What it reached for, whole and as the agent wrote it: what the card's copy press takes.
    readonly target: string;
    // The same as the one-line status draws it, past a leading `cd DIR &&`.
    readonly line: string;
    // A command's reading; undefined for any other tool, whose target is one piece of text.
    readonly shell: Pick<ShellReading, "cwd" | "rows"> | undefined;
}

export const liveStepOf = (tool: string | undefined, target: string | undefined): LiveStep | undefined => {
    if (tool === undefined || target === undefined || target.trim() === ``) {
        return undefined;
    }
    if (!namesCommand(tool)) {
        return { tool, target, line: target, shell: undefined };
    }
    const { tokens, rows, cwd } = readShell(target, ``, { failed: false, exitCode: undefined });
    return { tool, target, line: tokens.map((token) => token.text).join(``), shell: { cwd, rows } };
};
