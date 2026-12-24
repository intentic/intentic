import { join } from "node:path";
import { resolveAddress } from "@intentic/sandbox-contract/s2s";
import { listingPlatformOf } from "@intentic/sandbox-contract/schemas/s2s-listing";
import type { CompositionCore, Services } from "../../composition.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { defineSlice } from "../../seams/slice.js";
import { readPlatformRow } from "../../store/platform/platform-row.js";
import { daemonAddressing } from "../s2s-slice.js";
import { createListing, type S2sListingService } from "./directory-listing.js";
import { ingressDirectory, listedDirectory } from "./directory-platform.js";
import { createDirectorySearch, type DirectorySearch } from "./directory-search.js";
import { createListedOn, type S2sListedOnService } from "./listed-on.js";
import { s2sListedOnDocument } from "./listed-on-store.js";
import { s2sListingDocument } from "./listing-store.js";

// THE DIRECTORY as a member of the daemon's services (`services.s2sDirectory`): this sandbox's own listing and card, the
// other platforms it is listed on besides its home, and searches of the platform's directory checked against each card's
// own address; and what runs beside them while the daemon is up, the announce and withdraw retries and the card's renewal.

export interface S2sDirectory {
    readonly listing: S2sListingService;
    readonly listedOn: S2sListedOnService;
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
        const changed = (): void => publishRuntimeChange("directory");
        const listing = createListing({ path: join(config.historyRoot, s2sListingDocument.path), identity, platform, now: Date.now, logger, changed });
        const listedOn = createListedOn({
            path: join(config.historyRoot, s2sListedOnDocument.path),
            identity,
            home: listing,
            homePlatform: listingPlatformOf(config.platform.url),
            platformRow: async () => readPlatformRow(config.historyRoot),
            directory: (at) => listedDirectory(at, problem),
            hostProblem: problem,
            now: Date.now,
            logger,
            changed,
        });
        return { s2sDirectory: { listing, listedOn, search: search.search } };
    },
});

/**
 * Signs, announces and withdraws what is due, now, whenever that falls, and after every key, domain or name change; and the
 * same card on every other platform it is listed on, whenever the home listing signs a new one or a person changes it.
 * Unref'd.
 */
export const startS2sDirectory = (services: Pick<Services, "s2sDirectory" | "s2sIdentity" | "presentation">): (() => void) => {
    const { listing, listedOn } = services.s2sDirectory;
    const stops = [
        listing.onCardChanged(listedOn.kick),
        listing.start(),
        listedOn.start(),
        services.s2sIdentity.onRotated(listing.kick),
        services.s2sIdentity.onDomainsChanged(listing.kick),
        // The owner renamed the sandbox: its document says the new name, so the card is signed and announced again.
        services.presentation.onChanged(listing.kick),
    ];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
