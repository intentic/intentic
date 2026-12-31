import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { pollUntil } from "@intentic/base/async";
import { parseProcStat } from "@intentic/base/proc-stat";
import { packageRoot } from "@intentic/constants/node";
import { TMUX_SERVERS_ENV } from "@intentic/sandbox-contract/netd-wire";
import { requires } from "@intentic/testing/requires";
import { createLogger } from "../../logger.js";
import { killStaleManagedSessions } from "../../processes/managed-processes.js";
import { tmuxListing } from "../tmux-watch.js";
import { keepTmuxServers, type LostSession } from "./server-keeper.js";
import { serverOf, tmuxOf } from "./session-server.js";
import { AGENTS_TMUX, AGENTS_TMUX_ENV, parkAgentsApart, type TmuxServer, tmuxOn } from "./tmux-servers.js";

// Two real tmux servers (the fence's private ones), the real bin/tmux-run and the keeper: what a server's death takes with
// it, what stands again, and who is told.

const tmuxThere = requires(process.platform === "linux" && Bun.which("tmux", { PATH: process.env["PATH"] ?? "" }) !== null, "tmux and procfs");
const execFileAsync = promisify(execFile);
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const TMUX_RUN = join(packageRoot(import.meta.url), "bin", "tmux-run");

let dir: string;
let stop: (() => void) | undefined;
let lost: { readonly server: TmuxServer; readonly sessions: readonly LostSession[] }[];

const pidOf = async (server: TmuxServer): Promise<number> => Number((await tmuxOn(server, ["display-message", "-p", "#{pid}"])).stdout.trim());
const sessions = async (server: TmuxServer): Promise<string[]> =>
    (await tmuxOn(server, ["list-sessions", "-F", "#{session_name}"]).catch(() => ({ stdout: "" }))).stdout.split("\n").filter(Boolean).toSorted();
const until = (what: () => Promise<boolean>): Promise<unknown> => pollUntil(what, { intervalMs: 25, timeoutMs: 8_000 });
// Gone, or a zombie PID 1 has not collected: CI's container has one that never does.
const hasEnded = async (pid: number): Promise<boolean> => {
    const stat = await readFile(`/proc/${String(pid)}/stat`, "utf8").catch(() => undefined);
    return stat === undefined || parseProcStat(stat)?.zombie === true;
};

// An agent's command as its hook runs it, output unfiltered.
const agentRuns = async (
    command: string,
    env: Record<string, string> = {},
    session = "agent-conv",
): Promise<{ readonly code: number; readonly out: string; readonly err: string }> => {
    const { INTENTIC_TMUX_NS: _ns, INTENTIC_TMUX_SOCKET: _socket, INTENTIC_PANES_SOCKET: _door, INTENTIC_TURN_OWNER: _owner, ...base } = process.env;
    return execFileAsync("bash", [TMUX_RUN, session, command, "run"], {
        env: {
            ...base,
            INTENTIC_RUN_FILTER: "0",
            INTENTIC_RUN_SOFT_TIMEOUT_S: "0",
            INTENTIC_TERMINAL_LOGS_DIR: dir,
            INTENTIC_AGENTS_CGROUP: join(dir, "none"),
            ...env,
        },
        timeout: 20_000,
    }).then(
        ({ stdout, stderr }) => ({ code: 0, out: stdout, err: stderr }),
        (error: { code?: number; stdout?: string; stderr?: string }) => ({
            code: error.code ?? -1,
            out: error.stdout ?? "",
            err: error.stderr ?? "",
        }),
    );
};

const start = (retryAfterMs = 200): void => {
    stop = keepTmuxServers({
        logger,
        serverEnv: {},
        terminalPath: undefined,
        lost: (server, gone) => lost.push({ server, sessions: gone }),
        listAfterMs: 20,
        retryAfterMs,
    });
};

// Pinned, and the session the pin is made with gone again.
const pinned = async (server: TmuxServer): Promise<boolean> => (await pidOf(server).catch(() => 0)) > 0 && (await sessions(server)).length === 0;

