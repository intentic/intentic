import { usePoll } from "@intentic/ui/async";
import { useQueries } from "@tanstack/vue-query";
import { computed, type Ref, watch } from "vue";
import type { DesktopFolder } from "../../../app/environments/presence/desktopFolders";
import { useOwnSandbox } from "../../../app/environments/presence/ownSandbox";
import { sandboxScopeOf } from "../../../client/sandbox/scope/sandboxScopeOf";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { queryClient } from "../../../lib/queryPersistence";
import { filesOpenedIn } from "../../../models/workspace/search/recentFilesStore";
import { pinnedFolders } from "../../../models/workspace/tree/pinnedFolders";
import { offeredFolders } from "./offeredFolders";

// THE FOLDERS OF THE SANDBOX THIS PC CAME WITH, for a new tab of Intentic Browser's, which can list none itself
// (app/environments/presence/desktopFolders.ts): what tells the app of them. The press that puts one there is in a folder's
// menu (explorer/newTabRows.ts).

const TREE = `workspace.tree`;

/** Tells `tell` which there are once that sandbox is made, as they or the pins change, while `shown`: read every `everyMs`, and
 *  where this window is on it, as its daemon says so. Asleep, it has the ones it last had. */
export const followOwnFolders = (
    { shown, everyMs }: { readonly shown: Readonly<Ref<boolean>>; readonly everyMs: number },
    tell: (sandbox: string, folders: readonly DesktopFolder[]) => void,
): void => {
    const { sandboxes } = useSandbox();
    const own = useOwnSandbox();
    const id = computed(() => {
        const made = own.value?.making === undefined ? own.value?.id : undefined;
        return sandboxes.value.some((box) => box.id === made) ? made : undefined;
    });
    // The Files page's own read of the shared tree, so with that sandbox in front there is one listing, kept up as it changes.
    const query = (sandbox: string) => ({ ...sandboxScopeOf(sandbox).query(TREE, {}, { unpersisted: true }), staleTime: everyMs - 1 });
    const read = (): void => {
        if (id.value !== undefined && sandboxScopeOf(id.value).supportsRoute(TREE)) {
            const { queryKey, ...options } = query(id.value);
            void queryClient.prefetchQuery({ ...options, queryKey: queryKey.value });
        }
    };
    // allow(product-polling): another sandbox has no event stream to this window, and only while a new tab may draw them
    const poll = usePoll({ everyMs, check: read, visible: shown });
    poll.start();
    watch(id, () => (shown.value ? read() : undefined));
    const reads = useQueries(
        { shallow: true, queries: computed(() => (id.value === undefined ? [] : [{ ...query(id.value), enabled: false }])) },
        queryClient,
    );
    const offered = computed(() => {
        const sandbox = id.value;
        const listed = reads.value[0];
        // Said of each reading, the same one again included: the files opened since are counted then.
        return sandbox === undefined || listed?.data === undefined || listed.dataUpdatedAt === 0
            ? undefined
            : { sandbox, folders: offeredFolders(listed.data.tree, { pinned: pinnedFolders(sandbox), recent: filesOpenedIn(sandbox) }) };
    });
    watch(offered, (now) => (now === undefined ? undefined : tell(now.sandbox, now.folders)), { immediate: true });
};
