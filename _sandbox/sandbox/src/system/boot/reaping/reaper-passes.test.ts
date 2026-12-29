import { AGENT_SESSION_PREFIX } from "@intentic/sandbox-contract/session-names";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { pino } from "pino";
import type { TmuxRead } from "../../../terminal/terminal-session.js";
import type { TmuxListing, TmuxPane } from "../../../terminal/tmux-watch.js";
import type { ScannedProcess } from "../../resources/process-scan.js";
import { createResourceReaper, type ReaperDeps } from "../reaper.js";

/* When the reaper passes (reaper-clock.ts): on what makes something reapable (tmux changing, a run beginning),
   a minute on only while something holds, and never on a sandbox holding nothing. Whatever the kept listing finds is
   confirmed on a fresh one before anything is killed. */

const SESSION = `${AGENT_SESSION_PREFIX}gone`;

const pane = (session: string, activityAt: number): TmuxPane => ({
    session,
    sessionKey: "$1@1",
    attached: false,
    activity: String(Math.floor(activityAt / 1_000)),
    owner: undefined,
    pid: 41,
    dead: false,
});

interface World {
    current: TmuxPane[];
    fresh: TmuxPane[];
    scan: ScannedProcess[];
    live: boolean;
    readonly reads: string[];
    readonly panePidReads: (TmuxRead | undefined)[];
    readonly scans: number[];
    readonly said: string[];
    // What the daemon was told is over for good, and the browsers it had closed by then.
    readonly over: string[];
    readonly listeners: Record<"tmux" | "began", ((owner: string) => void)[]>;
}

const world = () => {
    const state: World = { current: [], fresh: [], scan: [], live: false, reads: [], panePidReads: [], scans: [], said: [], over: [], listeners: { tmux: [], began: [] } };
    const tmux: TmuxListing = {
        current: async () => {
            state.reads.push("current");
            return { server: undefined, panes: state.current };
        },
        activity: async () => ({ server: undefined, panes: state.current }),
        fresh: async () => {
            state.reads.push("fresh");
            return { server: undefined, panes: state.fresh };
        },
    };
    const deps: ReaperDeps = {
        browsers: { runningOwners: () => [], idleNames: () => [], close: async () => undefined, closeLeft: async () => 0, closeFor: async (owner) => void state.over.push(`browser ${owner}`) },
        onForcedReap: (owner) => void state.over.push(owner),
        ownerLive: () => state.live,
        ownerKnown: () => true,
        liveSessionNames: () => new Set(),
        panePids: async (read) => {
            state.panePidReads.push(read);
            return new Map();
        },
        tmux,
        scan: async () => {
            state.scans.push(Date.now());
            return state.scan;
        },
        onTmuxChange: (listener) => {
            state.listeners.tmux.push(() => listener());
            return () => undefined;
        },
        onOwnerStopped: () => () => undefined,
        onWorkBegan: (listener) => {
            state.listeners.began.push(listener);
            return () => undefined;
        },
        logger: pino({ level: "info" }, { write: (line: string) => void state.said.push(String(JSON.parse(line).msg)) }),
    };
    const reaper = createResourceReaper(deps);
    const tell = async (which: "tmux" | "began", owner = "conv-1"): Promise<void> => {
        for (const listener of state.listeners[which]) {
            listener(owner);
        }
        await advanceTimersByTimeAsync(0);
    };
    return { state, reaper, tell };
};

beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    jest.useRealTimers();
});

test("a sandbox holding nothing passes once and arms no clock, and passes again when tmux says it changed", async () => {
    const { state, reaper, tell } = world();
    reaper.start();
    await reaper.sweep();
    expect(jest.getTimerCount()).toBe(0);
    // The kept listing is enough to find nothing by.
    expect([state.reads, state.panePidReads]).toEqual([["current"], ["current"]]);
    await advanceTimersByTimeAsync(60 * 60_000);
    expect(state.scans).toHaveLength(1);
    await tell("tmux");
    expect(state.scans).toHaveLength(2);
    reaper.stop();
});

