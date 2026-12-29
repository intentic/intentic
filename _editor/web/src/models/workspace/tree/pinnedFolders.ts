import { shallowRef } from "vue";
import { z } from "zod";
import { pinnedFoldersKey, storedJson, storeJson } from "../../../app/storage/browserStorage";

// THE FOLDERS THIS PERSON PUT ON A NEW TAB (2026-12-29), of the sandbox their PC came with, in the order they did. Kept by
// sandbox and not with what follows the account: another PC's own sandbox has other folders.

const StoredSchema = z.array(z.string());

// Counts the writes, here and in this browser's other windows, since storage by itself says nothing to a reader.
const writes = shallowRef(0);
globalThis.window?.addEventListener(`storage`, (event) => {
    if (event.key === null || event.key.startsWith(pinnedFoldersKey())) {
        writes.value += 1;
    }
});

/** Those of `sandbox`, read again as they change. */
export const pinnedFolders = (sandbox: string): readonly string[] => {
    void writes.value;
    return storedJson(pinnedFoldersKey(sandbox), StoredSchema) ?? [];
};

export const pinFolder = (sandbox: string, path: string, on: boolean): void => {
    const others = pinnedFolders(sandbox).filter((pinned) => pinned !== path);
    storeJson(pinnedFoldersKey(sandbox), on ? [...others, path] : others);
    writes.value += 1;
};
