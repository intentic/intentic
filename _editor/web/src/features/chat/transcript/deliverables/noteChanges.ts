import type { InjectionKey } from "vue";
import type { useChanges } from "../../../../models/changes/useChanges";

/** What taking a note back asks of the shared workspace: which changes wait uncommitted there, and discarding one. */
export type NoteChanges = Pick<ReturnType<typeof useChanges>, `repos` | `discarding` | `discardGroups` | `failures`>;
/** Handed by an ancestor in place of the workspace's own (ChatTurnNotes.vue). */
export const NOTE_CHANGES: InjectionKey<NoteChanges> = Symbol(`noteChanges`);
