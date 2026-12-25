import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type ListeningSession, ListeningSessionSchema, TranscriptEventSchema } from "@intentic/sandbox-contract/schemas/audio";
import { statePath, stateRelPath } from "../../state-paths.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { sessionFolders } from "../sensor-sessions.js";

/* WHERE A LISTENING SESSION IS KEPT (2026-12-01): one folder per session under the workspace's records, where an agent's
   shell reads it as any file: `session.json` (the session as the listing shows it), `transcript.jsonl` (one
   TranscriptEvent per line, appended as it is heard: never a partial) and, when it asked to record, `recording.ogg`
   (the computer's own Opus packets, re-muxed). */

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

/** The sessions' folders under a workspace's records. */
export const listeningFiles = (workspaceRoot: string) => {
    const { dirOf, eventsPath, ...folders } = sessionFolders<ListeningSession, typeof listeningSessionDocument, typeof transcriptDocument>(
        statePath(workspaceRoot, ".intentic/records/listening/"),
        "listening",
        { session: listeningSessionDocument, events: transcriptDocument, eventsFile: "transcript.jsonl" },
    );
    const recordingPath = (id: string): string => join(dirOf(id), "recording.ogg");
    return { ...folders, transcriptPath: eventsPath, recordingPath, removeRecording: (id: string): Promise<void> => rm(recordingPath(id), { force: true }) };
};

export type ListeningFiles = ReturnType<typeof listeningFiles>;
