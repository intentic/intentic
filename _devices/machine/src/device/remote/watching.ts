import type { Log } from "@intentic/local-agent";
import { hostOf, type Listener } from "../indicator.js";

/* WHO HEARS THIS COMPUTER, AND WHO WATCHES ITS CAMERAS (2026-12-02). remoted's status lists every sound source and every
   camera being captured with each stream or snapshot reading it, by uplink; the coordinator (remote.ts) hands each status
   here, and this says in the log and the audit when a sandbox starts and stops taking one (which, and for how long, never
   the sound or a frame) and keeps the notice naming every sandbox that does. */

// A span as the audit says it: whole seconds, minutes past one, hours past one. Pure.
export const durationWords = (ms: number): string => {
    const seconds = Math.max(0, Math.round(ms / 1_000));
    if (seconds < 60) {
        return `${seconds}s`;
    }
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

// One capture in a status: the source or camera by its id, its label, and every stream reading it.
export interface Capture {
    readonly id: string;
    readonly label: string;
    readonly readers: readonly { readonly uplink: string; readonly since: number }[];
}

// One sandbox taking one capture, as the notice and the audit name it, from the earliest of its streams.
export interface Taken {
    readonly sandboxUrl: string;
    readonly id: string;
    readonly label: string;
    readonly since: number;
}

const takenKey = ({ sandboxUrl, id }: Pick<Taken, "sandboxUrl" | "id">): string => `${sandboxUrl}\u0000${id}`;

// Every sandbox taking every capture in a status, one entry per sandbox and capture however many streams it reads. Pure.
export const takenIn = (captures: readonly Capture[]): Taken[] => {
    const taken = new Map<string, Taken>();
    for (const { id, label, readers } of captures) {
        for (const { uplink, since } of readers) {
            const one: Taken = { sandboxUrl: uplink, id, label, since };
            const held = taken.get(takenKey(one));
            if (held === undefined || since < held.since) {
                taken.set(takenKey(one), one);
            }
        }
    }
    return [...taken.values()];
};

export interface Moved<T> {
    readonly came: readonly T[];
    readonly went: readonly T[];
}

// What came and what went between two statuses, the same one being the one of the same key. Pure.
export const movedBetween = <T>(before: readonly T[], after: readonly T[], keyOf: (one: T) => string): Moved<T> => {
    const had = new Set(before.map(keyOf));
    const has = new Set(after.map(keyOf));
    return { came: after.filter((one) => !had.has(keyOf(one))), went: before.filter((one) => !has.has(keyOf(one))) };
};

// How one kind of capture is said and shown.
export interface TakingSeams {
    // The audit entry's name, and the taking in words: "hearing output (Speakers)", "watching Webcam (webcam-01)".
    readonly tool: string;
    readonly doing: (one: Taken) => string;
    readonly show: (taking: readonly Listener[], log: Log) => void;
    readonly audit: (entry: { tool: string; ok: boolean; detail: string }) => Promise<void>;
    readonly now: () => number;
}

// Which sandbox started and stopped taking which capture, said in the log and the audit, and the notice told whenever it
// changed.
export const watchTaking = ({ tool, doing, show, audit, now }: TakingSeams, log: Log) => {
    let taken: readonly Taken[] = [];
    const say = (detail: string): void => {
        log(`remoted: ${detail}`);
        void audit({ tool, ok: true, detail });
    };
    return (captures: readonly Capture[]): void => {
        const after = takenIn(captures);
        const { came, went } = movedBetween(taken, after, takenKey);
        taken = after;
        for (const one of came) {
            say(`${hostOf(one.sandboxUrl)} started ${doing(one)}`);
        }
        for (const one of went) {
            say(`${hostOf(one.sandboxUrl)} stopped ${doing(one)} after ${durationWords(now() - one.since)}`);
        }
        if (came.length > 0 || went.length > 0) {
            show(
                after.map(({ sandboxUrl, label }) => ({ sandboxUrl, label })),
                log,
            );
        }
    };
};
