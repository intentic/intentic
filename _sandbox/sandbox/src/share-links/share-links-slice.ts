import { join } from "node:path";
import type { CompositionCore } from "../composition.js";
import { publicAddressOf } from "../env.config.js";
import { defineSlice } from "../seams/slice.js";
import { sandboxKeeper, type SandboxKeeper } from "./sandbox-keeper.js";
import { fileShareLinkStore, shareLinksDocument, type ShareLinkStore } from "./share-links-store.js";

export interface ShareLinksSlice {
    // The links this sandbox made, with their keys, in the auth root; the copies themselves are their keeper's.
    readonly shareLinks: ShareLinkStore;
    // The copies it keeps itself, and what their visitors are answered.
    readonly shareCopies: SandboxKeeper;
}

export const shareLinksSlice = defineSlice<ShareLinksSlice>({
    build: ({ authRoot, config }: Pick<CompositionCore, "authRoot" | "config">) => ({
        shareLinks: fileShareLinkStore(join(authRoot, shareLinksDocument.path)),
        shareCopies: sandboxKeeper({ historyRoot: config.historyRoot, origin: publicAddressOf(config).linksUrl }),
    }),
});