const keep = async (retryAfterMs?: number): Promise<void> => {
    start(retryAfterMs);
    await until(async () => (await pinned("owner")) && (await pinned("agents")));
};

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "two-servers-"));
    lost = [];
    process.env[TMUX_SERVERS_ENV] = "1";
    parkAgentsApart();
});

afterEach(async () => {
    stop?.();
    stop = undefined;
    for (const server of ["owner", "agents"] as const) {
        const pid = await pidOf(server).catch(() => undefined);
        await tmuxOn(server, ["kill-server"]).catch(() => undefined);
        // It answers before the server is gone, and a client that comes meanwhile gets a session that goes with it.
        await until(async () => pid === undefined || (await hasEnded(pid)));
    }
    delete process.env[TMUX_SERVERS_ENV];
    delete process.env[AGENTS_TMUX_ENV];
    await rm(dir, { recursive: true, force: true });
});

test.skipIf(!tmuxThere.runs)(
    tmuxThere.title("killing either server leaves the other's sessions running, starts it again and names what went"),
    async () => {
        await keep();
        await tmuxOn("owner", ["new-session", "-d", "-s", "web-1", "sleep 600"]);
        await tmuxOn("owner", ["new-session", "-d", "-s", "panel-site", "sleep 600"]);
        await tmuxOn("agents", [
            "new-session",
            "-d",
            "-s",
            "agent-conv",
            "sleep 600",
            ";",
            "set-option",
            "-t",
            "=agent-conv:",
            "@intentic_owner",
            "conv",
        ]);
        // The names are read a moment after tmux says something changed.
        await Bun.sleep(400);

        const agents = await pidOf("agents");
        process.kill(agents, "SIGKILL");
        await until(async () => lost.length === 1);
        expect(lost).toEqual([{ server: "agents", sessions: [{ name: "agent-conv", owner: "conv", running: true }] }]);
        expect(await sessions("owner")).toEqual(["panel-site", "web-1"]);
        expect(await pidOf("agents")).not.toBe(agents);
        // The one standing in its place is followed too: a session made there is listed, on its server.
        await tmuxOn("agents", ["new-session", "-d", "-s", "agent-next", "sleep 600"]);
        await until(
            async () =>
                (await serverOf("agent-next")) === "agents" && (await tmuxListing.current()).panes.some(({ session }) => session === "agent-next"),
        );
        await Bun.sleep(400);

        const owner = await pidOf("owner");
        process.kill(owner, "SIGKILL");
        await until(async () => lost.length === 2);
        expect(lost[1]?.server).toBe("owner");
        expect(lost[1]?.sessions.map(({ name }) => name).toSorted()).toEqual(["panel-site", "web-1"]);
        expect(await sessions("agents")).toEqual(["agent-next"]);
        expect(await pidOf("owner")).not.toBe(owner);
    },
);

test.skipIf(!tmuxThere.runs)(tmuxThere.title("a server that keeps dying is started again each time, later rather than at once"), async () => {
    await keep();
    // allow(timing-hazards): three deaths one after another, not a wait: each is waited for by name, and the pause lets the keeper take up the server it just started.
    for (const round of [1, 2, 3]) {
        const pid = await pidOf("agents");
        process.kill(pid, "SIGKILL");
        await until(async () => lost.length === round);
        expect(await pidOf("agents")).not.toBe(pid);
        await Bun.sleep(100);
    }
    expect(process.env[AGENTS_TMUX_ENV]).toBe(AGENTS_TMUX);
});

test.skipIf(!tmuxThere.runs)(tmuxThere.title("a first death is answered at once however young the server, and only the next one waits"), async () => {
    await keep(60_000);
    const first = await pidOf("agents");
    process.kill(first, "SIGKILL");
    await until(async () => lost.length === 1);
    const second = await pidOf("agents");
    expect(second).not.toBe(first);

    // Time for the keeper to take up the server it just started, then for it not to start another.
    await Bun.sleep(300);
    process.kill(second, "SIGKILL");
    await Bun.sleep(1_000);
    expect(lost).toHaveLength(1);
    expect(await pidOf("agents").catch(() => 0)).toBe(0);
});

