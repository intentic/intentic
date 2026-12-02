import type { Log } from "@intentic/local-agent";
import type { Watcher } from "../indicator.js";
import type { RemotedStatus, RemotedWatching } from "./remoted-files.js";

/* WHO WATCHES THIS COMPUTER'S CAMERAS (2026-12-02). remoted's status lists every camera being captured
   (`watching`, schemas/device-camera.ts) with each stream or snapshot reading it, by uplink; the coordinator
   (remote.ts) hands each status here, and this says in the log and the audit when a sandbox starts and stops watching a
   camera (which, and for how long, never a frame) and keeps the notice naming every sandbox watching one. */

// A span as the audit says it: whole seconds, minutes past one, hours past one. Pure.
export const durationWords = (ms: number): string => {
    const seconds = Math.max(0, Math.round(ms / 1_000));
    if (seconds < 60) {
        return `${seconds}s`;
    }
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

const hostOf = (sandboxUrl: string): string => URL.parse(sandboxUrl)?.host ?? sandboxUrl;

// One sandbox watching one camera, as the notice and the audit name it, from the earliest of its streams and snapshots.
export interface Seen {
    readonly sandboxUrl: string;
    readonly camera: string;
    readonly label: string;
    readonly since: number;
}

const seenKey = (sandboxUrl: string, camera: string): string => `${sandboxUrl}\u0000${camera}`;

// Every sandbox watching every camera in a status, one entry per sandbox and camera however many streams it reads. Pure.
export const seenIn = (watching: readonly RemotedWatching[]): Seen[] => {
    const seen = new Map<string, Seen>();
    for (const capture of watching) {
        for (const reader of capture.readers) {
            const key = seenKey(reader.uplink, capture.camera);
            const held = seen.get(key);
            if (held === undefined || reader.since < held.since) {
                seen.set(key, { sandboxUrl: reader.uplink, camera: capture.camera, label: capture.label, since: reader.since });
            }
        }
    }
    return [...seen.values()];
};

// Who started and who stopped watching which camera between two statuses.
export interface SeeingMoved {
    readonly started: readonly Seen[];
    readonly stopped: readonly Seen[];
}

// Pure.
export const seeingMoved = (before: readonly Seen[], after: readonly Seen[]): SeeingMoved => {
    const had = new Set(before.map((one) => seenKey(one.sandboxUrl, one.camera)));
    const has = new Set(after.map((one) => seenKey(one.sandboxUrl, one.camera)));
    return {
        started: after.filter((one) => !had.has(seenKey(one.sandboxUrl, one.camera))),
        stopped: before.filter((one) => !has.has(seenKey(one.sandboxUrl, one.camera))),
    };
};

// What watchSeeing needs of the coordinator's seams (remote.ts RemoteSeams).
export interface WatchingSeams {
    readonly audit: (entry: { tool: string; ok: boolean; detail: string }) => Promise<void>;
    readonly now: () => number;
    readonly watching: (watchers: readonly Watcher[], log: Log) => void;
}

// Which sandbox started and stopped watching which camera, said in the log and the audit, and the notice told whenever
// it changed.
export const watchSeeing = (seams: WatchingSeams, log: Log) => {
    let seen: readonly Seen[] = [];
    return (status: RemotedStatus | undefined): void => {
        const now = seenIn(status?.watching ?? []);
        const { started, stopped } = seeingMoved(seen, now);
        seen = now;
        for (const one of started) {
            const detail = `${hostOf(one.sandboxUrl)} started watching ${one.label} (${one.camera})`;
            log(`remoted: ${detail}`);
            void seams.audit({ tool: "remote-camera", ok: true, detail });
        }
        for (const one of stopped) {
            const detail = `${hostOf(one.sandboxUrl)} stopped watching ${one.label} (${one.camera}) after ${durationWords(seams.now() - one.since)}`;
            log(`remoted: ${detail}`);
            void seams.audit({ tool: "remote-camera", ok: true, detail });
        }
        if (started.length > 0 || stopped.length > 0) {
            seams.watching(
                now.map((one) => ({ sandboxUrl: one.sandboxUrl, label: one.label })),
                log,
            );
        }
    };
};
