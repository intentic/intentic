import type { FoundFile } from "@intentic/sandbox-contract/schemas/computer-files";
import { iconForEntry, useSettled } from "@intentic/ui";
import { computed, type ComputedRef, type Ref } from "vue";
import { useRouter } from "vue-router";
import { FIND_FLOOR, FIND_PAUSE_MS, type FoundOn, useComputerFind } from "../../models/computer-files/computerFiles";
import { type FileComputer, useFileComputers } from "../../models/computer-files/fileComputers";
import { filesRoute } from "../../models/sandbox/devices/deviceLinks";
import type { PaletteRow } from "./useJumpRows";

// THE PALETTE'S COMPUTERS: a file looked for by name on every connected computer that can answer, opened in that
// computer's Files. Only when the palette is pointed at them (`%`): a search walks a person's disk for up to ten seconds,
// which nobody asked for by typing an agent's name.

export interface ComputerDoor {
    readonly key: string;
    readonly connection: string;
    /** The computer, and which side of it where it has several. */
    readonly label: string;
}

const doorsOf = (computers: readonly FileComputer[]): ComputerDoor[] =>
    computers.flatMap(({ key, label, sides }) =>
        sides.flatMap((side) =>
            side.state === `ready` ? [{ key, connection: side.connection, label: sides.length === 1 ? label : `${label} · ${side.title}` }] : [],
        ),
    );

const NO_MARKS = { tone: undefined, chord: undefined, recent: false } as const;

/** The connections that can be searched now; none is a palette that offers no computers. */
export const useComputerDoors = (wanted: Ref<boolean>): ComputedRef<ComputerDoor[]> => {
    const computers = useFileComputers(wanted);
    return computed(() => doorsOf(computers.value));
};

/** What is typed (`text`) looked for on them, while the palette is pointed at them (`scoped`). */
export const useComputerRows = (doors: Ref<readonly ComputerDoor[]>, text: Ref<string>, scoped: Ref<boolean>) => {
    const router = useRouter();
    const settled = useSettled(text, FIND_PAUSE_MS, { trim: true });
    const typed = computed(() => scoped.value && text.value.length >= FIND_FLOOR);
    const found = useComputerFind(
        () => (typed.value ? doors.value.map((door) => door.connection) : []),
        () => settled.value,
    );
    const place = ({ kind, path, folderPath }: FoundFile) => (kind === `folder` ? { folder: path } : { folder: folderPath, file: path });
    const rowOf = ({ computer, hit }: FoundOn): PaletteRow[] => {
        const door = doors.value.find(({ connection }) => connection === computer);
        return door === undefined
            ? []
            : [
                  {
                      kind: `computer`,
                      key: `computer:${computer}:${hit.path}`,
                      // Ranked by the computer already.
                      score: 1,
                      title: hit.name,
                      detail: doors.value.length === 1 ? hit.folder : `${door.label} · ${hit.folder}`,
                      icon: iconForEntry(hit.name, hit.kind === `folder` ? `dir` : `file`, false),
                      ...NO_MARKS,
                      run: () => void router.push(filesRoute(door.key, { connection: computer, ...place(hit) })),
                  },
              ];
    };
    // Nothing typed yet lists the computers, each opening on its files.
    const doorRow = ({ key, connection, label }: ComputerDoor): PaletteRow => ({
        kind: `computer`,
        key: `computer:${connection}`,
        score: 1,
        title: label,
        detail: undefined,
        icon: `desktop`,
        ...NO_MARKS,
        run: () => void router.push(filesRoute(key, { connection })),
    });
    return {
        rows: computed<readonly PaletteRow[]>(() => (!scoped.value ? [] : typed.value ? found.hits.value.flatMap(rowOf) : doors.value.map(doorRow))),
        searching: found.searching,
        pending: computed(() => typed.value && settled.value !== text.value),
        truncated: computed(() => typed.value && found.stopped.value !== undefined),
        error: found.error,
    };
};
