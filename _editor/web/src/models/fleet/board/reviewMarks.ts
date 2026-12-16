import { sandboxRef } from "@intentic/extension-api";
import type { AgentChange, GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { storedName } from "@intentic/ui/storage";
import { computed, type Ref } from "vue";
import { z } from "zod";
import { removeStoredValue, reviewMarksKey, storedJson, storeJson } from "../../../app/storage/browserStorage";
import { activeSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";

// Which files of an agent's work the reader has marked reviewed in useAgentChanges, kept across review navigation, and
// which version of each file's diff a mark was given to: a mark stands for that version only, so a file the agent
// changes again reads as unreviewed, and as changed since it was reviewed, rather than keeping a tick over unread work.

// A file as a mark addresses it: the review row's key (repo + path) and the version of its diff the row shows now.
export interface MarkedFile {
    readonly key: string;
    readonly version: string;
}

// Per file key, the version of its diff the reader marked reviewed.
export type ReviewMarks = ReadonlyMap<string, string>;

// What a mark is held against: the daemon's `revision`, which names both sides of the row's diff (its
// review-revisions.ts), so any further edit moves it, a reword that keeps the line counts included, and nothing is
// hashed here. The status and rename source ride along, since the row shows them too. Left out: `code`, which comes and
// goes without the file changing (past the daemon's count cap, or on a failed count) and would drop marks nothing
// earned; and `landed`, since a land changes where the file is, not what it says.
export const reviewFileVersion = (change: Pick<GitChange, "status" | "from" | "additions" | "deletions"> & Pick<AgentChange, "revision">): string => {
    // compat(daemon<1.438.0): no `revision` on review rows; versioned by git's +/- instead, which an edit that leaves both
    // counts as they were (a line the agent had already changed, changed again) does not move.
    if (change.revision === undefined) {
        return JSON.stringify([change.status, change.from ?? null, change.additions ?? null, change.deletions ?? null]);
    }
    return JSON.stringify([change.status, change.from ?? null, change.revision]);
};

// A review can open on another sandbox without switching to it. Include that sandbox even in the in-memory key.
const address = (agentId: string, at?: string): string => reviewMarksKey(JSON.stringify([at ?? activeSandboxScope.id.value, agentId]));
const storedMarks = z.array(z.tuple([z.string(), z.string()]));
const read = (key: string): ReviewMarks | undefined => {
    const rows = storedJson(key, storedMarks);
    return rows === undefined ? undefined : new Map(rows);
};
export const viewedByAgent = sandboxRef<ReadonlyMap<string, ReviewMarks>>(() => new Map());
const NO_REVIEW_MARKS: ReviewMarks = new Map();
const remember = (key: string, marks: ReviewMarks): void => {
    viewedByAgent.value = new Map(viewedByAgent.value).set(key, marks);
};

// Another window wrote the same review. Read the latest version even if several events arrived together.
globalThis.window?.addEventListener(`storage`, (event) => {
    if (event.key === null) {
        viewedByAgent.value = new Map();
        return;
    }
    const key = storedName(event.key);
    if (key?.startsWith(reviewMarksKey(``))) {
        remember(key, read(key) ?? NO_REVIEW_MARKS);
    }
});

// Takes several files, not one: a per-file setter would copy the marks and write N times for one heading toggle.
// Marking records the version each file shows now, so marking a file changed since its last mark moves it to this one.
export const setAgentViewed = (agentId: string, files: readonly MarkedFile[], on: boolean, at?: string): void => {
    const key = address(agentId, at);
    const next = new Map(read(key) ?? viewedByAgent.value.get(key));
    for (const file of files) {
        if (on) {
            next.set(file.key, file.version);
        } else {
            next.delete(file.key);
        }
    }
    if ((at ?? activeSandboxScope.id.value) !== undefined) {
        if (next.size === 0) {
            removeStoredValue(key);
        } else {
            storeJson(key, [...next]);
        }
    }
    remember(key, next);
};

// Reviewed: marked, at the version the file shows now.
const viewedNow = (marks: ReviewMarks, file: MarkedFile): boolean => marks.get(file.key) === file.version;

// Marked at another version than the one the file shows now: the agent changed it after the reader reviewed it. Kept
// rather than dropped, so the row can say so; marking the file again, or its diff going back to the marked version,
// ends it.
const changedSince = (marks: ReviewMarks, file: MarkedFile): boolean => {
    const marked = marks.get(file.key);
    return marked !== undefined && marked !== file.version;
};

// The keys among `files` for which each of the two holds.
export const viewedAmong = (marks: ReviewMarks, files: readonly MarkedFile[]): ReadonlySet<string> =>
    new Set(files.filter((file) => viewedNow(marks, file)).map((file) => file.key));
export const changedAmong = (marks: ReviewMarks, files: readonly MarkedFile[]): ReadonlySet<string> =>
    new Set(files.filter((file) => changedSince(marks, file)).map((file) => file.key));

// One review's pass over its rows (useAgentChanges): the agent's marks, and over the current rows what is reviewed as it
// reads now and what was changed after it was reviewed. A reverted file is in neither, so it doesn't inflate progress.
export const reviewPassOf = (agentId: Ref<string>, files: Ref<readonly MarkedFile[]>, at?: Ref<string | undefined>) => {
    const marks = computed(() => {
        const key = address(agentId.value, at?.value);
        return viewedByAgent.value.get(key) ?? read(key) ?? NO_REVIEW_MARKS;
    });
    const viewed = computed(() => viewedAmong(marks.value, files.value));
    return {
        marks,
        viewed,
        changed: computed(() => changedAmong(marks.value, files.value)),
        viewedCount: computed(() => viewed.value.size),
        // Rows rather than keys: a mark records the version each row shows as it is given.
        setViewed: (rows: readonly MarkedFile[], on: boolean): void => setAgentViewed(agentId.value, rows, on, at?.value),
    };
};
