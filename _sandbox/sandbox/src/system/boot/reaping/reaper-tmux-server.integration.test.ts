import { execFile, spawn, spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { parseProcStat } from "@intentic/base/proc-stat";
import { AGENT_SESSION_PREFIX } from "@intentic/sandbox-contract/session-names";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import type { Logger } from "pino";
import { workloadStamp } from "../../../seams/workload-stamp.js";
import { panePids } from "../../../terminal/terminal-session.js";
import { createResourceReaper, type ResourceReaper } from "../reaper.js";

// The tmux server every conversation's terminals are on, once a conversation's own command has forked it: it carries that
// conversation's stamp for life. On the suite's private server (fences/tmux-fence.ts).

const tmux = requires(process.platform === "linux" && Bun.which("tmux", { PATH: process.env["PATH"] ?? "" }) !== null, "tmux and procfs");
const PAST_GRACE_MS = 2 * 60_000 + 1_000;
const FORKED_IT = "conv-forked-the-server";
const NEIGHBOUR = "conv-on-the-same-server";

const execFileAsync = promisify(execFile);
const ask = async (...args: string[]): Promise<string> => (await execFileAsync("tmux", args)).stdout.trim();
const sessions = async (): Promise<string[]> => (await ask("list-sessions", "-F", "#{session_name}")).split("\n").toSorted();

// Gone, or a zombie PID 1 has not collected.
const hasEnded = async (pid: string): Promise<boolean> => {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => undefined);
    return stat === undefined || parseProcStat(stat)?.zombie === true;
};

/** A session as tmux-run makes one: by a client carrying its conversation's stamp, its owner set on the session. */
const sessionOf = (owner: string): string => {
    const name = `${AGENT_SESSION_PREFIX}${owner}`;
    const made = spawnSync("tmux", ["new-session", "-d", "-s", name, "sleep", "300", ";", "set-option", "-t", `=${name}:`, "@intentic_owner", owner], {
        env: { ...process.env, ...workloadStamp(owner) },
        stdio: ["ignore", "ignore", "pipe"],
        encoding: "utf8",
    });
    expect([made.status, made.stderr]).toEqual([0, ""]);
    return name;
};

/** A process of the conversation's in no terminal, as a finished turn leaves one behind; settles once it has exited. */
const leftBy = (owner: string): Promise<NodeJS.Signals | null> => {
    const child = spawn("sleep", ["300"], { detached: true, stdio: "ignore", env: { ...process.env, ...workloadStamp(owner) } });
    return new Promise((resolve) => child.on("exit", (_code, signal) => resolve(signal)));
};

// Only the one conversation has stopped: this suite's own processes may carry the stamp of the one it runs in.
const reaper = (): ResourceReaper =>
    createResourceReaper({
        browsers: { runningOwners: () => [], idleNames: () => [], close: async () => undefined, closeLeft: async () => 0, closeFor: async () => undefined },
        ownerLive: (owner) => owner !== FORKED_IT,
        ownerKnown: (owner) => owner === FORKED_IT || owner === NEIGHBOUR,
        liveSessionNames: () => new Set(),
        panePids,
        onTmuxChange: () => () => undefined,
        onOwnerStopped: () => () => undefined,
        logger: unstubbed<Logger>("logger", { info: () => {}, warn: (...said: unknown[]) => expect(said).toEqual([]) }),
    });

const realNow = Date.now;
let late = 0;
let clock: { readonly mockRestore: () => void };
beforeEach(() => {
    late = 0;
    clock = jest.spyOn(Date, "now").mockImplementation(() => realNow() + late);
});
afterEach(async () => {
    clock.mockRestore();
    const server = tmux.runs ? await ask("display-message", "-p", "#{pid}").catch((): string => "") : "";
    if (server !== "") {
        await ask("kill-server").catch((): string => "");
        // It answers before the server is gone, and the next test's session would go with it.
        await waitFor(async () => expect(await hasEnded(server)).toBe(true), SETTLES);
    }
});

test.skipIf(!tmux.runs)(tmux.title("a conversation that forked the tmux server stops: its leftovers go, the server and everyone's terminals stay"), async () => {
    const [mine, theirs] = [sessionOf(FORKED_IT), sessionOf(NEIGHBOUR)];
    const server = await ask("display-message", "-p", "#{pid}");
    const left = leftBy(FORKED_IT);
    const swept = reaper();
    // A first pass finds what nobody holds, and the one past its grace signals it.
    await swept.sweep();
    late += PAST_GRACE_MS;
    await swept.sweep();
    expect(await left).toBe("SIGTERM");
    expect(await ask("display-message", "-p", "#{pid}")).toBe(server);
    expect(await sessions()).toEqual([mine, theirs].toSorted());
});

test.skipIf(!tmux.runs)(tmux.title("a conversation that forked the tmux server is archived: its own terminals go, the server and the others' stay"), async () => {
    const mine = sessionOf(FORKED_IT);
    const theirs = sessionOf(NEIGHBOUR);
    const server = await ask("display-message", "-p", "#{pid}");
    const left = leftBy(FORKED_IT);
    await reaper().reapConversation(FORKED_IT, { force: true });
    expect(await left).toBe("SIGTERM");
    await waitFor(async () => expect(await sessions()).not.toContain(mine), SETTLES);
    expect(await ask("display-message", "-p", "#{pid}")).toBe(server);
    expect(await sessions()).toEqual([theirs]);
});
