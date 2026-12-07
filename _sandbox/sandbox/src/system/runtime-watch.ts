import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RuntimeDomain } from "@intentic/sandbox-contract/state/runtime-state";
import type { Logger } from "pino";
import { onRuntimeChange, publishRuntimeChange, publishRuntimeMilestone, type RuntimeAudiences } from "../seams/runtime-feed.js";
import { recentPanes, SHARED_LISTING_MS } from "../terminal/pane-listing.js";
import { foreground, paneStates } from "../terminal/pane-state.js";
import { watchPromptSignals } from "../terminal/prompt-signal.js";
import { isNoTmuxServer } from "../terminal/tmux-server.js";

// Push feed for state with no file on disk: tmux sessions, panel servers, sockets, browsers, child turns.
// - announced: the daemon calls publishRuntimeChange itself when it changes something (seams/runtime-feed.ts)
// - announced from the shell: zsh and bash hooks report a command starting or finishing via prompt-signal.ts
// - sampled: nothing announces a pane dying or a port opening, so a sampler polls and diffs
// All three land in the same throttle; a shell's prompt signal as a milestone (seams/runtime-feed.ts), since the busy dot
// waits on it, and with it the Force quit a tab offers while its program is slow to stop.

// How often the sampled half polls; matches the managed-process sweep panel start→healthy already moves on.
const SAMPLE_MS = 2000;

/* ---- the sampled half ---- */

// A cheap fingerprint, not the answer: knowing a port changed costs two file reads, knowing who owns it walks every
// /proc fd table. The cheap half runs on a timer; the expensive half runs only when a browser asks.
export interface RuntimeProbes {
    readonly terminals: () => Promise<string>;
    readonly ports: () => Promise<string>;
}

// Bucket size for the activity stamp; output alone won't push every sample.
const ACTIVITY_BUCKET_MS = 10_000;

// Terminals list minus tmux-external fields, plus whether a foreground command is running, so a shell prompt alone
// doesn't look unchanged. Busy is a flag, not the command word, so process churn doesn't push every sample. A closed
// session waiting out its undo (terminal/ending/terminal-close.ts) is left out as the list leaves it out: its output is
// nobody's news.
export const paneFingerprint = (stdout: string): string =>
    [...paneStates(stdout)]
        .filter(([, { closeAt }]) => closeAt === undefined)
        .map(([name, { live, exitCode, activityAt, liveCommand }]) =>
            [
                name,
                live ? "live" : "dead",
                exitCode ?? "",
                Math.floor(activityAt / ACTIVITY_BUCKET_MS),
                foreground(liveCommand) === undefined ? "" : "busy",
            ].join("\t"),
        )
        .toSorted()
        .join("\n");

// One exec for the whole tmux server, shared with the managed processes' timed sweep (pane-listing.ts). No server yet means no sessions, which is a fingerprint like any other; any other
// failure rejects, so the sampler skips the tick rather than reading it as every terminal gone.
const tmuxFingerprint = async (): Promise<string> => {
    try {
        const { stdout } = await recentPanes(SHARED_LISTING_MS);
        return paneFingerprint(stdout);
    } catch (error) {
        if (isNoTmuxServer(error)) {
            return "";
        }
        throw error;
    }
};

// Listening TCP ports from procfs (st 0A is LISTEN; port is the local address's hex second half). Blind to who holds a
// port, since no view here draws that differently.
const listeningPortsFingerprint = async (procRoot = "/proc"): Promise<string> => {
    const tables = await Promise.all(["tcp", "tcp6"].map((table) => readFile(join(procRoot, "net", table), "utf8").catch(() => "")));
    const ports = new Set<string>();
    for (const table of tables) {
        for (const line of table.split("\n").slice(1)) {
            const fields = line.trim().split(/\s+/);
            const port = fields[1]?.split(":")[1];
            if (fields[3] === "0A" && port !== undefined) {
                ports.add(port);
            }
        }
    }
    return [...ports].toSorted().join(",");
};

