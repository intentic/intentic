import type { NoteSummary } from "@intentic/sandbox-contract/schemas/notes";
import { NOTES_FOLDER, recordedNote } from "../../fixture/notes";
import { workspaceEntries } from "../../fixture/workspace";
import { roster } from "../board/roster";
import type { Doors } from "../doors";

// The notes agents look up (Agent ▸ Instructions), counted over the workspace's own files, so one kept, rewritten, deleted
// or restored in this tab is listed as it is now.

const DAY = 86_400_000;
const HOUR = 3_600_000;
const KEEP_DAYS = 60;

// A line of the note's header, as the daemon reads it (notes/note-header.ts).
const headerField = (text: string, name: string): string | undefined => {
    const header = /^---\n([\s\S]*?)\n---/u.exec(text)?.[1] ?? ``;
    return new RegExp(`^${name}:\\s*(.+)$`, `mu`).exec(header)?.[1]?.trim();
};

const resultsOf = (judged: number): NoteSummary[`results`] => ({
    own: { judged, right: Math.round(judged * 0.86), failed: 0 },
    all: { judged: 412, right: 330, failed: 21 },
});

const summaryOf = (path: string, text: string, now: number): NoteSummary => {
    const recorded = recordedNote(path);
    const type = headerField(text, `type`);
    const keep = headerField(text, `keep`) === `true`;
    const opened = recorded?.opened ?? [];
    // One the board of this recording does not carry is counted but not named, as the daemon does for one a caller may not see.
    const opens = opened.flatMap(([conversation, daysAgo]) => {
        const title = roster.agents.find((agent) => agent.id === conversation)?.title;
        return title === undefined ? [] : [{ conversation, title, at: new Date(now - daysAgo * DAY - HOUR).toISOString() }];
    });
    return {
        path,
        title: headerField(text, `title`) ?? /^#\s+(.+)$/mu.exec(text)?.[1] ?? path.slice(path.lastIndexOf(`/`) + 1, -3),
        ...(type === undefined ? {} : { type }),
        bytes: text.length,
        conversations: opened.length + (recorded?.earlier ?? 0),
        opens,
        // Its conversations of the recording's, about as many right the first time as everybody's.
        ...(opened.length === 0 ? {} : { results: resultsOf(opened.length + (recorded?.earlier ?? 0)) }),
        keep,
        ...(keep ? {} : { leaves: Math.max(0, KEEP_DAYS - (recorded?.idle ?? 0)) }),
    };
};

const notes = (now: number): NoteSummary[] =>
    [...workspaceEntries()].flatMap(([path, text]) =>
        path.startsWith(`${NOTES_FOLDER}/`) && path.endsWith(`.md`) && typeof text === `string` ? [summaryOf(path, text, now)] : [],
    );

export const notesDoors = {
    list: () => ({ folders: [{ folder: NOTES_FOLDER, extension: `intentic.knowledge`, managed: true, keepDays: KEEP_DAYS, notes: notes(Date.now()) }] }),
} satisfies Doors<"notes">;
