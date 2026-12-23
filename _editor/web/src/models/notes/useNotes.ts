import type { NotesFolder, NoteSummary } from "@intentic/sandbox-contract/schemas/notes";
import { computed, shallowRef, watch } from "vue";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { registerFileBindings } from "../../workbench/workspace-events/fileBindings";

// The notes agents look up when they need one, as the daemon counts them (GET /notes): Agent ▸ Instructions lists them,
// a note's page shows one, and a chat knows by them which files a turn wrote are notes. Empty where no extension keeps any.

export interface ListedNote extends NoteSummary {
    readonly folder: Pick<NotesFolder, `folder` | `managed` | `keepDays`>;
}

// The titles last read, for a name asked for outside a component (a side tab's), which a tab restored by a reload is drawn
// with before the list is here and redrawn with once it is.
const titles = shallowRef<ReadonlyMap<string, string>>(new Map());

// The folders come with the answer, so their files are bound to it once it is here: a note written, renamed or deleted by
// anybody then asks again, like any file a view is drawn from (fileBindings.ts).
const onFolders = (folders: readonly NotesFolder[]): void => {
    titles.value = new Map(folders.flatMap(({ notes }) => notes.map((note) => [note.path, note.title])));
    registerFileBindings(
        `core.notes`,
        folders.map(({ folder }) => ({ path: `${folder}/`, invalidates: [`notes`] })),
    );
};

export function useNotes() {
    const { query, loaded } = useSandboxQuery(rpcQuery(`notes.list`));
    const folders = computed<readonly NotesFolder[]>(() => query.data.value?.folders ?? []);
    watch(folders, onFolders, { immediate: true });
    const notes = computed<readonly ListedNote[]>(() => folders.value.flatMap(({ notes: held, ...folder }) => held.map((note) => ({ ...note, folder }))));
    const byPath = computed<ReadonlyMap<string, ListedNote>>(() => new Map(notes.value.map((note) => [note.path, note])));
    return { folders, notes, byPath, loaded };
}

/** Whether a workspace path is a note: a markdown file in one of the folders. */
export const isNotePath = (folders: readonly Pick<NotesFolder, `folder`>[], path: string): boolean =>
    /\.md$/iu.test(path) && folders.some(({ folder }) => path.startsWith(`${folder}/`));

/** A note's name before the list has it: its file name in words. */
export const noteNameOf = (path: string): string => {
    const words = path
        .slice(path.lastIndexOf(`/`) + 1)
        .replace(/\.md$/iu, ``)
        .replace(/[-_]+/gu, ` `)
        .trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
};

/** A note's name: its title once the list has been read, its file's name in words until then. */
export const noteTitleOf = (path: string): string => titles.value.get(path) ?? noteNameOf(path);

/** Most opened first, then the ones that leave last, so what is worth least stands at the end. */
export const byUse = (a: NoteSummary, b: NoteSummary): number =>
    b.conversations - a.conversations || (b.leaves ?? Number.POSITIVE_INFINITY) - (a.leaves ?? Number.POSITIVE_INFINITY) || a.title.localeCompare(b.title);

/** Few enough days left to say so in the list, while there is still time to keep the note. */
export const leavesSoon = (note: Pick<NoteSummary, `leaves`>): boolean => note.leaves !== undefined && note.leaves <= 14;
