import { HISTORY_ROOT } from "@intentic/constants";
import type { PreparingUpdate } from "@intentic/sandbox-contract/schemas/system";
import { startUpdateDownloadFeed, type UpdateDownloadFeedDeps } from "./update-download-feed.js";

// What the machine says of the next update, pushed: every marker's change, a download only when it starts, moves to its
// next step or ends, and a download whose heartbeat stopped ending by itself once it goes stale.

const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const feed = (overrides: Partial<UpdateDownloadFeedDeps> = {}) => {
    let marker: PreparingUpdate | undefined;
    let changed: ((name: string | undefined) => void) | undefined;
    let clock = 10_000;
    const published: number[] = [];
    const stop = startUpdateDownloadFeed({
        historyRoot: HISTORY_ROOT,
        publish: () => published.push(clock),
        now: () => clock,
        // As staged-update.ts reads it: none once its heartbeat is older than the freshness window.
        read: async (_root, now) => (marker !== undefined && now - marker.at <= 40 ? marker : undefined),
        watch: (_root, onChange) => {
            changed = onChange;
            return () => undefined;
        },
        freshMs: 40,
        ...overrides,
    });
    return {
        published,
        stop,
        write: (said: PreparingUpdate | undefined, name: string | undefined) => {
            marker = said;
            changed?.(name);
        },
        tick: (ms: number) => {
            clock += ms;
        },
    };
};

const PREPARING = `update-preparing.json`;
const pulling = (at: number, percent: number): PreparingUpdate => ({ channel: `stable`, startedAt: 10_000, at, phase: `download`, percent });

test(`pushes a download's start, each new step and its end, never its heartbeats`, async () => {
    const run = feed();
    await settle();
    expect(run.published).toEqual([]);

    run.write(pulling(10_000, 5), PREPARING);
    await settle();
    expect(run.published).toHaveLength(1);

    run.write(pulling(10_000, 40), PREPARING);
    run.write(pulling(10_000, 80), PREPARING);
    await settle();
    expect(run.published).toHaveLength(1);

    run.write({ ...pulling(10_000, 100), phase: `build` }, PREPARING);
    await settle();
    expect(run.published).toHaveLength(2);

    run.write(undefined, PREPARING);
    await settle();
    expect(run.published).toHaveLength(3);
    run.stop();
});

test(`every other marker's change is news whole, and a change the platform did not name is read`, async () => {
    const run = feed();
    await settle();
    run.write(undefined, `update-staged.json`);
    run.write(undefined, `update-skip.json`);
    expect(run.published).toHaveLength(2);
    // Unnamed: pushed as any marker's change, and the download read in case it was the one.
    run.write(pulling(10_000, 5), undefined);
    await settle();
    expect(run.published).toHaveLength(4);
    run.stop();
});

// A killed `ic` cannot take its marker down: the download ends when its heartbeat goes stale, and that is pushed too.
test(`a download whose heartbeat stopped is pushed as ended once its marker goes stale`, async () => {
    const run = feed();
    await settle();
    run.write(pulling(10_000, 5), PREPARING);
    await settle();
    expect(run.published).toHaveLength(1);
    run.tick(100);
    // The stale timer is armed 40 ms past the heartbeat and a second past that.
    await settle(1_100);
    expect(run.published).toHaveLength(2);
    run.stop();
});

// The fake root's one file: the download marker, written as the test goes.
interface FakeRoot {
    marker?: PreparingUpdate;
}

test(`where the history root cannot be watched, the marker is read on a timer instead`, async () => {
    const host: FakeRoot = {};
    const published: string[] = [];
    const stop = startUpdateDownloadFeed({
        historyRoot: HISTORY_ROOT,
        publish: () => published.push(`update-download`),
        now: () => 10_000,
        read: async () => host.marker,
        watch: () => undefined,
        unwatchedPollMs: 10,
    });
    await settle();
    host.marker = pulling(10_000, 5);
    await settle(40);
    expect(published).toEqual([`update-download`]);
    stop();
});
