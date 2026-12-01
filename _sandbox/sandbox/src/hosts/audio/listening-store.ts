import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { type ListeningSession, ListeningSessionSchema, type TranscriptEvent, TranscriptEventSchema } from "@intentic/sandbox-contract/schemas/audio";
import { statePath, stateRelPath } from "../../state-paths.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument, openLedger } from "../../store/open-document.js";

/* WHERE A LISTENING SESSION IS KEPT (2026-12-01): one folder per session under the workspace's records, where an agent's
   shell reads it as any file: `session.json` (the session as the listing shows it), `transcript.jsonl` (one
   TranscriptEvent per line, appended as it is heard: never a partial) and, when it asked to record, `recording.ogg`
   (the computer's own Opus packets, re-muxed). Ids are the contract's `[a-z0-9-]`, so one never names a path outside. */

export const listeningSessionDocument = defineDocument({
    path: stateRelPath(".intentic/records/listening/", "<session>", "session.json"),
    // One per session, found by listing the folder; the boot step does not look for it.
    boot: false,
    schema: ListeningSessionSchema,
});

export const transcriptDocument = defineDocument({
    path: stateRelPath(".intentic/records/listening/", "<session>", "transcript.jsonl"),
    boot: false,
    granularity: "entries",
    schema: TranscriptEventSchema,
});

const SESSION_ID = /^[a-z0-9-]{1,64}$/u;

export interface ListeningFiles {
    readonly transcriptPath: (id: string) => string;
    readonly recordingPath: (id: string) => string;
    readonly readSession: (id: string) => Promise<ListeningSession | undefined>;
    readonly writeSession: (session: ListeningSession) => Promise<void>;
    // Every session on record, in no order; a folder whose record cannot be read is left out.
    readonly sessions: () => Promise<ListeningSession[]>;
    readonly append: (id: string, event: TranscriptEvent) => Promise<void>;
    // The transcript's events, oldest first.
    readonly events: (id: string) => Promise<TranscriptEvent[]>;
    // Whether a recording was there to remove.
    readonly removeRecording: (id: string) => Promise<boolean>;
    readonly removeSession: (id: string) => Promise<void>;
}

/** The sessions' folders under a workspace's records. */
export const listeningFiles = (workspaceRoot: string): ListeningFiles => {
    const root = statePath(workspaceRoot, ".intentic/records/listening/");
    const dirOf = (id: string): string => {
        if (!SESSION_ID.test(id)) {
            throw new Error(`"${id}" is not a listening session's id`);
        }
        return join(root, id);
    };
    const record = (id: string) => openDocument<typeof listeningSessionDocument, ListeningSession | null>(listeningSessionDocument, join(dirOf(id), "session.json"), { fallback: () => null });
    const ledger = (id: string) => openLedger(transcriptDocument, join(dirOf(id), "transcript.jsonl"), { cap: "never" });
    const readSession = async (id: string): Promise<ListeningSession | undefined> => (SESSION_ID.test(id) ? ((await record(id).read()) ?? undefined) : undefined);
    return {
        transcriptPath: (id) => join(dirOf(id), "transcript.jsonl"),
        recordingPath: (id) => join(dirOf(id), "recording.ogg"),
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
        removeRecording: async (id) => {
            const path = join(dirOf(id), "recording.ogg");
            const there = (await stat(path).catch(undefinedIfMissing)) !== undefined;
            await rm(path, { force: true });
            return there;
        },
        removeSession: async (id) => {
            await rm(dirOf(id), { recursive: true, force: true });
        },
    };
};
