import { clearTerminalHelp, raiseTerminalHelp, settleTerminalHelpFor, terminalHelpFor } from "./terminal-help.js";

// The handover's state without a tmux server. Session names are per-test since the module holds one map.

test("an ask lands on its session alone, and only its own id takes it down", () => {
    const help = { requestId: "r1", message: "npm wants the one-time password", requestedAt: 1 };
    raiseTerminalHelp("agent-he1p0001", help, () => {});
    expect(terminalHelpFor("agent-he1p0001")).toEqual(help);
    expect(terminalHelpFor("agent-somebody-else")).toBeUndefined();

    // A stale settle can never take down a newer ask on the same session.
    clearTerminalHelp("r-not-this-one");
    expect(terminalHelpFor("agent-he1p0001")).toEqual(help);
    clearTerminalHelp("r1");
    expect(terminalHelpFor("agent-he1p0001")).toBeUndefined();
});

// A parked ask waits on a person, not tmux, so killing the terminal must settle it itself, or the turn waits forever.
test("killing the session abandons its open ask once, and one with no ask is left alone", () => {
    const notes: string[] = [];
    raiseTerminalHelp("agent-he1p0002", { requestId: "r2", message: "touch the security key", requestedAt: 2 }, (note) => notes.push(note));
    settleTerminalHelpFor("agent-he1p0002");
    settleTerminalHelpFor("agent-he1p0002");
    expect(notes).toHaveLength(1);
    expect(terminalHelpFor("agent-he1p0002")).toBeUndefined();
});
