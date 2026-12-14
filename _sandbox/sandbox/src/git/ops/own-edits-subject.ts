import { clipSubject, committableSubject, MAX_SUBJECT_LENGTH } from "./commit-message.js";

// The subject the owner's own edits are saved under (conversations/land/saves/quiet-save.ts), in the plain words a person who
// never commits reads, judged as every land subject is (committableSubject) and kept under the header ceiling.

// One file of the owner's own edits, as the save that commits them reads it off `git status`.
export interface EditedPath {
    readonly path: string;
    readonly change: `added` | `edited` | `deleted`;
}

// What the owner's own edits are saved under when nothing names them better: the turn-start remainder's words, and what
// several files in no one folder still read as.
const OWN_EDITS_SUBJECT = `Your edits`;

const VERBS = { added: `Add`, edited: `Edit`, deleted: `Delete` } as const;

// The folder every path is in, empty when they share none (a file at the repository's top, or two top folders).
const sharedFolder = (paths: readonly string[]): string => {
    const [first = [], ...rest] = paths.map((path) => path.split(`/`).slice(0, -1));
    let shared = first.length;
    for (const segments of rest) {
        let same = 0;
        while (same < shared && same < segments.length && segments[same] === first[same]) {
            same += 1;
        }
        shared = same;
    }
    return first.slice(0, shared).join(`/`);
};

// The one file by what happened to it ("Edit index.html"), several in one folder by that folder ("Edit 3 files in
// site/blog"), otherwise how many ("Your edits: 7 files"). A path too long for the ceiling is named by its file alone,
// and a folder too long for it drops out.
export const ownEditsSubject = (edited: readonly EditedPath[]): string => {
    const [only] = edited;
    if (only === undefined) {
        return OWN_EDITS_SUBJECT;
    }
    const paths = edited.map((file) => file.path);
    const verb = new Set(edited.map((file) => file.change)).size === 1 ? VERBS[only.change] : VERBS.edited;
    if (edited.length === 1) {
        const whole = `${verb} ${only.path}`;
        return committableSubject(clipSubject(whole.length <= MAX_SUBJECT_LENGTH ? whole : `${verb} ${only.path.split(`/`).at(-1) ?? only.path}`), paths);
    }
    const count = `${String(edited.length)} files`;
    const folder = sharedFolder(paths);
    const inFolder = `${verb} ${count} in ${folder}`;
    return committableSubject(folder !== `` && inFolder.length <= MAX_SUBJECT_LENGTH ? inFolder : `${OWN_EDITS_SUBJECT}: ${count}`, paths);
};
