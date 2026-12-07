import { execFile, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { createLogger } from "../logger.js";
import { pinTmuxServer } from "./tmux-server.js";
import { createTmuxListing, createTmuxWatch, type TmuxListing, type TmuxWatch, tmuxLister } from "./tmux-watch.js";

// Against a real tmux server on the suite's private socket (fences/tmux-fence.ts's `tmux` shim): what the daemon's
// readers rely on, that tmux itself says when the sessions, panes or attached clients change, and that the watch
// survives the server dying and an agent forking a new one. Every wait is on the watch's own word, none on a clock.

const execFileAsync = promisify(execFile);
const tmux = async (...args: string[]): Promise<string> => (await execFileAsync("tmux", args)).stdout.trim();
// A command that may fork a server: its stdio must not be held open by the daemonised server.
const tmuxDetached = (...args: string[]): void => {
    spawnSync("tmux", args, { stdio: "ignore" });
};
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

let watch: TmuxWatch;
let listing: TmuxListing;
let lists = 0;
const servers: number[] = [];
let heard = 0;
const changes: (() => void)[] = [];

// Resolves at the watch's next change after this call.
const nextChange = (): Promise<void> => new Promise((resolve) => changes.push(resolve));

const sessionsIn = async (): Promise<string[]> => [...new Set((await listing.current()).panes.map((pane) => pane.session))].toSorted();

beforeAll(async () => {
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
        for (const resolve of changes.splice(0)) {
            resolve();
        }
    });
    const armed = nextChange();
    watch.start();
    await armed;
});

afterAll(async () => {
    watch.stop();
    // The sessions the last test leaves, so a suite after this one on the same server finds it as the pin left it.
    for (const session of ["agent-made", "second"]) {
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
    const made = nextChange();
    tmuxDetached("new-session", "-d", "-s", "made");
    await made;
    expect(await sessionsIn()).toEqual(["made"]);

    const split = nextChange();
    await tmux("split-window", "-d", "-t", "=made:");
    await split;
    expect((await listing.current()).panes.filter((pane) => pane.session === "made")).toHaveLength(2);

    const closed = nextChange();
    await tmux("kill-session", "-t", "=made");
    await closed;
    expect(await sessionsIn()).toEqual([]);
});

// session_activity moves on an attached client's keys, which no hook announces: the attach is, and from then on a
// reader of activity lists afresh at every read until the detach is announced too.
test("a client attaching and leaving is announced, and activity is read afresh only while one is attached", async () => {
    const made = nextChange();
    tmuxDetached("new-session", "-d", "-s", "watched");
    await made;
    await listing.activity();

    const client = spawn("tmux", ["-C", "attach", "-t", "=watched"], { stdio: ["pipe", "ignore", "ignore"] });
    // An attach is announced by several hooks, each a change: wait until a listing shows it.
    while (!(await listing.current()).panes.some((pane) => pane.attached)) {
        await nextChange();
    }
    const before = lists;
    await listing.activity();
    await listing.activity();
    expect(lists).toBe(before + 2);

    client.kill();
    while ((await listing.current()).panes.some((pane) => pane.attached)) {
        await nextChange();
    }
    // With nobody attached its stamps stand: two reads within one generation share a listing. (The detach's own word may
    // land after the listing that showed it, so a pair a change fell between is read again.)
    let pair = -1;
    while (pair === -1) {
        const at = watch.generation();
        const from = lists;
        await listing.activity();
        await listing.activity();
        pair = watch.generation() === at ? lists - from : -1;
    }
    expect(pair).toBeLessThanOrEqual(1);

    const closed = nextChange();
    await tmux("kill-session", "-t", "=watched");
    await closed;
});

// The server an agent forks with its own `tmux new-session` after the daemon's died holds none of the daemon's hooks.
test("a server killed and forked again is found by its socket, takes the hooks again, and is named anew", async () => {
    const first = servers.at(-1);
    const lost = nextChange();
    await tmux("kill-server");
    await lost;

    const back = nextChange();
    tmuxDetached("new-session", "-d", "-s", "agent-made");
    await back;
    // The socket may move before the new server answers: wait on the watch until it has armed on that server.
    while (servers.at(-1) === first) {
        await nextChange();
    }
    expect(servers.at(-1)).toBe(Number(await tmux("display", "-p", "#{pid}")));
    expect(await sessionsIn()).toEqual(["agent-made"]);

    const after = heard;
    const made = nextChange();
    tmuxDetached("new-session", "-d", "-s", "second");
    await made;
    expect(heard).toBeGreaterThan(after);
    expect(await sessionsIn()).toEqual(["agent-made", "second"]);
    // A server's death, a fork and a socket-directory wake, each a real tmux process: past the default on a loaded machine.
}, 20_000);
