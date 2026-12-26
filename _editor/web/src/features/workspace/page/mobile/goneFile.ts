import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { computed, type ComputedRef, ref, watch } from "vue";

/* A LINK TO A FILE THAT IS NOT THERE, on the phone's one-file screen: deleted or moved since the link was made, or gone
   while it was read. Said where the file would be (<FileMissing>), and back leads to where the link was; it once opened
   the list of files without a word (2026-12-26). A link that names a folder shows the folder. */

export const useGoneFile = (
    openPath: () => string | undefined,
    entry: (path: string) => WorkspaceTreeEntry | undefined,
    showFolder: (path: string) => void,
): { readonly missing: ComputedRef<string | undefined>; readonly onGone: (path: string) => void } => {
    const gone = ref<string>();
    watch(openPath, () => {
        gone.value = undefined;
    });
    return {
        missing: computed(() => (gone.value === openPath() ? gone.value : undefined)),
        onGone: (path) => {
            if (entry(path)?.type === `dir`) {
                showFolder(path);
                return;
            }
            gone.value = path;
        },
    };
};
