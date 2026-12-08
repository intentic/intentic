import { execFile, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { SETTLES, stubEnv, unstubAllEnvs, waitFor } from "@intentic/testing/bun";
import { createLogger } from "../logger.js";
import { pinTmuxServer } from "./tmux-server.js";
import { createTmuxListing, createTmuxWatch, type TmuxListing, type TmuxWatch, tmuxLister } from "./tmux-watch.js";

// Against a real tmux server on the suite's private socket (fences/tmux-fence.ts's `tmux` shim): what the daemon's
// readers rely on, that tmux itself says when the sessions, panes or attached clients change, and that the watch
// survives the server dying and an agent forking a new one.

const execFileAsync = promisify(execFile);
const tmux = async (...args: string[]): Promise<string> => (await execFileAsync("tmux", args)).stdout.trim();
// A command that may fork a server: its stdio must not be held open by the daemonised server.
const tmuxDetached = (...args: string[]): void => {
    const result = spawnSync("tmux", args, { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8", timeout: 10_000 });
    if (result.error !== undefined || result.status !== 0) {
        throw new Error(`tmux ${args.join(" ")} failed: ${result.stderr.trim() || result.signal || result.status}`, { cause: result.error });
    }
};
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

let watch: TmuxWatch;
let listing: TmuxListing;
let lists = 0;
const servers: number[] = [];
let heard = 0;

const sessionsIn = async (): Promise<string[]> => [...new Set((await listing.current()).panes.map((pane) => pane.session))].toSorted();
const attached = async (): Promise<boolean> => (await listing.current()).panes.some((pane) => pane.attached);

// The pane stays up independently of the runner's default shell. Multiple arguments make tmux exec it directly.
const paneCommand = ["sleep", "300"] as const;
const newSession = (name: string): void => tmuxDetached("new-session", "-d", "-s", name, ...paneCommand);

beforeAll(async () => {
    stubEnv("LC_ALL", "C");
    await pinTmuxServer(logger);
    // The fence's private socket, as the server itself names it.
    const socket = await tmux("display", "-p", "#{socket_path}");
    const list = tmuxLister();
    watch = createTmuxWatch({ logger, socketPath: socket, onServer: (pid) => servers.push(pid) });
    listing = createTmuxListing(watch, async () => {
        lists += 1;
        return await list();
    });
    watch.onChange(() => {
        heard += 1;
    });
    watch.start();
    await waitFor(() => {
        if (heard === 0) {
            throw new Error("tmux watch did not announce its first server");
        }
    }, SETTLES);
});

afterAll(async () => {
    unstubAllEnvs();
    watch.stop();
    // The sessions the last test leaves, so a suite after this one on the same server finds it as the pin left it.
    for (const session of ["made", "watched", "agent-made", "second"]) {
        await tmux("kill-session", "-t", `=${session}`).catch((): string => "");
    }
});

test("the first arm names the server, and a listing is kept while tmux says nothing changed", async () => {
    expect(servers).toEqual([Number(await tmux("display", "-p", "#{pid}"))]);
    expect(watch.generation()).toEqual(expect.any(Number));
    const before = lists;
    expect(await sessionsIn()).toEqual([]);
    expect(await sessionsIn()).toEqual([]);
    expect(lists).toBe(before + 1);
});

test("a session made and a pane split in it are each announced, and the listing reads them", async () => {
    const before = heard;
    newSession("made");
    await waitFor(async () => {
        expect(heard).toBeGreaterThan(before);
        expect(await sessionsIn()).toEqual(["made"]);
    }, SETTLES);

    const beforeSplit = heard;
    await tmux("split-window", "-d", "-t", "=made:", ...paneCommand);
    await waitFor(async () => {
        expect(heard).toBeGreaterThan(beforeSplit);
        expect((await listing.current()).panes.filter((pane) => pane.session === "made")).toHaveLength(2);
    }, SETTLES);

    const beforeClose = heard;
    await tmux("kill-session", "-t", "=made");
    await waitFor(async () => {
        expect(heard).toBeGreaterThan(beforeClose);
        expect(await sessionsIn()).toEqual([]);
    }, SETTLES);
});

// session_activity moves on an attached client's keys, which no hook announces: the attach is, and from then on a
// reader of activity lists afresh at every read until the detach is announced too.
test("a client attaching and leaving is announced, and activity is read afresh only while one is attached", async () => {
    newSession("watched");
    await waitFor(async () => expect(await sessionsIn()).toEqual(["watched"]), SETTLES);
    await listing.activity();

    const beforeAttach = heard;
    const client = spawn("tmux", ["-C", "attach", "-t", "=watched"], { stdio: ["pipe", "ignore", "ignore"] });
    const exited = new Promise<void>((resolve) => client.once("close", () => resolve()));
    try {
        await waitFor(async () => {
            expect(client.exitCode).toBeNull();
            expect(heard).toBeGreaterThan(beforeAttach);
            expect(await attached()).toBe(true);
        }, SETTLES);
        const before = lists;
        await listing.activity();
        await listing.activity();
        expect(lists).toBe(before + 2);
    } finally {
        client.kill();
        await exited;
    }

    await waitFor(async () => expect(await attached()).toBe(false), SETTLES);
    // With nobody attached its stamps stand: two reads within one generation share a listing. (The detach's own word may
    // land after the listing that showed it, so a pair a change fell between is read again.)
    await waitFor(async () => {
        const at = watch.generation();
        const from = lists;
        await listing.activity();
        await listing.activity();
        expect(watch.generation()).toBe(at);
        expect(lists - from).toBeLessThanOrEqual(1);
    }, SETTLES);

    await tmux("kill-session", "-t", "=watched");
    await waitFor(async () => expect(await sessionsIn()).toEqual([]), SETTLES);
});

// The server an agent forks with its own `tmux new-session` after the daemon's died holds none of the daemon's hooks.
test("a server killed and forked again is found by its socket, takes the hooks again, and is named anew", async () => {
    const first = servers.at(-1);
    const before = heard;
    await tmux("kill-server");
    await waitFor(() => expect(heard).toBeGreaterThan(before), SETTLES);

    newSession("agent-made");
    // The socket may move before the new server answers: wait on the watch until it has armed on that server.
    const pid = Number(await tmux("display", "-p", "#{pid}"));
    expect(pid).not.toBe(first);
    await waitFor(async () => {
        expect(servers.at(-1)).toBe(pid);
        expect(await sessionsIn()).toEqual(["agent-made"]);
    }, SETTLES);

    const after = heard;
    newSession("second");
    await waitFor(async () => {
        expect(heard).toBeGreaterThan(after);
        expect(await sessionsIn()).toEqual(["agent-made", "second"]);
    }, SETTLES);
});
