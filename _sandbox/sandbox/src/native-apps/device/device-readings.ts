import { isDeepStrictEqual } from "node:util";
import { errorMessage } from "@intentic/base/errors";
import type { DeviceAppJob, DeviceApps } from "@intentic/sandbox-contract/schemas/device-apps";
import { AppRefusal } from "../source.js";
import type { DeviceMachine } from "./device-machine.js";

/* WHAT THE SOURCE LAST HEARD FROM EACH COMPUTER (2026-12-21): its newest reading (installed_apps), the one under way,
   why the last one failed, and its jobs as last heard of, from a reading, a press's answer or app_job. A state read
   answers with what is known and lets the reading go on behind it (device-state.ts); one that ends saying something the
   answer did not is published, so the view reads again. ONLY THEN (2026-12-26): published whatever it said, on a computer
   slower to answer than a state read waits, each end had the view read again, which began the next reading: 174 state
   reads back to back while the Apps view was open, 2.5 s each. While a job is under way on a computer it is followed, and
   every move is published. */

const ENDED: ReadonlySet<DeviceAppJob["phase"]> = new Set(["done", "failed", "cancelled"]);

// A job as last heard of, and the count of hearings it was heard at: a reading that started before then does not speak
// for it.
interface Heard {
    readonly device: string;
    readonly job: DeviceAppJob;
    readonly seq: number;
}

export interface Readings {
    readonly machine: DeviceMachine;
    readonly publish: () => void;
    readonly followMs: number;
    readonly apps: Map<string, DeviceApps>;
    readonly reading: Map<string, Promise<DeviceApps>>;
    readonly failures: Map<string, string>;
    // Computers a state read answered for without their reading: its end is news if it says something else.
    readonly awaited: Set<string>;
    // Computers a press changed something on since they last answered: what is known of them is from before it.
    readonly outdated: Set<string>;
    readonly heard: Map<string, Heard>;
    readonly following: Set<string>;
    hearings: number;
}

export const newReadings = (machine: DeviceMachine, publish: () => void, followMs: number): Readings => ({
    machine,
    publish,
    followMs,
    apps: new Map(),
    reading: new Map(),
    failures: new Map(),
    awaited: new Set(),
    outdated: new Set(),
    heard: new Map(),
    following: new Set(),
    hearings: 0,
});

// Keeps the newer of what is heard of a job; true when it moved.
export const hear = (readings: Readings, device: string, job: DeviceAppJob): boolean => {
    const id = `${device}:${job.id}`;
    const known = readings.heard.get(id);
    if (known !== undefined && known.job.updatedAt >= job.updatedAt && known.job.phase === job.phase) {
        return false;
    }
    readings.hearings += 1;
    readings.heard.set(id, { device, job, seq: readings.hearings });
    return true;
};

export const jobsOn = (readings: Readings, device: string): DeviceAppJob[] =>
    [...readings.heard.values()].filter((entry) => entry.device === device).map((entry) => entry.job);

// A reading's jobs heard, and those its agent no longer lists forgotten (they ended over an hour ago, or the agent
// restarted), unless heard of after the reading started. True when any of it moved.
const heardFrom = (readings: Readings, device: string, apps: DeviceApps, since: number): boolean => {
    let moved = false;
    for (const job of apps.jobs) {
        moved = hear(readings, device, job) || moved;
    }
    const listed = new Set(apps.jobs.map((job) => job.id));
    for (const [id, entry] of readings.heard) {
        if (entry.device === device && !listed.has(entry.job.id) && entry.seq <= since) {
            readings.heard.delete(id);
            moved = true;
        }
    }
    if (apps.jobs.some((job) => !ENDED.has(job.phase))) {
        follow(readings, device);
    }
    return moved;
};

// Whether two readings list the same, their jobs aside, which are heard of one by one.
const sameApps = (before: DeviceApps | undefined, now: DeviceApps): boolean =>
    before !== undefined && isDeepStrictEqual({ ...before, jobs: [] }, { ...now, jobs: [] });

// The computer's reading under way, or a new one.
export const readFresh = (readings: Readings, device: string): Promise<DeviceApps> => {
    const running = readings.reading.get(device);
    if (running !== undefined) {
        return running;
    }
    const since = readings.hearings;
    const before = readings.apps.get(device);
    const failedBefore = readings.failures.get(device);
    // Not once a press has put a newer reading in this one's place: what it says is from before the press.
    const current = (): boolean => readings.reading.get(device) === read;
    const ended = (news: boolean): void => {
        readings.reading.delete(device);
        readings.outdated.delete(device);
        if (readings.awaited.delete(device) && news) {
            readings.publish();
        }
    };
    const read = (async () => {
        try {
            const apps = await readings.machine.installed(device);
            if (current()) {
                readings.apps.set(device, apps);
                readings.failures.delete(device);
                const moved = heardFrom(readings, device, apps, since);
                ended(moved || !sameApps(before, apps));
            }
            return apps;
        } catch (error) {
            const failure = errorMessage(error);
            if (current()) {
                readings.failures.set(device, failure);
                // Said only of a computer nothing is known of (device-state.ts).
                ended(before === undefined && failure !== failedBefore);
            }
            throw error;
        }
    })();
    // whoever waits on the reading hears its failure; a state read that did not wait has it in `failures`
    read.catch(() => undefined);
    readings.reading.set(device, read);
    return read;
};

/** Reads a computer again after a press on it: what is known, and a reading already under way, are from before it. */
export const readAfterPress = (readings: Readings, device: string): void => {
    readings.outdated.add(device);
    readings.reading.delete(device);
    void readFresh(readings, device);
};

// One job under way, asked again: whether it moved, ended, is no longer known there (its agent restarted, and a reading
// says what is there now), or the computer went quiet (the next reading, once it is back, says where its jobs got to).
const askAgain = async (readings: Readings, device: string, job: DeviceAppJob): Promise<"same" | "moved" | "ended" | "forgotten" | "quiet"> => {
    const answer = await readings.machine.job(device, job.id).then(
        (read) => ({ read }),
        (error: Error) => ({ error }),
    );
    if ("error" in answer) {
        if (answer.error instanceof AppRefusal && answer.error.kind === "refused") {
            readings.heard.delete(`${device}:${job.id}`);
            return "forgotten";
        }
        return "quiet";
    }
    const { log: _log, ...now } = answer.read;
    if (!hear(readings, device, now)) {
        return "same";
    }
    return ENDED.has(now.phase) ? "ended" : "moved";
};

// Asks the computer how each of its jobs under way moves, until none is under way or the computer stops answering.
export const follow = (readings: Readings, device: string): void => {
    if (readings.following.has(device)) {
        return;
    }
    readings.following.add(device);
    const step = async (): Promise<void> => {
        const active = jobsOn(readings, device).filter((job) => !ENDED.has(job.phase));
        const outcomes: string[] = [];
        for (const job of active) {
            // in order: one computer, asked one job at a time
            outcomes.push(await askAgain(readings, device, job));
        }
        if (outcomes.includes("ended")) {
            // What the job installed or removed shows in the next reading.
            readings.awaited.add(device);
            void readFresh(readings, device);
        }
        if (outcomes.some((outcome) => outcome !== "same")) {
            readings.publish();
        }
        if (active.length === 0 || outcomes.includes("quiet")) {
            readings.following.delete(device);
            return;
        }
        // allow(product-polling): the machine agent pushes nothing about a job; asked while one runs, and only then
        setTimeout(() => void step(), readings.followMs).unref();
    };
    setTimeout(() => void step(), readings.followMs).unref();
};
