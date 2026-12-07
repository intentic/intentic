import type { RuntimeDomain } from "@intentic/sandbox-contract/state/runtime-state";
import { waitFor, advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { createRuntimeSampler, paneFingerprint, type RuntimeProbes, subscribeRuntimeChanges } from "./runtime-watch.js";

// The bus is module-level state; every test subscribes and unsubscribes so the last unsubscribe resets pending domains,
// rate-limit stamps, and the sampler, keeping tests order-independent.

const frames: RuntimeDomain[][] = [];
const listen = (): (() => void) => {
    frames.length = 0;
    return subscribeRuntimeChanges((domains) => frames.push(domains));
};

// Each probe returns whatever the test last set via `set`.
const fakeProbes = (): RuntimeProbes & { set: (key: "terminals" | "ports", value: string) => void } => {
    const readings = new Map<string, string>([
        ["terminals", ""],
        ["ports", ""],
    ]);
    return {
        terminals: async () => readings.get("terminals") ?? "",
        ports: async () => readings.get("ports") ?? "",
        set: (key, value) => readings.set(key, value),
    };
};

afterEach(() => {
    jest.useRealTimers();
});

test("a publish reaches the stream on the next tick, and a burst arrives as one frame", async () => {
    const unsubscribe = listen();
    publishRuntimeChange("panels");
    publishRuntimeChange("terminals");
    // Nothing has gone out yet; the coalescing window turns two publishes into one frame.
    expect(frames).toHaveLength(0);
    await waitFor(() => expect(frames).toHaveLength(1));
    expect(frames[0]?.toSorted()).toEqual(["panels", "terminals"]);
    unsubscribe();
});

test("nothing is queued while no browser is connected", async () => {
    // No subscriber, so no one to be stale: a new connection re-asks every runtime-bound key anyway.
    publishRuntimeChange("browsers");
    const unsubscribe = listen();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(frames).toEqual([]);
    unsubscribe();
});

test("a chatty domain is rate-limited: the first change goes out at once, the rest coalesce", async () => {
    jest.useFakeTimers();
    const unsubscribe = listen();
    // Simulates a subagent publishing continuously (tool use, token count).
    publishRuntimeChange("subagents");
    await advanceTimersByTimeAsync(1);
    expect(frames).toEqual([["subagents"]]);

    for (let i = 0; i < 50; i++) {
        publishRuntimeChange("subagents");
    }
    await advanceTimersByTimeAsync(100);
    // Still one frame: fifty mutations inside the window cost the browsers nothing extra.
    expect(frames).toHaveLength(1);
    await advanceTimersByTimeAsync(2000);
    expect(frames).toEqual([["subagents"], ["subagents"]]);
    unsubscribe();
});

test("a discrete domain is not held up behind a chatty one's window", async () => {
    jest.useFakeTimers();
    const unsubscribe = listen();
    publishRuntimeChange("subagents");
    await advanceTimersByTimeAsync(1);
    frames.length = 0;

    // subagents is mid-window; a panel starting must not wait, or a click feels as slow as the chattiest domain.
    publishRuntimeChange("subagents", "panels");
    await advanceTimersByTimeAsync(1);
    expect(frames).toEqual([["panels"]]);
    unsubscribe();
});

test("the sampler publishes only what changed, and never on its first reading", async () => {
    const unsubscribe = listen();
    const probes = fakeProbes();
    const sampler = createRuntimeSampler(probes, 60_000);

    // The baseline is not a change: the browser that just connected has already re-asked everything.
    await sampler.sample();
    expect(frames).toEqual([]);

    probes.set("terminals", "web-a\t0\t\t1");
    await sampler.sample();
    await waitFor(() => expect(frames).toEqual([["terminals"]]));

    // A second identical reading says nothing: an idle sandbox with a tab open pushes nothing at all.
    await sampler.sample();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(frames).toEqual([["terminals"]]);
    unsubscribe();
});

// A command ending in a shell changes nothing else a tmux reading records (pane stays alive, exit status is tmux's,
// activity stamp stops moving at the prompt); the fingerprint must include the foreground command itself.
const ACTIVITY = 1_780_000_000;
const shellPane = (command: string, activity = ACTIVITY): string => `web-a1b2c3d4\t0\t\t${activity}\t${command}`;

test("a command finishing moves the fingerprint, with every other field standing still", () => {
    expect(paneFingerprint(shellPane("pnpm"))).not.toBe(paneFingerprint(shellPane("zsh")));
});

test("a running command's churn does not: busy is a flag, not the word", () => {
    // The foreground process walks pnpm → node → git; churn shouldn't bill browsers a read for an already-lit dot.
    expect(paneFingerprint(shellPane("node"))).toBe(paneFingerprint(shellPane("git")));
});

// A closed terminal waiting out its undo is off every list: what it prints meanwhile is no frame's news.
test("a session waiting out a close's undo is left out of the fingerprint", () => {
    const closing = `web-closed\t0\t\t${ACTIVITY}\tpnpm\t1780000010000`;
    expect(paneFingerprint(`${shellPane("zsh")}\n${closing}`)).toBe(paneFingerprint(shellPane("zsh")));
});

test("a new listening port refreshes the panels above it as well as the ports view", async () => {
    const unsubscribe = listen();
    const probes = fakeProbes();
    const sampler = createRuntimeSampler(probes, 60_000);
    await sampler.sample();

    // A dev server binding its port IS the panel turning healthy: panel health is read off the sockets.
    probes.set("ports", "1F90");
    await sampler.sample();
    await waitFor(() => expect(frames).toHaveLength(1));
    expect(frames[0]?.toSorted()).toEqual(["panels", "ports"]);
    unsubscribe();
});

test("a probe that cannot read its state keeps the baseline, so the failed reading publishes nothing", async () => {
    const unsubscribe = listen();
    const probes = fakeProbes();
    let broken = false;
    const sampler = createRuntimeSampler(
        {
            ...probes,
            terminals: async () => {
                if (broken) {
                    throw new Error("tmux: server exited unexpectedly");
                }
                return probes.terminals();
            },
        },
        60_000,
    );
    probes.set("terminals", "web-a\t0\t\t1");
    await sampler.sample();
    broken = true;
    await expect(sampler.sample()).rejects.toThrow("server exited unexpectedly");
    broken = false;
    await sampler.sample();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(frames).toEqual([]);
    unsubscribe();
});

test("a timed sample that keeps failing is said once per spell, and again after one that answered", async () => {
    jest.useFakeTimers();
    let broken = true;
    const said: unknown[] = [];
    const sampler = createRuntimeSampler(
        {
            terminals: async () => {
                if (broken) {
                    throw new Error("tmux: server exited unexpectedly");
                }
                return "";
            },
            ports: async () => "",
        },
        1_000,
    );
    sampler.start({
        warn: (payload: unknown) => {
            said.push(payload);
        },
    });
    await advanceTimersByTimeAsync(2_500);
    expect(said).toHaveLength(1);
    broken = false;
    await advanceTimersByTimeAsync(1_000);
    broken = true;
    await advanceTimersByTimeAsync(1_000);
    expect(said).toHaveLength(2);
    sampler.stop();
});
