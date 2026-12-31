import { TMUX_SERVERS_ENV } from "@intentic/sandbox-contract/netd-wire";
import { AGENTS_TMUX, AGENTS_TMUX_ENV, agentsServer, keepAgentsTogether, parkAgentsApart, serverArgs, tmuxSocketPath } from "./tmux-servers.js";
import { sessionsOn } from "./server-keeper.js";
import type { TmuxPane } from "../tmux-watch.js";

// Where a session goes, by the environment alone: the two servers apart only under a netd that can follow, and together again
// once the second will not start.

test("the two are kept apart only under a netd that says it can follow, and what is started is told by the same variable", () => {
    const older: NodeJS.ProcessEnv = {};
    parkAgentsApart(older);
    expect(older).toEqual({});
    expect(agentsServer(older)).toBe("owner");

    const env: NodeJS.ProcessEnv = { [TMUX_SERVERS_ENV]: "1" };
    parkAgentsApart(env);
    expect(env[AGENTS_TMUX_ENV]).toBe(AGENTS_TMUX);
    expect(agentsServer(env)).toBe("agents");
    keepAgentsTogether(env);
    expect(agentsServer(env)).toBe("owner");
});

test("the agents' server is reached by its label, and the owner's as tmux finds it by itself", () => {
    expect(serverArgs("owner")).toEqual([]);
    expect(serverArgs("agents")).toEqual(["-L", AGENTS_TMUX]);
    expect(tmuxSocketPath("owner", {}, 7)).toBe("/tmp/tmux-7/default");
    expect(tmuxSocketPath("agents", {}, 7)).toBe(`/tmp/tmux-7/${AGENTS_TMUX}`);
    // `-L` reads TMUX_TMPDIR and never $TMUX, which is some client's own server.
    const inside = { TMUX: "/run/other/sock,12,0", TMUX_TMPDIR: "/run/t" };
    expect(tmuxSocketPath("owner", inside, 7)).toBe("/run/other/sock");
    expect(tmuxSocketPath("agents", inside, 7)).toBe(`/run/t/tmux-7/${AGENTS_TMUX}`);
});

test("the sessions that go with a server are that server's own, each once, running while any of its panes was", () => {
    const pane = (session: string, on: TmuxPane["on"], over: Partial<TmuxPane> = {}): TmuxPane => ({
        session,
        on,
        sessionKey: session,
        attached: false,
        activity: "",
        owner: undefined,
        pid: 1,
        dead: false,
        ...over,
    });
    const panes = [
        pane("web-1", "owner"),
        pane("agent-a", "agents", { dead: true, owner: "conv-a" }),
        pane("agent-a", "agents", { owner: "conv-a" }),
        pane("agent-b", "agents", { dead: true }),
        pane("intentic-server-pin", "agents"),
    ];
    expect(sessionsOn("agents", panes)).toEqual([
        { name: "agent-a", owner: "conv-a", running: true },
        { name: "agent-b", owner: undefined, running: false },
    ]);
    expect(sessionsOn("owner", panes)).toEqual([{ name: "web-1", owner: undefined, running: true }]);
});