describe("an agents' server that will not start", () => {
    // A tmux ahead of the fence's that refuses to make the agents' holder session the first `times`.
    const refusing = async (times: number): Promise<() => Promise<number>> => {
        const fence = Bun.which("tmux", { PATH: process.env["PATH"] ?? "" }) ?? "tmux";
        const tried = join(dir, "tried");
        const bin = join(dir, "bin");
        await mkdir(bin);
        await writeFile(
            join(bin, "tmux"),
            `#!/bin/bash\ncase "$*" in *${AGENTS_TMUX}\\ new-session*) echo x >>${tried}; [ "$(wc -l <${tried})" -le ${String(times)} ] && exit 1 ;; esac\nexec ${fence} "$@"\n`,
            { mode: 0o755 },
        );
        process.env["PATH"] = `${bin}:${process.env["PATH"] ?? ""}`;
        return async () => (await readFile(tried, "utf8").catch(() => "")).split("\n").length - 1;
    };
    let path: string | undefined;
    beforeEach(() => {
        path = process.env["PATH"];
    });
    afterEach(() => {
        process.env["PATH"] = path;
    });

    test.skipIf(!tmuxThere.runs)(tmuxThere.title("is tried again, and agents' commands stay on it once it starts"), async () => {
        const tries = await refusing(2);
        await keep();
        expect(await tries()).toBe(3);
        expect(await pidOf("agents")).toBeGreaterThan(0);
        expect(process.env[AGENTS_TMUX_ENV]).toBe(AGENTS_TMUX);
    });

    test.skipIf(!tmuxThere.runs)(tmuxThere.title("leaves agents' commands on the owner's after the third try"), async () => {
        const tries = await refusing(1_000);
        start();
        await until(async () => process.env[AGENTS_TMUX_ENV] === undefined && (await pinned("owner")));
        expect(process.env[AGENTS_TMUX_ENV]).toBeUndefined();
        expect(await tries()).toBe(3);
        expect(await agentRuns("echo here")).toMatchObject({ code: 0, out: "here\n" });
        expect(await sessions("owner")).toEqual(["agent-conv"]);
    });
});

test.skipIf(!tmuxThere.runs)(
    tmuxThere.title("an agent's command runs on the agents' server, and says so when that server dies under it"),
    async () => {
        await keep();
        expect(await agentRuns("echo here; exit 3")).toMatchObject({ code: 3, out: "here\n" });
        expect(await sessions("agents")).toEqual(["agent-conv"]);
        expect(await sessions("owner")).toEqual([]);
        // The daemon's own runs for the owner stay with the owner's.
        expect(await agentRuns("echo job", {}, "job-check")).toMatchObject({ code: 0, out: "job\n" });
        expect(await sessions("owner")).toEqual(["job-check"]);

        const running = agentRuns("echo started; sleep 60");
        await until(async () => (await tmuxOf("agent-conv", ["list-panes", "-s", "-t", "=agent-conv", "-F", "#{pane_dead}"])).stdout.includes("0"));
        await Bun.sleep(300);
        process.kill(await pidOf("agents"), "SIGKILL");
        const ended = await running;
        expect(ended.code).toBe(1);
        expect(ended.out).toContain("started");
        expect(ended.out).toContain("the terminal server this command ran on stopped");
    },
);

test.skipIf(!tmuxThere.runs)(
    tmuxThere.title("a session with a command still running from before there were two is joined where it is, and left behind once it has none"),
    async () => {
        await keep();
        await tmuxOn("owner", ["new-session", "-d", "-s", "agent-old", "sleep 600"]);
        expect(await agentRuns("echo joined", {}, "agent-old")).toMatchObject({ code: 0, out: "joined\n" });
        expect(await serverOf("agent-old")).toBe("owner");
        expect(await sessions("agents")).toEqual([]);

        await tmuxOn("owner", ["kill-session", "-t", "=agent-old"]);
        expect(await agentRuns("echo moved", {}, "agent-old")).toMatchObject({ code: 0, out: "moved\n" });
        expect(await sessions("agents")).toEqual(["agent-old"]);
        expect(await sessions("owner")).toEqual([]);
    },
);

