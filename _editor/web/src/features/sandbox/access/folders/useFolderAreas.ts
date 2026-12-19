import type { Area } from "@intentic/sandbox-contract/schemas/areas";
import { idFromName } from "../../../../lib/idFromName";
import { useAreas } from "../../../../models/sandbox/access/useAreas";

// FOLDERS, AS AN ACCESS NAMES THEM. What an access reaches is stored as area ids (schemas/areas.ts: a person's row, a
// profile, a role's fence all point at areas), and since 2026-12-19 nobody names an area: an access is given folders,
// and this turns the folders picked into the areas that admit exactly them. An area whose folders are all still picked
// is kept whole (one named before, "Marketing" over two folders, stays one id); every other folder is an area admitting
// that folder alone, an existing one when there is one, else one made now, labelled by its path so every surface that
// names areas reads the folder. Storage is unchanged, so a sandbox from before and its tracked areas.json read as they
// did, and a daemon that knows nothing of this enforces the same fence.

// An area's label is at most 60 characters (AreaSchema); a longer path is left unlabelled and named by its folder anyway.
const LABEL_MAX = 60;

/** What to call an area on screen: its own name when it was given one, else the folders it admits. */
export const areaName = (area: Pick<Area, `id` | `label` | `folders`>): string => {
    const folders = area.folders.join(`, `);
    return area.label !== undefined && area.label !== area.id && area.label !== folders ? area.label : folders;
};

export function useFolderAreas() {
    const { areas, save } = useAreas();
    const find = (id: string): Area | undefined => areas.value.find((area) => area.id === id);

    /** The folders these areas admit, each once, in the order the areas are held. An id with no area adds none. */
    const foldersOf = (held: readonly string[] | undefined): string[] => [...new Set((held ?? []).flatMap((id) => find(id)?.folders ?? []))];

    /**
     * The area ids that admit exactly `folders`, making the single-folder areas still missing. `held` is what the access
     * holds now: its areas whose folders all stay picked are kept, and an id no listed area has stays as it was, since
     * whoever holds it still holds it.
     */
    const areasFor = async (folders: readonly string[], held: readonly string[] | undefined): Promise<string[]> => {
        const kept = (held ?? []).filter((id) => {
            const area = find(id);
            return area === undefined || area.folders.every((folder) => folders.includes(folder));
        });
        const covered = new Set(kept.flatMap((id) => find(id)?.folders ?? []));
        const ids = [...kept];
        for (const folder of folders.filter((entry) => !covered.has(entry))) {
            const existing = areas.value.find((area) => area.folders.length === 1 && area.folders[0] === folder);
            if (existing !== undefined) {
                ids.push(existing.id);
                continue;
            }
            const id = idFromName(folder, [...areas.value.map((area) => area.id), ...ids], `folder`);
            await save.mutateAsync({ id, folders: [folder], ...(folder.length <= LABEL_MAX ? { label: folder } : {}) });
            ids.push(id);
        }
        return [...new Set(ids)];
    };

    return { areas, foldersOf, areasFor, find, saving: save.isPending };
}
