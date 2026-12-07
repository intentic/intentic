import { systemContract } from "@intentic/sandbox-contract/contracts/system.contract";
import { PANEL_SESSION_PREFIX } from "@intentic/sandbox-contract/session-names";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { publishRuntimeChange, publishRuntimeMilestone } from "../seams/runtime-feed.js";
import { forceQuitSession } from "./ending/force-quit.js";
import { panesChanged } from "./pane-listing.js";
import { endTerminal, type TerminalEnding } from "./ending/terminal-end.js";
import { captureScrollback, isValidSessionName, SERVICE_SESSION_PREFIX } from "./terminal-session.js";

// What a person does to one terminal of the panel, merged into the system routes: kill it, close it with an undo, take
// the close back, force quit what it runs, read its history. The list itself is system.routes.ts's `terminals`.

type TerminalServices = Pick<Services, "logger" | "processes" | "serviceProcesses" | "terminalCloses">;

// Every name here reaches a tmux `-t` argv; validated first, so something like `-C` is never read as a flag.
const sessionNamed = (name: string): string => {
    if (!isValidSessionName(name)) {
        throw new ORPCError("BAD_REQUEST", { message: `invalid session name: ${name}` });
    }
    return name;
};

const endingOf = (services: TerminalServices): TerminalEnding => ({
    stopPanel: (key) => services.processes.stop(key),
    stopService: (key) => services.serviceProcesses.stop(key),
    logger: services.logger,
});

export const createTerminalRoutes = (services: TerminalServices) => {
    const i = implement(systemContract).$context<OrpcContext>();
    return {
        // Ends one terminal now, the way a close's deadline does (ending/terminal-end.ts): a tmux session is dropped at
        // once and what its panes leave running is ended behind it; a panel stops through the process manager, a
        // service row through the supervisor. Killing a session already gone is a silent no-op.
        killTerminal: i.killTerminal.handler(async ({ input }) => {
            const name = sessionNamed(input.name);
            // A kill overtakes a close waiting out its undo.
            services.terminalCloses.forget(name);
            const ended = endTerminal(name, endingOf(services));
            // A panel's stop waits out its processes' grace, but the manager unmapped it the moment the stop began.
            if (name.startsWith(PANEL_SESSION_PREFIX)) {
                void ended.catch((cause: unknown) => services.logger.warn({ err: cause, name }, "terminals: a panel could not be stopped"));
            } else {
                await ended;
            }
            return { ok: true };
        }),
        // The panel's x: gone from every window's list now, ended at `closeAt` unless reopened
        // (ending/terminal-close.ts). A service row is never offered a close (its stop has no undo): it is refused
        // rather than ended on the spot.
        closeTerminal: i.closeTerminal.handler(async ({ input }) => {
            const name = sessionNamed(input.name);
            if (name.startsWith(SERVICE_SESSION_PREFIX)) {
                throw new ORPCError("BAD_REQUEST", { message: `${name} is a service, which is stopped rather than closed: killTerminal stops it` });
            }
            const closeAt = await services.terminalCloses.close(name);
            panesChanged();
            // A milestone: the other windows drop the tab within a quarter second, not at the end of the throttle.
            publishRuntimeMilestone("terminals");
            return { closeAt };
        }),
        // Undo: back in every window's list as it was, if its deadline has not come.
        reopenTerminal: i.reopenTerminal.handler(async ({ input }) => {
            const reopened = await services.terminalCloses.reopen(sessionNamed(input.name));
            if (reopened) {
                panesChanged();
                publishRuntimeMilestone("terminals");
            }
            return { reopened };
        }),
        // SIGKILL to what the active pane runs in front, the shell spared (ending/force-quit.ts).
        forceQuitTerminal: i.forceQuitTerminal.handler(async ({ input }) => {
            const name = sessionNamed(input.name);
            const quit = await forceQuitSession(name);
            if (quit === undefined) {
                throw new ORPCError("NOT_FOUND", { message: `no such session: ${name}` });
            }
            if (quit.killed) {
                panesChanged();
                publishRuntimeChange("terminals");
            }
            return quit;
        }),
        // The pane's history as text.
        terminalScrollback: i.terminalScrollback.handler(async ({ input }) => {
            const name = sessionNamed(input.name);
            const captured = await captureScrollback(name, input.lines);
            if (captured === undefined) {
                throw new ORPCError("NOT_FOUND", { message: `no such session: ${name}` });
            }
            return { name, ...captured };
        }),
    };
};
