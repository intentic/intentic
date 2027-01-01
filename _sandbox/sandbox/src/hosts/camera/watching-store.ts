import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { isMissing, undefinedIfMissing } from "@intentic/base/errors";
import { WatchEventSchema, type WatchingSession, WatchingSessionSchema } from "@intentic/sandbox-contract/schemas/camera";
import { statePath, stateRelPath } from "../../state-paths.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { sessionFolders } from "../sensor-sessions.js";

/* WHERE WHAT THE CAMERAS SAW IS KEPT (2026-12-02), under the workspace's records where an agent's shell reads it as any
   file: one folder per watching session, `watching/<id>/` with `session.json` (the session as the listing shows it),
   `events.jsonl` (one WatchEvent per line, appended as frames are kept) and `frames/` (one JPEG each, named by capture
   time); and `snapshots/`, the full-size JPEG of every snapshot the `camera` tools took. */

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

/** A frame's file name from its capture time: `2026-12-02T09-15-03.120Z.jpg`, sorting as it was captured. Pure. */
export const frameFileOf = (wallMs: number): string => `${new Date(wallMs).toISOString().replaceAll(":", "-")}.jpg`;

/** The watching sessions' folders under a workspace's records. */
export const watchingFiles = (workspaceRoot: string) => {
    const { dirOf, removeSession, ...folders } = sessionFolders<WatchingSession, typeof watchingSessionDocument, typeof watchEventsDocument>(
        statePath(workspaceRoot, ".intentic/records/camera/", "watching"),
        "watching",
        { session: watchingSessionDocument, events: watchEventsDocument, eventsFile: "events.jsonl" },
    );
    const framesDir = (id: string): string => join(dirOf(id), "frames");
    const ensuredFrames = new Set<string>();
    return {
        ...folders,
        framesDir,
        removeSession: async (id: string): Promise<void> => {
            ensuredFrames.delete(id);
            await removeSession(id);
        },
        // Writes one kept frame into the session's frames folder; answers its path.
        writeFrame: async (id: string, file: string, jpeg: Uint8Array): Promise<string> => {
            const dir = framesDir(id);
            if (!ensuredFrames.has(id)) {
                await mkdir(dir, { recursive: true });
                ensuredFrames.add(id);
            }
            const path = join(dir, file);
            try {
                await writeFile(path, jpeg);
            } catch (error) {
                if (!isMissing(error)) {
                    throw error;
                }
                await mkdir(dir, { recursive: true });
                await writeFile(path, jpeg);
            }
            return path;
        },
    };
};

export type WatchingFiles = ReturnType<typeof watchingFiles>;

export interface SnapshotFiles {
    // Writes a snapshot's full-size JPEG; answers its path.
    readonly write: (ref: string, wallMs: number, jpeg: Uint8Array) => Promise<string>;
    // Removes the snapshots written before `before`; answers their names.
    readonly expire: (before: number) => Promise<string[]>;
}

/** The snapshots the `camera` tools keep, one JPEG each named by camera and capture time. */
export const snapshotFiles = (workspaceRoot: string): SnapshotFiles => {
    const dir = statePath(workspaceRoot, ".intentic/records/camera/", "snapshots");
    let ensured = false;
    return {
        write: async (ref, wallMs, jpeg) => {
            if (!ensured) {
                await mkdir(dir, { recursive: true });
                ensured = true;
            }
            const path = join(dir, `${ref.replaceAll(":", "-")}-${frameFileOf(wallMs)}`);
            try {
                await writeFile(path, jpeg);
            } catch (error) {
                if (!isMissing(error)) {
                    throw error;
                }
                await mkdir(dir, { recursive: true });
                await writeFile(path, jpeg);
            }
            return path;
        },
        expire: async (before) => {
            const names = ((await readdir(dir).catch(undefinedIfMissing)) ?? []).filter((name) => name.endsWith(".jpg"));
            const old: string[] = [];
            await mapPool(names, 16, async (name) => {
                const path = join(dir, name);
                const written = await stat(path).catch(undefinedIfMissing);
                if (written !== undefined && written.mtimeMs < before) {
                    await rm(path, { force: true });
                    old.push(name);
                }
            });
            return old;
        },
    };
};
