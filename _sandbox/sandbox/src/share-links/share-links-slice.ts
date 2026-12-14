import { join } from "node:path";
import type { CompositionCore } from "../composition.js";
import { defineSlice } from "../seams/slice.js";
import { fileShareLinkStore, shareLinksDocument, type ShareLinkStore } from "./share-links-store.js";

export interface ShareLinksSlice {
    // The links this sandbox made, with their keys, in the auth root; the copies themselves are the platform's.
    readonly shareLinks: ShareLinkStore;
}

export const shareLinksSlice = defineSlice<ShareLinksSlice>({
    build: ({ authRoot }: Pick<CompositionCore, "authRoot">) => ({ shareLinks: fileShareLinkStore(join(authRoot, shareLinksDocument.path)) }),
});
