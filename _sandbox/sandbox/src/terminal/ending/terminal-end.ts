import { PANEL_SESSION_PREFIX } from "@intentic/sandbox-contract/session-names";
import type { Logger } from "pino";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { panesChanged } from "../pane-listing.js";
import { killTmuxSession } from "./session-kill.js";
import { settleTerminalHelpFor } from "../terminal-help.js";
import { SERVICE_SESSION_PREFIX } from "../terminal-session.js";

// HOW A TERMINAL IS ENDED, one way for `system.killTerminal` and for a close's deadline (terminal-close.ts): a tmux
// session through session-kill.ts, so nothing it ran outlives it.

// What ending a terminal reaches beyond tmux: the process manager for a `panel-*` session, so `running` unmaps at once
// rather than at its next sweep (its stop ends the panes' processes the same way), and the supervisor for a service row,
// whose name is its log view rather than a tmux session.
export interface TerminalEnding {
    readonly stopPanel: (key: string) => void | Promise<void>;
    readonly stopService: (key: string) => void;
    readonly logger: Pick<Logger, "warn">;
}

/**
 * Ends one terminal and everything it runs. Resolves once a panel's stop is done (its processes' grace included), and
 * once tmux has dropped any other session, whose leftovers are then being ended behind it. The name must already be a
 * valid session name.
 */
export const endTerminal = async (name: string, ending: TerminalEnding): Promise<void> => {
    if (name.startsWith(PANEL_SESSION_PREFIX)) {
        await ending.stopPanel(name.slice(PANEL_SESSION_PREFIX.length));
        return;
    }
    if (name.startsWith(SERVICE_SESSION_PREFIX)) {
        ending.stopService(name.slice(SERVICE_SESSION_PREFIX.length));
        return;
    }
    await killTmuxSession(name, ending.logger);
    panesChanged();
    // An agent parked on a prompt is waiting on a person; ending its session must tell it the terminal is gone.
    settleTerminalHelpFor(name);
    // Announced rather than left to the sampler: a deliberate end should vanish from every window at once.
    publishRuntimeChange("terminals");
};
