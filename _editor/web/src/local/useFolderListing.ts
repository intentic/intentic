import { computed } from "vue";
import { localFace } from "../app/environments/local";
import { useWorkspaceTree } from "../models/workspace/tree/useWorkspaceTree";

// How far the listing of this page's own folder is, for what is drawn in its place. A document opened on its own shows
// nothing of its folder, so it never waits for one.

export const useFolderListing = () => {
    const { listingOf, keepListed, hasSnapshot, error } = useWorkspaceTree();
    keepListed(() => ``);
    const isFolder = localFace()?.file === undefined;
    return {
        // The page's connection to the app's sidecar still opening, or the walk still under way. Said as such, never as an
        // empty folder: until the listing is in, nothing is known about what is there.
        loading: computed(() => isFolder && !hasSnapshot.value && error.value === undefined),
        // Its listing has come back with nothing to draw.
        empty: computed(() => isFolder && hasSnapshot.value && listingOf(``)?.length === 0 && error.value === undefined),
        // Its files are drawn, or its listing has said why they cannot be.
        settled: computed(() => hasSnapshot.value || error.value !== undefined),
    };
};
