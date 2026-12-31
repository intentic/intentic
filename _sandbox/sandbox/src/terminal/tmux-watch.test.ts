import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { createTmuxListing, createTmuxWatch, parseTmuxListing, whatStampSays } from "./tmux-watch.js";

/* The listing a reader keeps between tmux's own changes, and what a watch's arm makes of tmux's change count. */

const row = (session: string, attached = "0", pid = "41"): string => [session, "$1", "1780000000", attached, "1780000100", "", pid, "0"].join("\t");

interface World {
    generation: number | undefined;
    lists: number;
    readonly listed: [string, number][];
}

// A watch whose generation the test moves, and a tmux that counts its listings.
const world = (printed: () => string = () => `7 3\n${row("agent-a")}\n`) => {
    const state: World = { generation: 0, lists: 0, listed: [] };
    const listing = createTmuxListing(
        { generation: () => state.generation, listed: (stamp, at) => void state.listed.push([stamp, at]) },
        async () => {
            state.lists += 1;
            return printed();
        },
    );
    return { state, listing };
};

test("a listing is kept while the generation stands, and read again once it moves", async () => {
    const { state, listing } = world();
    expect((await listing.current()).panes.map((pane) => pane.session)).toEqual(["agent-a"]);
    await listing.current();
    expect(state.lists).toBe(1);
    state.generation = 1;
    await listing.current();
    expect(state.lists).toBe(2);
    // What it saw is told to the watch, so an arm printing the same count adds nothing.
    expect(state.listed).toEqual([
        ["7 3", 0],
        ["7 3", 1],
    ]);
});

test("nothing following tmux means every read lists, and a fresh read always does", async () => {
    const { state, listing } = world();
    state.generation = undefined;
    await listing.current();
    await listing.current();
    expect(state.lists).toBe(2);
    state.generation = 4;
    await listing.current();
    await listing.fresh();
    await listing.current();
    expect(state.lists).toBe(4);
});

test("activity stamps are read afresh while a client is attached, which moves them unannounced", async () => {
    let attached = "1";
    const { state, listing } = world(() => `7 3\n${row("web-1", attached)}\n`);
    await listing.activity();
    await listing.activity();
    expect(state.lists).toBe(2);
    attached = "0";
    state.generation = 1;
    await listing.activity();
    await listing.activity();
    expect(state.lists).toBe(3);
});

test("a failed listing is not kept, and an empty server's stamp alone is no panes", async () => {
    let fail = true;
    const { state, listing } = world(() => {
        if (fail) {
            throw new Error("tmux: lost server");
        }
        return "7 3\n";
    });
    await expect(listing.current()).rejects.toThrow("lost server");
    fail = false;
    expect((await listing.current()).panes).toEqual([]);
    expect(state.lists).toBe(2);
});

test("a row reads its session, owner, pid and liveness, and one missing fields is skipped", () => {
    const { stamp, panes } = parseTmuxListing(`12 \nagent-a\t$3\t1780000000\t1\t1780000100\tconv-1\t99\t1\nbroken\t$4\n`);
    expect(stamp).toBe("12");
    expect(panes).toEqual([
        { session: "agent-a", on: "owner", sessionKey: "$3@1780000000", attached: true, activity: "1780000100", owner: "conv-1", pid: 99, dead: true },
    ]);
    // The same row off the other server is another session.
    expect(parseTmuxListing(`12 \nagent-a\t$3\t1780000000\t1\t1780000100\tconv-1\t99\t1\n`, "agents").panes).toEqual([
        expect.objectContaining({ session: "agent-a", on: "agents", sessionKey: "$3@1780000000@agents" }),
    ]);
});

test("an arm's stamp is a new server, a change heard late, or nothing new", () => {
    const known = { generation: 5, serverPid: 7, armedStamp: "7 3", lastListed: { stamp: "7 4", at: 5 } };
    expect(whatStampSays("8 0", known)).toEqual({ moved: true, server: 8 });
    expect(whatStampSays("7 3", known)).toEqual({ moved: false, server: undefined });
    // Already in the listing taken at this generation.
    expect(whatStampSays("7 4", known)).toEqual({ moved: false, server: undefined });
    expect(whatStampSays("7 4", { ...known, lastListed: { stamp: "7 4", at: 4 } })).toEqual({ moved: true, server: undefined });
    expect(whatStampSays("7 5", known)).toEqual({ moved: true, server: undefined });
});

test("createTmuxWatch installs hooks on the first arm, skips them on subsequent re-arms of the same server, and re-installs if the server restarts", () => {
    const spawns: { args: readonly string[]; emitStamp: (s: string) => void; exit: (code: number) => void; killed: boolean }[] = [];
    const spawnTmux = (args: readonly string[]): ChildProcess => {
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined });
        child.stderr = Object.assign(new EventEmitter(), { setEncoding: () => undefined });
        const rec = {
            args,
            emitStamp: (s: string) => void child.stdout.emit("data", `${s}\n`),
            exit: (code: number) => void child.emit("close", code),
            killed: false,
        };
        child.kill = () => {
            rec.killed = true;
            return true;
        };
        spawns.push(rec);
        return child as unknown as ChildProcess;
    };
    const watch = createTmuxWatch({ logger: { warn: () => undefined }, spawnTmux, watchDir: () => () => undefined });
    watch.start();
    // First arm must install all hooks.
    expect(spawns).toHaveLength(1);
    expect(spawns[0]!.args).toContain("set-hook");
    spawns[0]!.emitStamp("42 1");
    spawns[0]!.exit(0);
    // Second arm on same server pid 42 skips set-hook.
    expect(spawns).toHaveLength(2);
    expect(spawns[1]!.args).not.toContain("set-hook");
    expect(spawns[1]!.args).toContain("wait-for");
    // If a new server pid 99 answers a fast arm, it kills the fast waiter and immediately re-arms with hooks.
    spawns[1]!.emitStamp("99 0");
    expect(spawns[1]!.killed).toBe(true);
    expect(spawns).toHaveLength(3);
    expect(spawns[2]!.args).toContain("set-hook");
    watch.stop();
});
