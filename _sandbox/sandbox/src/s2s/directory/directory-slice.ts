import { join } from "node:path";
import { resolveAddress } from "@intentic/sandbox-contract/s2s";
import type { CompositionCore, Services } from "../../composition.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { defineSlice } from "../../seams/slice.js";
import { daemonAddressing } from "../s2s-slice.js";
import { createListing, type S2sListingService } from "./directory-listing.js";
import { ingressDirectory } from "./directory-platform.js";
import { createDirectorySearch, type DirectorySearch } from "./directory-search.js";
import { s2sListingDocument } from "./listing-store.js";

// THE DIRECTORY as a member of the daemon's services (`services.s2sDirectory`): this sandbox's own listing and card, and
// searches of the platform's directory checked against each card's own address; and what runs beside them while the
// daemon is up, the announce and withdraw retries and the card's renewal.

export interface S2sDirectory {
    readonly listing: S2sListingService;
    readonly search: DirectorySearch["search"];
}

export interface S2sDirectorySlice {
    readonly s2sDirectory: S2sDirectory;
}

// The daemon trusts no attestation issuer of its own yet: an issuer list is the network extension's setting, not one the
// daemon reads, so every hit's `trustedVouches` is 0 until a sandbox-wide setting exists.
const NO_TRUSTED_ISSUERS = async (): Promise<readonly string[]> => [];

export const s2sDirectorySlice = defineSlice<S2sDirectorySlice>({
    build: ({ config, logger, whole }: Pick<CompositionCore, "config" | "logger" | "whole">) => {
        const { problem, addressIo } = daemonAddressing(config);
        const platform = ingressDirectory(config);
        // Read through `whole` when asked: the identity and the contacts are composed beside this slice.
        const identity = () => whole().s2sIdentity;
        const search = createDirectorySearch({
            identity,
            platform,
            resolve: async (address) => resolveAddress(address, addressIo),
            hostProblem: problem,
            contacts: { list: async () => whole().s2s.contacts.list() },
            trustedIssuers: NO_TRUSTED_ISSUERS,
            now: Date.now,
        });
        return {
            s2sDirectory: {
                listing: createListing({
                    path: join(config.historyRoot, s2sListingDocument.path),
                    identity,
                    platform,
                    now: Date.now,
                    logger,
                    changed: () => publishRuntimeChange("directory"),
                }),
                search: search.search,
            },
        };
    },
});

/** Signs, announces and withdraws what is due, now, whenever that falls, and after every key or domain change. Unref'd. */
export const startS2sDirectory = (services: Pick<Services, "s2sDirectory" | "s2sIdentity">): (() => void) => {
    const { listing } = services.s2sDirectory;
    const stops = [listing.start(), services.s2sIdentity.onRotated(listing.kick), services.s2sIdentity.onDomainsChanged(listing.kick)];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