test("a run in flight keeps a minute's clock, which lets go once it no longer runs", async () => {
    const { state, reaper, tell } = world();
    reaper.start();
    state.live = true;
    await tell("began");
    expect(jest.getTimerCount()).toBe(1);
    await advanceTimersByTimeAsync(60_000);
    expect(state.scans).toHaveLength(2);
    state.live = false;
    await advanceTimersByTimeAsync(60_000);
    expect(state.scans).toHaveLength(3);
    expect(jest.getTimerCount()).toBe(0);
    reaper.stop();
});

// Agents at work change tmux on every command, several times each: every change used to be a pass of its own.
test("a minute of changes, one every half second, is a pass every ten seconds, and the last change is looked at", async () => {
    const { state, reaper, tell } = world();
    reaper.start();
    const from = Date.now();
    for (let at = 0; at < 60_000; at += 500) {
        await tell("tmux");
        await advanceTimersByTimeAsync(500);
    }
    await advanceTimersByTimeAsync(10_000);
    expect(state.scans.map((at) => (at - from) / 1_000)).toEqual([0, 10, 20, 30, 40, 50, 60]);
    // Nothing holds and nothing more changed: no clock is left.
    expect(jest.getTimerCount()).toBe(0);
    reaper.stop();
});

test("a change while a pass runs is looked at once the spacing is up, not lost and not at once", async () => {
    const { state, reaper, tell } = world();
    reaper.start();
    const sweeping = reaper.sweep();
    for (const listener of state.listeners.tmux) {
        listener("");
    }
    await sweeping;
    expect(state.scans).toHaveLength(1);
    await advanceTimersByTimeAsync(9_999);
    expect(state.scans).toHaveLength(1);
    await advanceTimersByTimeAsync(1);
    expect(state.scans).toHaveLength(2);
    await tell("began");
    expect(jest.getTimerCount()).toBe(1);
    reaper.stop();
});

test("a detached child's deadline is a pass of its own, armed for the instant it comes due", async () => {
    const { state, reaper } = world();
    const deadlineAt = Date.now() + 5 * 60_000;
    state.scan = [
        unstubbed<ScannedProcess>("process", {
            pid: 4_194_305,
            startTimeTicks: 1,
            ppid: 1,
            pgrp: 4_194_305,
            session: 0,
            owner: "conv-1",
            stamps: { detached: "watch-check", deadlineAt },
        }),
    ];
    reaper.start();
    state.live = true;
    await reaper.sweep();
    state.scan = [];
    expect(jest.getTimerCount()).toBe(1);
    await advanceTimersByTimeAsync(deadlineAt - Date.now());
    expect(state.scans).toHaveLength(1);
    // Past the deadline's slack: the pass that ends an overdue child, then nothing left to keep a clock for.
    await advanceTimersByTimeAsync(31_000);
    expect(state.scans).toHaveLength(2);
    expect(jest.getTimerCount()).toBe(0);
    reaper.stop();
});

test("a session whose clock is up on the kept listing is killed only if a fresh one agrees", async () => {
    const { state, reaper } = world();
    // An hour untouched as kept; typed into since, as tmux lists it now.
    state.current = [pane(SESSION, Date.now() - 60 * 60_000)];
    state.fresh = [pane(SESSION, Date.now())];
    reaper.start();
    await reaper.sweep();
    expect(state.reads).toEqual(["current", "fresh"]);
    expect(state.said).toEqual([]);
    // An agent's session left standing holds the minute's clock: its own idle and stop clocks announce nothing.
    expect(jest.getTimerCount()).toBe(1);
    reaper.stop();
});

test("a conversation archived or discarded is told of once what it ran has been ended, and one merely stopped is not", async () => {
    const { state, reaper } = world();
    await reaper.reapConversation("conv-1");
    expect(state.over).toEqual(["browser conv-1"]);
    await reaper.reapConversation("conv-2", { force: true });
    expect(state.over).toEqual(["browser conv-1", "browser conv-2", "conv-2"]);
});
