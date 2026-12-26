import { computed, ref, shallowRef } from "vue";
import type { WorkingChange } from "@intentic/sandbox-contract/schemas/git/git";
import { type Row, rowKey } from "./changeRows";

// A PHONE READS THE CHANGES LIST ONE DIFF AFTER ANOTHER: a pressed row fills the screen, and the bar under it
// (DiffFileBar.vue) steps to its neighbours without the list between them. The order is the list's as it stood when the
// first was opened, so staging the file being read, which moves its row, never moves the reader.

export interface ReadRow {
    readonly row: Row;
    readonly change: WorkingChange;
}

export const usePhoneReading = (options: {
    /** The list as drawn. */
    readonly rows: () => readonly Row[];
    /** Where a row stands now: its own side, or the one it has moved to; undefined once committed or discarded. */
    readonly find: (row: Row) => ReadRow | undefined;
    readonly open: (read: ReadRow) => void;
}) => {
    const list = shallowRef<readonly Row[]>([]);
    const index = ref(0);

    const begin = (row: Row): void => {
        const rows = options.rows();
        const at = rows.findIndex((candidate) => rowKey(candidate) === rowKey(row));
        list.value = at === -1 ? [row] : rows;
        index.value = Math.max(at, 0);
    };

    // A file gone since is passed over; with none left on that side the reader stays where they are.
    const step = (delta: 1 | -1): void => {
        for (let next = index.value + delta; list.value[next] !== undefined; next += delta) {
            const found = options.find(list.value[next]!);
            if (found !== undefined) {
                index.value = next;
                options.open(found);
                return;
            }
        }
    };

    const current = computed<ReadRow | undefined>(() => {
        const row = list.value[index.value];
        return row === undefined ? undefined : options.find(row);
    });

    return { begin, step, current, index, total: computed(() => list.value.length) };
};
