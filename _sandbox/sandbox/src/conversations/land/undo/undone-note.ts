import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { undoneRef } from "../../../git/agent-refs.js";
import { UNDONE_NOTE_HEADER, UNDONE_NOTE_TITLE } from "../../../sessions/vocabulary/prompt-envelope.js";
import type { PersistedAgent, Undone } from "../../registry/agents-store.js";
import { isIsolated } from "../../registry/agents-store.js";

// LANDED WORK TAKEN BACK OUT SINCE THE LAST REPLY (undo.ts), told to the turn that comes next. The press opens no turn, the
// agent's own history still ends on having landed it, and its branch no longer holds it: without this it goes on from
// files that are not there.

const short = (sha: string): string => sha.slice(0, 10);

const goneFrom = ({ repo, commits, open }: Undone["repos"][number], branch: string): string[] => [
    ...(open === undefined ? [] : [`- \`${repo}\`: ${open.files} uncommitted ${open.files === 1 ? "file" : "files"}, kept at \`${undoneRef(branch)}\``]),
    ...commits.map(({ sha, subject, revert }) => `- \`${repo}\`: ${short(sha)} "${subject}", reverted by ${short(revert)}`),
];

/** The note a turn owes for it: an undo since the provider last answered this conversation, so a turn that failed before that leaves it owed. */
export const undoneNote = (entry: PersistedAgent | undefined): TurnNote | undefined => {
    if (entry === undefined || !isIsolated(entry) || entry.landing.undone === undefined || entry.landing.undone.at <= (entry.answeredAt ?? 0)) {
        return undefined;
    }
    const { by, repos, left } = entry.landing.undone;
    const who = by.name ?? by.email ?? "Somebody in this sandbox";
    return {
        title: UNDONE_NOTE_TITLE,
        text: [
            UNDONE_NOTE_HEADER,
            "",
            `${who} took work you landed back out of the workspace since your last reply. Your branch now stands on the main line without it:`,
            ...repos.flatMap((repo) => goneFrom(repo, entry.placement.branch)),
            ...(left > 0 ? ["", "What you landed before that is still in."] : []),
        ].join("\n"),
    };
};
