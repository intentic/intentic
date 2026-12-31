import { join } from "node:path";
import { forkedExec } from "@intentic/base/git";
import { TMUX_SERVERS_ENV } from "@intentic/sandbox-contract/netd-wire";

/* THE OWNER'S TERMINALS AND THE AGENTS' COMMANDS, ON A TMUX SERVER EACH (2026-12-31). One server held both, so one crash,
   or one runaway pane, ended every shell the owner had open, every dev server and every agent's command at once. The
   owner's sessions (web-, panel-, job-, and whatever a person makes) stay on the server tmux takes by itself, where every
   netd, script and `docker exec … tmux attach` already looks; the sessions agents' commands run in (agent-) are on a
   second one, reached with `tmux -L`. What an agent starts from its own shell lands there too, since tmux follows $TMUX.

   A session is on the server it was made on until it ends: one made before this version runs on where it is, and more
   commands of its conversation join it there (session-server.ts, bin/tmux-run). netd attaches the terminals, so the two are
   kept apart only under a netd that says it can be told which server a session is on (TMUX_SERVERS_ENV); under an older
   one everything stays together, as before. server-keeper.ts starts each, watches it and starts it again. */

export type TmuxServer = "owner" | "agents";

/** The agents' server, as `tmux -L` names it. */
export const AGENTS_TMUX = "intentic-agents";

// Tells bin/tmux-run, in every shell and runtime the daemon starts, which server a new agent session goes to; unset, the
// owner's. This process reads the same variable, so it and what it started never disagree.
export const AGENTS_TMUX_ENV = "INTENTIC_TMUX_SERVER";

// Whether this daemon ever kept the two apart: sessions on the agents' server are listed on after new ones stop going there.
let partedOnce = false;

/** Keeps the two apart from here on, where netd can follow; called once, before anything is spawned (daemon-env.ts). */
export const parkAgentsApart = (env: NodeJS.ProcessEnv = process.env): void => {
    if (env[TMUX_SERVERS_ENV] === "1") {
        env[AGENTS_TMUX_ENV] = AGENTS_TMUX;
        partedOnce ||= env === process.env;
    }
};

/** Sends new agent sessions to the owner's server from here on, for a sandbox where a second one will not start. */
export const keepAgentsTogether = (env: NodeJS.ProcessEnv = process.env): void => {
    delete env[AGENTS_TMUX_ENV];
};

/** The server a new session of an agent's goes to. */
export const agentsServer = (env: NodeJS.ProcessEnv = process.env): TmuxServer => (env[AGENTS_TMUX_ENV] === AGENTS_TMUX ? "agents" : "owner");

/** Every server there may be sessions on, the owner's first. */
export const tmuxServers = (env: NodeJS.ProcessEnv = process.env): readonly TmuxServer[] =>
    partedOnce || agentsServer(env) === "agents" ? ["owner", "agents"] : ["owner"];

/** What goes ahead of a tmux command to reach `server`. */
export const serverArgs = (server: TmuxServer): readonly string[] => (server === "agents" ? ["-L", AGENTS_TMUX] : []);

/** `server`'s socket, as a tmux client finds it. */
export const tmuxSocketPath = (server: TmuxServer = "owner", env: NodeJS.ProcessEnv = process.env, uid: number = process.getuid?.() ?? 0): string => {
    const inside = env["TMUX"]?.split(",")[0];
    const base = env["TMUX_TMPDIR"];
    const labelled = (label: string): string => join(base === undefined || base === "" ? "/tmp" : base, `tmux-${String(uid)}`, label);
    if (server === "agents") {
        return labelled(AGENTS_TMUX);
    }
    return inside !== undefined && inside !== "" ? inside : labelled("default");
};

/** One tmux command on `server`, from the daemon's fork broker. */
export const tmuxOn = (server: TmuxServer, args: readonly string[], options?: Parameters<typeof forkedExec>[2]): ReturnType<typeof forkedExec> =>
    forkedExec("tmux", [...serverArgs(server), ...args], options);
