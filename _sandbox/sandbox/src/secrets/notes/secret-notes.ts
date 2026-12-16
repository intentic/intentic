import type { SecretGroupPick } from "@intentic/sandbox-contract/policy/secrets/secret-groups";
import { type SecretAbout, SecretAboutSchema } from "@intentic/sandbox-contract/schemas/secrets";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";

// WHAT EACH SECRET IS FOR, AS SOMEBODY SAID (2026-12-16): the group a person or an agent filed an inventory entry under
// (the Secrets page's "Move to…", `secrets group`, `--group` when an agent stores one) and how it came to be here (the
// conversation that asked for it, and the `--where` and `--link` it asked with). The page groups everything else from what
// the sandbox already knows (policy/secrets/secret-groups.ts); this file holds only what nothing else does. Keyed by the
// inventory's own key (a secret's name, a connection's id, a keyring entry's name), never a value. Kept in the auth root
// beside the stores it describes (mode 0600, off the file routes and the tree walk), since `.intentic/` is the agent's to
// write and a person's pick there would be the agent's to undo. Display only: nothing that decides where a secret may go
// or who releases it reads this.

const SecretNoteSchema = z.object({
    // The stored name is not held to SecretGroupNameSchema's length: a later, shorter limit must not strand a kept pick.
    group: z.object({ name: z.string().min(1), by: z.enum(["owner", "agent"]) }).optional(),
    about: SecretAboutSchema.optional(),
});
export type SecretNote = z.infer<typeof SecretNoteSchema>;

// key -> note, one entry per inventory key that has one, each parsed on its own.
export const secretNotesDocument = defineDocument({ root: "auth", path: "secret-notes.json", schema: SecretNoteSchema, granularity: "record" });

// What became of a group set: stored, or left as a person filed it, which an agent's word never changes.
export type GroupSet = "set" | "kept";

export interface SecretNotesStore {
    // Every note by inventory key; throws when the file exists and cannot be read, which a writer must never read as "no
    // notes" and the inventory reads as no facts.
    readonly all: () => Promise<Readonly<Record<string, SecretNote>>>;
    // Files an entry under `group`, or with undefined back under the one the sandbox works out. `by` is who asks: an
    // agent's call over a person's pick changes nothing and answers "kept".
    readonly setGroup: (key: string, group: string | undefined, by: SecretGroupPick["by"]) => Promise<GroupSet>;
    // How it came to be here. "first" keeps one already recorded: a value set on the page later does not unsay that an
    // agent asked for it.
    readonly setAbout: (key: string, about: SecretAbout, keep?: "first") => Promise<void>;
    // The entry is gone: its note goes with it, so a new secret under the name starts with none. Whether there was one.
    readonly remove: (key: string) => Promise<boolean>;
}

type Notes = Readonly<Record<string, SecretNote>>;

// A note with nothing left in it is no note.
const withNote = (notes: Notes, key: string, note: SecretNote): Notes => {
    const { [key]: _dropped, ...rest } = notes;
    return note.group === undefined && note.about === undefined ? rest : { ...rest, [key]: note };
};

// The notes after a group set, or the same notes when an agent's call meets a person's pick.
interface GroupSetResult {
    readonly next: Notes;
    readonly outcome: GroupSet;
}
const groupSet = (notes: Notes, key: string, group: string | undefined, by: SecretGroupPick["by"]): GroupSetResult => {
    const held = notes[key];
    if (by === "agent" && held?.group?.by === "owner") {
        return { next: notes, outcome: "kept" };
    }
    const { group: _old, ...rest } = held ?? {};
    return { next: withNote(notes, key, group === undefined ? rest : { ...rest, group: { name: group, by } }), outcome: "set" };
};

const aboutSet = (notes: Notes, key: string, about: SecretAbout, keep: "first" | undefined): Notes => {
    const held = notes[key];
    if (keep === "first" && held?.about !== undefined) {
        return notes;
    }
    return withNote(notes, key, { ...held, about });
};

export const fileSecretNotes = (path: string): SecretNotesStore => {
    const file = openDocument(secretNotesDocument, path, {
        fallback: (): Record<string, SecretNote> => ({}),
        mode: 0o600,
        // A fresh file over an unreadable one would drop every group a person picked; refused, for the owner to fix.
        onUnreadable: "refuse",
    });
    return {
        all: async () => {
            const state = await file.state();
            if (state.unreadable) {
                throw new Error(`the secret notes at ${path} could not be read (${state.detail})`);
            }
            return state.value;
        },
        setGroup: async (key, group, by) => {
            let outcome: GroupSet = "set";
            await file.update((current) => {
                const set = groupSet(current, key, group, by);
                outcome = set.outcome;
                return set.next;
            });
            return outcome;
        },
        setAbout: async (key, about, keep) => {
            await file.update((current) => aboutSet(current, key, about, keep));
        },
        remove: async (key) => {
            let removed = false;
            await file.update((current) => {
                if (!(key in current)) {
                    return current;
                }
                removed = true;
                return withNote(current, key, {});
            });
            return removed;
        },
    };
};

// The same over memory, for the route suites (secrets-slice.testing.ts).
export const memorySecretNotes = (held: Notes = {}): SecretNotesStore => {
    let notes = held;
    return {
        all: async () => notes,
        setGroup: async (key, group, by) => {
            const set = groupSet(notes, key, group, by);
            notes = set.next;
            return set.outcome;
        },
        setAbout: async (key, about, keep) => {
            notes = aboutSet(notes, key, about, keep);
        },
        remove: async (key) => {
            const had = key in notes;
            notes = withNote(notes, key, {});
            return had;
        },
    };
};
