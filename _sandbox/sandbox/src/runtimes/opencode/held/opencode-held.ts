import type { HeldEngine } from "../../../agent/run/held/held-engine.js";
import { paneKeyOf } from "../shell/opencode-shell.js";
import { HeldSession } from "./held-session.js";
import { openCodeNow } from "./server-record.js";
import { takeUpSession } from "./take-up.js";

// OpenCode as an agent that outlives the daemon: not a program of the turn's own but one server for every turn
// (held-server.ts), so what is held of a turn is its session there (held-session.ts).

export const OPENCODE_HELD: HeldEngine = {
    name: "OpenCode",
    now: openCodeNow,
    says: () => undefined,
    past: () => ({ not: "its turns are recorded by their sessions, not by a process of their own" }),
    terminalKey: paneKeyOf,
    sessions: {
        hold: (deps) => new HeldSession(deps),
        holds: (held) => held instanceof HeldSession,
        takeUp: takeUpSession,
    },
};
