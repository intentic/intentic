import type { AreasList, AreaWrite } from "@intentic/sandbox-contract/schemas/areas";
import type { Saved } from "@intentic/sandbox-contract/schemas/revisions";
import { mapLoaded } from "@intentic/extension-api";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { rpcKey } from "../../../lib/queryKeys";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";

// Named parts of the workspace (`.intentic/config/areas.json`) via the daemon's areas routes. Readable by every
// member — a fenced person is shown the name of the fence they are behind, and a picker cannot offer what it cannot
// list — while the two writes are for whoever runs people and access, refused in-route for anyone else.

/**
 * `enabled` false holds the read, for the one tier the daemon refuses it: a guest reaches the list only while it
 * actually holds one, so a guest with no fence would otherwise open the Access tab onto a 403 it can do nothing about.
 */
export function useAreas(enabled?: MaybeRefOrGetter<boolean>) {
    const queryClient = useQueryClient();
    const { query, loaded } = useSandboxQuery({ ...rpcQuery(`areas.list`), ...(enabled === undefined ? {} : { enabled }) });

    const invalidate = (): Promise<void> => queryClient.invalidateQueries({ queryKey: rpcKey(`areas.list`) });

    // Upsert by id: saving an existing id edits that area, and everyone holding it moves with it. One naming the revision
    // it was read at is refused, carrying the area as it now stands, when the area moved since (schemas/revisions.ts).
    const save = useMutation({
        mutationFn: (area: AreaWrite): Promise<Saved> => sandboxRpc.areas.save(area),
        onSuccess: invalidate,
    });
    const remove = useMutation({
        mutationFn: (id: string) => sandboxRpc.areas.remove({ id }),
        onSuccess: invalidate,
    });

    // Each at the revision it was listed at, which a save made from it names.
    const areas = computed<AreasList[`areas`]>(() => query.data.value?.areas ?? []);
    return {
        areas,
        // An area is named on screen the way it is named everywhere else; an id with no area behind it reads as
        // itself rather than vanishing, since whoever holds it still holds it.
        labelOf: (id: string): string => areas.value.find((area) => area.id === id)?.label ?? id,
        loaded: computed(() => mapLoaded(loaded.value, (answer) => answer.areas)),
        save,
        remove,
    };
}
