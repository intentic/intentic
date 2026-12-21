import { join } from "node:path";
import type { CompositionCore } from "../../composition.js";
import { defineSlice } from "../../seams/slice.js";
import { type CardPlatform, createCardPlatform } from "./card-platform.js";
import { type CardReconciler, createCardReconciler } from "./card-reconcile.js";
import { type CardStore, fileCardStore, walletCardsDocument } from "./card-store.js";

export interface CardSlice {
    // (2026-12-21) The sandbox's record of its card purchases (card-store.ts), the platform's card door (card-platform.ts),
    // and what closes the purchases still open by the platform's word (card-reconcile.ts). The details of a live card are
    // the secrets slice's (`cardSecrets`).
    readonly cardStore: CardStore;
    readonly cardPlatform: CardPlatform;
    readonly cardReconcile: CardReconciler;
}

export const cardSlice = defineSlice<CardSlice>({
    build: ({ workspace, config, logger, whole }: Pick<CompositionCore, "workspace" | "config" | "logger" | "whole">) => {
        const cardStore = fileCardStore(join(workspace.root, walletCardsDocument.path));
        const cardPlatform = createCardPlatform(config);
        const cardReconcile = createCardReconciler(() => ({
            platform: cardPlatform,
            store: cardStore,
            secrets: whole().cardSecrets,
            audit: (event) => whole().audit.record(event),
            warn: (message, error) => logger.warn({ err: error }, message),
        }));
        return { cardStore, cardPlatform, cardReconcile };
    },
    stop: ({ cardReconcile }) => cardReconcile.stop(),
});