test.skipIf(!tmuxThere.runs)(
    tmuxThere.title("a new daemon ends an earlier one's sessions on both servers, but for the ones it was told to keep"),
    async () => {
        await keep();
        await tmuxOn("owner", ["new-session", "-d", "-s", "panel-old", "sleep 600"]);
        await tmuxOn("owner", ["new-session", "-d", "-s", "web-mine", "sleep 600"]);
        await tmuxOn("owner", ["new-session", "-d", "-s", "agent-legacy", "sleep 600"]);
        await tmuxOn("agents", ["new-session", "-d", "-s", "agent-over", "sleep 600"]);
        await tmuxOn("agents", ["new-session", "-d", "-s", "agent-kept", "sleep 600"]);
        await killStaleManagedSessions(["agent-kept"]);
        expect(await sessions("owner")).toEqual(["web-mine"]);
        expect(await sessions("agents")).toEqual(["agent-kept"]);
    },
);

test.skipIf(!tmuxThere.runs)(
    tmuxThere.title("where the agents' server will not open a window, the command runs on the owner's rather than nowhere"),
    async () => {
        // A label tmux cannot make a socket for: longer than a socket's path may be.
        const result = await agentRuns("echo anyway", { [AGENTS_TMUX_ENV]: "x".repeat(200) });
        expect(result).toMatchObject({ code: 0, out: "anyway\n" });
        expect(result.err).not.toContain("ran outside a terminal pane");
        expect(await sessions("owner")).toEqual(["agent-conv"]);
    },
);

describe("at the limit on processes", () => {
    const cgroup = async (current: string, max: string, hits: string): Promise<Record<string, string>> => {
        await writeFile(join(dir, "pids.current"), `${current}\n`);
        await writeFile(join(dir, "pids.max"), `${max}\n`);
        await writeFile(join(dir, "pids.events"), `max ${hits}\n`);
        return { INTENTIC_AGENTS_CGROUP: dir };
    };

    test.skipIf(!tmuxThere.runs)(
        tmuxThere.title("a command that failed while the limit was met is told so; one that did not fail, or met none, is not"),
        async () => {
            await keep();
            const env = await cgroup("90", "100", "4");
            const meets = `echo 'max 9' > ${join(dir, "pids.events")}; echo tried; exit 1`;
            expect((await agentRuns(meets, env)).out).toContain("reached their limit of 100 processes and threads");
            await cgroup("90", "100", "4");
            expect((await agentRuns("exit 1", env)).out).toBe("");
            expect((await agentRuns(meets.replace("exit 1", "exit 0"), env)).out).toBe("tried\n");
        },
    );

    test.skipIf(!tmuxThere.runs)(
        tmuxThere.title("a command no window can be opened for while the share is full is refused in words, not run beside it"),
        async () => {
            const env = await cgroup("100", "100", "4");
            const ran = join(dir, "ran");
            // No tmux at all, as when the server cannot fork a pane.
            const stub = join(dir, "tmux");
            await writeFile(stub, "#!/usr/bin/env bash\necho 'create window failed: fork failed: Resource temporarily unavailable' >&2\nexit 1\n", {
                mode: 0o755,
            });
            const refused = await agentRuns(`touch ${ran}`, { ...env, PATH: `${dir}:${process.env["PATH"] ?? ""}`, [AGENTS_TMUX_ENV]: AGENTS_TMUX });
            expect(refused.code).toBe(1);
            expect(refused.out).toContain("not run: agents' commands in this sandbox are at their limit of 100");
            expect(await readFile(ran, "utf8").catch(() => undefined)).toBeUndefined();
        },
    );
});
