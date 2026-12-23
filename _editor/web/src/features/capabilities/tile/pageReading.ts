import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { useLoadingReveal } from "@intentic/ui/loading-reveal";
import { computed, type Ref } from "vue";

// WHAT IS NOT KNOWN YET IS DRAWN AS NOT KNOWN YET (2026-12-23). A tile opened by its address is a tile's page from the
// first frame, not the whole catalog until the extensions say what it is; and one whose connections have not been read is
// not an empty one, so its new-connection form waits. A read answered in a blink draws nothing in between.

type Read = Readonly<Ref<{ readonly state: string }>>;

export interface ReadingHost {
    // The address names a tile, and which; the tile itself is known once the extensions are read.
    readonly tileOpen: Readonly<Ref<boolean>>;
    readonly tile: Readonly<Ref<string>>;
    readonly selected: Readonly<Ref<CapabilityCatalogEntry | undefined>>;
    readonly extensions: Read;
    readonly connections: Read;
}

export const usePageReading = ({ tileOpen, tile, selected, extensions, connections }: ReadingHost) => {
    const unread = computed(() => {
        const unnamed = extensions.value.state === `waiting`;
        const unlisted = connections.value.state === `waiting`;
        if (!tileOpen.value) {
            return unnamed || unlisted;
        }
        return selected.value === undefined ? unnamed : unlisted;
    });
    const outlined = useLoadingReveal(unread, tile);
    return {
        // Its outline is up, once the wait is long enough to see.
        outlined,
        opening: computed(() => unread.value || outlined.value),
        // The connections could not be read: the page says so above, and a tile offers no form, which might be one for a
        // connection that exists.
        unreadable: computed(() => connections.value.state === `failed`),
    };
};