const defaultRuntimeProbes: RuntimeProbes = {
    terminals: tmuxFingerprint,
    ports: () => listeningPortsFingerprint(),
};

// Where a timed sample's failure is said: the daemon's logger, handed in by the /events route that subscribes.
export type SampleFailed = Pick<Logger, "warn">;

// Factory so a test can supply its own probes and clock. A first reading only establishes the baseline and publishes
// nothing; a slow probe's tick is skipped rather than queued, never overlapping itself. A probe that fails rejects
// `sample` with the baseline kept, so a failed reading never reads as a change.
export const createRuntimeSampler = (probes: RuntimeProbes = defaultRuntimeProbes, intervalMs = SAMPLE_MS) => {
    const seen = new Map<string, string>();
    let sampling = false;
    let interval: ReturnType<typeof setInterval> | undefined;
    // Whether the last timed sample failed: a probe failing every tick is said once per spell, not every two seconds.
    let failing = false;

    const sample = async (): Promise<void> => {
        if (sampling) {
            return;
        }
        sampling = true;
        try {
            const [terminals, ports] = await Promise.all([probes.terminals(), probes.ports()]);
            const changed = (key: string, value: string): boolean => {
                const had = seen.get(key);
                seen.set(key, value);
                return had !== undefined && had !== value;
            };
            if (changed("terminals", terminals)) {
                publishRuntimeChange("terminals");
            }
            // One reading, two domains: a panel reports healthy off its listening socket, so a port arriving is a panel
            // settling too.
            if (changed("ports", ports)) {
                publishRuntimeChange("ports", "panels");
            }
        } finally {
            sampling = false;
        }
    };

    const tick = async (failed: SampleFailed | undefined): Promise<void> => {
        try {
            await sample();
            failing = false;
        } catch (error) {
            if (!failing) {
                failed?.warn({ err: error }, "runtime watch: a sampled probe could not read its state");
            }
            failing = true;
        }
    };

    return {
        start: (failed?: SampleFailed): void => {
            if (interval !== undefined) {
                return;
            }
            // Baseline immediately, so the first real change is caught one interval from now rather than two.
            void tick(failed);
            // allow(product-polling): nothing announces a pane dying or a port opening; sampled only while an /events connection is subscribed.
            interval = setInterval(() => void tick(failed), intervalMs);
            interval.unref();
        },
        stop: (): void => {
            if (interval !== undefined) {
                clearInterval(interval);
                interval = undefined;
            }
            // Dropped with the loop: changes while nothing's connected are covered by the next hello's re-ask; a stale
            // baseline would produce a phantom frame.
            seen.clear();
        },
        sample,
    };
};

const sampler = createRuntimeSampler();

// Shell hooks report a command's start and prompt-return, the one transition tmux itself doesn't expose; held for as long
// as anything is subscribed. A milestone, not a change: a command's start opens the terminals window, and its end, a
// moment later, would otherwise wait out the whole second of it. Only an interactive shell fires the hooks (a person's
// zsh or bash, a panel's zsh); an agent's panes run a non-interactive bash, so this is typing pace, not chatter.
let unwatchPrompts: (() => void) | undefined;
// The /events connections subscribed here; the sampler runs while there is one.
let listeners = 0;

/**
 * Subscribes a /events connection to the runtime feed. `failed` hears a sampler probe that could not read its state (the
 * sampler keeps the one it started with, the first subscriber's) and this connection's own listener throwing.
 */
export const subscribeRuntimeChanges = (
    listener: (domains: RuntimeDomain[], audiences: RuntimeAudiences) => void,
    failed?: SampleFailed,
): (() => void) => {
    const unsubscribe = onRuntimeChange(listener, failed);
    listeners += 1;
    sampler.start(failed);
    unwatchPrompts ??= watchPromptSignals(() => publishRuntimeMilestone("terminals"));
    return () => {
        unsubscribe();
        listeners -= 1;
        if (listeners === 0) {
            sampler.stop();
            unwatchPrompts?.();
            unwatchPrompts = undefined;
        }
    };
};
