import type { CompositionCore } from "../composition.js";
import { followPcDownloads } from "../app-state/homes/pc-downloads.js";
import { defineSlice } from "../seams/slice.js";
import { placeArrivalsBy } from "../workspace/downloads/landing.js";
import { createFiling, type FilingService } from "./filing.js";
import { filingModels } from "./filing-models.js";
import { fileFilingStore } from "./filing-store.js";

export interface FilingSlice {
    // Where each file that arrives goes, and what was said and learned of that (filing.ts).
    readonly filing: FilingService;
}

let unfollowPc = (): void => undefined;

export const filingSlice = defineSlice<FilingSlice>({
    build: ({ workspace, logger, whole }: Pick<CompositionCore, "workspace" | "logger" | "whole">) => {
        const filing = createFiling({ root: workspace.root, store: fileFilingStore(workspace.root), models: filingModels(whole), logger });
        placeArrivalsBy(filing);
        unfollowPc = followPcDownloads(filing.pcAt);
        return { filing };
    },
    stop: ({ filing }) => {
        placeArrivalsBy(undefined);
        unfollowPc();
        filing.pcAt(undefined);
    },
});
