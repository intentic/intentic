import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { type WatchEvent, WatchEventSchema, type WatchingSession, WatchingSessionSchema } from "@intentic/sandbox-contract/schemas/camera";
import { statePath, stateRelPath } from "../../state-paths.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument, openLedger } from "../../store/open-document.js";

/* WHERE WHAT THE CAMERAS SAW IS KEPT (2026-12-02), under the workspace's records where an agent's shell reads it as any
   file: one folder per watching session, `watching/<id>/` with `session.json` (the session as the listing shows it),
   `events.jsonl` (one WatchEvent per line, appended as frames are kept) and `frames/` (one JPEG each, named by capture
   time); and `snapshots/`, the full-size JPEG of every snapshot the `camera` tools took. Ids are the contract's
   `[a-z0-9-]`, so one never names a path outside. */

export const watchingSessionDocument = defineDocument({
    path: stateRelPath(".intentic/records/camera/", "watching", "<session>", "session.json"),
    // One per session, found by listing the folder; the boot step does not look for it.
    boot: false,
    schema: WatchingSessionSchema,
});

export const watchEventsDocument = defineDocument({
    path: stateRelPath(".intentic/records/camera/", "watching", "<session>", "events.jsonl"),
    boot: false,
    granularity: "entries",
    schema: WatchEventSchema,
});

const SESSION_ID = /^[a-z0-9-]{1,64}$/u;

export interface WatchingFiles {
    readonly framesDir: (id: string) => string;
    readonly eventsPath: (id: string) => string;
    readonly readSession: (id: string) => Promise<WatchingSession | undefined>;
    readonly writeSession: (session: WatchingSession) => Promise<void>;
    // Every session on record, in no order; a folder whose record cannot be read is left out.
    readonly sessions: () => Promise<WatchingSession[]>;
    readonly append: (id: string, event: WatchEvent) => Promise<void>;
    // The events, oldest first.
    readonly events: (id: string) => Promise<WatchEvent[]>;
    // Writes one kept frame into the session's frames folder; answers its path.
    readonly writeFrame: (id: string, file: string, jpeg: Uint8Array) => Promise<string>;
    readonly removeFrames: (id: string) => Promise<void>;
    readonly removeSession: (id: string) => Promise<void>;
}

/** A frame's file name from its capture time: `2026-12-02T09-15-03.120Z.jpg`, sorting as it was captured. Pure. */
export const frameFileOf = (wallMs: number): string => `${new Date(wallMs).toISOString().replaceAll(":", "-")}.jpg`;

/** The watching sessions' folders under a workspace's records. */
export const watchingFiles = (workspaceRoot: string): WatchingFiles => {
    const root = statePath(workspaceRoot, ".intentic/records/camera/", "watching");
    const dirOf = (id: string): string => {
        if (!SESSION_ID.test(id)) {
            throw new Error(`"${id}" is not a watching session's id`);
        }
        return join(root, id);
    };
    const record = (id: string) => openDocument<typeof watchingSessionDocument, WatchingSession | null>(watchingSessionDocument, join(dirOf(id), "session.json"), { fallback: () => null });
    const ledger = (id: string) => openLedger(watchEventsDocument, join(dirOf(id), "events.jsonl"), { cap: "never" });
    const readSession = async (id: string): Promise<WatchingSession | undefined> => (SESSION_ID.test(id) ? ((await record(id).read()) ?? undefined) : undefined);
    return {
        framesDir: (id) => join(dirOf(id), "frames"),
        eventsPath: (id) => join(dirOf(id), "events.jsonl"),
        readSession,
        writeSession: async (session) => {
            await record(session.id).update(() => session);
        },
        sessions: async () => {
            const names = (await readdir(root).catch(undefinedIfMissing)) ?? [];
            const read = await Promise.all(names.filter((name) => SESSION_ID.test(name)).map((name) => readSession(name)));
            return read.filter((session) => session !== undefined);
        },
        append: async (id, event) => {
            await ledger(id).append(event);
        },
        events: (id) => ledger(id).read(),
        writeFrame: async (id, file, jpeg) => {
            const dir = join(dirOf(id), "frames");
            await mkdir(dir, { recursive: true });
            const path = join(dir, file);
            await writeFile(path, jpeg);
            return path;
        },
        removeFrames: async (id) => {
            await rm(join(dirOf(id), "frames"), { recursive: true, force: true });
        },
        removeSession: async (id) => {
            await rm(dirOf(id), { recursive: true, force: true });
        },
    };
};

export interface SnapshotFiles {
    // Writes a snapshot's full-size JPEG; answers its path.
    readonly write: (ref: string, wallMs: number, jpeg: Uint8Array) => Promise<string>;
    // Removes the snapshots written before `before`; answers their names.
    readonly expire: (before: number) => Promise<string[]>;
}

/** The snapshots the `camera` tools keep, one JPEG each named by camera and capture time. */
export const snapshotFiles = (workspaceRoot: string): SnapshotFiles => {
    const dir = statePath(workspaceRoot, ".intentic/records/camera/", "snapshots");
    return {
        write: async (ref, wallMs, jpeg) => {
            await mkdir(dir, { recursive: true });
            const path = join(dir, `${ref.replaceAll(":", "-")}-${frameFileOf(wallMs)}`);
            await writeFile(path, jpeg);
            return path;
        },
        expire: async (before) => {
            const names = ((await readdir(dir).catch(undefinedIfMissing)) ?? []).filter((name) => name.endsWith(".jpg"));
            const old: string[] = [];
            for (const name of names) {
                const written = await stat(join(dir, name)).catch(undefinedIfMissing);
                if (written !== undefined && written.mtimeMs < before) {
                    await rm(join(dir, name), { force: true });
                    old.push(name);
                }
            }
            return old;
        },
    };
};
