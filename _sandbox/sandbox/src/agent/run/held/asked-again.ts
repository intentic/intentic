// WHICH CALL OF ONE OF THE DAEMON'S OWN TOOLS IS MADE AGAIN where the daemon went away while it ran. One that only asks,
// shows, waits or looks is the same call made twice. Any other may have done its work, and is answered that nobody knows:
// the agent looks. Read by the daemon that takes an agent over (takeover-lines.ts) and by the program that stands before
// the daemon's door meanwhile (relay/door-relay-server.ts), so this file imports nothing.

// The servers whose tools wait on a person, show something or load tools, and the tools of others that only wait or look.
const ASKED_AGAIN: ReadonlySet<string> = new Set(["ui", "terminal", "reach", "accounts", "subagents wait", "subagents providers"]);

// The one tool of theirs that does another server's work (runtimes/daemon-tools/door-reach.ts).
const PASSES_ON = "reach call";

export const isAskedAgain = (server: unknown, tool: unknown): boolean => {
    const call = `${String(server)} ${String(tool)}`;
    return call !== PASSES_ON && (ASKED_AGAIN.has(String(server)) || ASKED_AGAIN.has(call));
};

// What a tool server of the daemon's says of a call still with it as its door closes (runtimes/daemon-tools/sdk-door.ts): the
// turn is over, or the daemon is stopping in order, and then the call is one it went away from.
export const DOOR_CLOSED = "this turn's tool server is closed";

export const UNKNOWN_OUTCOME = "The sandbox restarted while this call was running, so what it did is not known. Look at what is there before making it again.";
