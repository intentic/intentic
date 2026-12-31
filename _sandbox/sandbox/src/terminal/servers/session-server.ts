import type { forkedExec } from "@intentic/base/git";
import { AGENT_SESSION_PREFIX } from "@intentic/sandbox-contract/session-names";
import { tmuxListing } from "../tmux-watch.js";
import { AGENTS_TMUX, agentsServer, type TmuxServer, tmuxOn, tmuxServers } from "./tmux-servers.js";

/**
 * The server a session is on: the one tmux lists it on, or, for one not there yet, the one its kind is made on. An agent's
 * session made before the servers were two is listed on the owner's until it ends, and an agent can give one it makes by
 * hand any name at all, so the name alone never says.
 */
export const serverOf = async (session: string): Promise<TmuxServer> => {
    if (tmuxServers().length === 1) {
        return "owner";
    }
    // a server that would not be listed is no reason to refuse a question about a session on the other.
    const listed = await tmuxListing.current().catch(() => undefined);
    return listed?.panes.find((pane) => pane.session === session)?.on ?? (session.startsWith(AGENT_SESSION_PREFIX) ? agentsServer() : "owner");
};

/** One tmux command about `session`, on the server it is on. */
export const tmuxOf = async (session: string, args: readonly string[], options?: Parameters<typeof forkedExec>[2]): ReturnType<typeof forkedExec> =>
    tmuxOn(await serverOf(session), args, options);

/** The server as netd is told of it (`TerminalPlan`'s `server`): undefined for the one tmux takes by itself. */
export const serverLabel = (server: TmuxServer): string | undefined => (server === "agents" ? AGENTS_TMUX : undefined);
