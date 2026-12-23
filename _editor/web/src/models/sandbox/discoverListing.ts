import { extensionIdOf, extensionTitleOf } from "@intentic/extension-manifest";
import { isShaPinned, type RegistryEntry } from "@intentic/registry";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import type { Tip } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";

// What a registry row becomes once this sandbox is checked against it: installable, installed, blocked or unavailable.
// Joined on the manifest identity (`publisher.name`), not the capability id, since that can be renamed while the identity
// can't. A commit the registry hasn't admitted stays installable, flagged `unaudited`.
//
// (2026-12-23) One that is installed says nothing else here. Whether it has an update, and whether the registry blocked
// it, is the daemon's answer on the Installed tab: this side used to compare commits itself and contradicted it.

export type ListingStateKind = "installable" | "installed" | "blocked" | "unavailable";

export interface ListingState {
    readonly kind: ListingStateKind;
    /** The button's word; absent when there is no button to press. */
    readonly action?: string;
    /** Why it can't be installed, in the reader's words; a disabled control with no reason reads as a bug. */
    readonly reason?: string;
    /** The listed commit hasn't passed the registry's current security audit; acting on it needs an explicit yes. */
    readonly unaudited?: true;
}

/** What an install from a listing came to, once the host has reconciled: the page's receipt. */
export interface InstallOutcome {
    /** The id it is installed under here, when the refreshed list has it. */
    readonly id: string | undefined;
    /** Why it did not start in this browser, in the host's words; undefined when it did. */
    readonly problem: string | undefined;
    /** It declares settings, which its page on the Installed tab is where to fill in. */
    readonly settings: boolean;
}

export interface DiscoverListing {
    readonly entry: RegistryEntry;
    /** What it is called, before it is installed as after. */
    readonly title: string;
    readonly state: ListingState;
    /** Everything the filter box may match on, pre-lowercased. */
    readonly search: string;
}

// Whether the nightly scan found a problem at this row's pinned commit; absent means no scan ran, not a clean bill.
// `bundle: "none"` is a daemon-only extension with no browser bundle, which loads fine.
export const checksProblem = (entry: RegistryEntry): string | undefined => {
    if (entry.checks === undefined) {
        return undefined;
    }
    if (entry.checks.manifest !== `ok`) {
        return t(`sandbox.discoverListing.atPinnedCommit`, { problem: entry.checks.manifest });
    }
    return entry.checks.bundle === `ok` || entry.checks.bundle === `none`
        ? undefined
        : t(`sandbox.discoverListing.bundleAtPinnedCommit`, { problem: entry.checks.bundle });
};

export const checksOk = (entry: RegistryEntry): boolean => entry.checks !== undefined && checksProblem(entry) === undefined;

// The scan's verdict at the pinned commit as a hover card: the short commit, and whichever check failed, in the scan's
// own words (the registry's text, verbatim, since a verdict with no stated reason is an opinion). Absent when it passed.
export const checksTip = (entry: RegistryEntry): Tip | undefined => {
    const checks = entry.checks;
    if (checks === undefined || checksProblem(entry) === undefined) {
        return undefined;
    }
    const failed =
        checks.manifest === `ok`
            ? { label: t(`sandbox.discoverListing.bundle`), value: checks.bundle }
            : { label: t(`sandbox.discoverListing.manifest`), value: checks.manifest };
    return {
        title: t(`sandbox.discoverListing.scanFailed`),
        tone: `warning`,
        rows: [{ label: t(`sandbox.words.commit`), value: checks.sha.slice(0, 7) }, failed],
    };
};

// Having it settles the rest. Then a block, then whether the pointer names one exact commit to clone.
export const listingState = (entry: RegistryEntry, installed: readonly ExtensionSummary[]): ListingState => {
    if (installed.some((extension) => extensionIdOf(extension.manifest) === entry.name)) {
        return { kind: `installed` };
    }
    if (entry.trust === `blocked`) {
        return { kind: `blocked`, reason: entry.trustReason ?? t(`sandbox.discoverListing.blockedByRegistry`) };
    }
    if (entry.install === undefined) {
        return { kind: `unavailable`, reason: t(`sandbox.discoverListing.publishedSomewhereSandboxCant`) };
    }
    if (!isShaPinned(entry.install)) {
        // Reads and links fine; not a one-click install, since code runs trusted here and a branch isn't a promise.
        return { kind: `unavailable`, reason: t(`sandbox.discoverListing.listingNamesNoExact`) };
    }
    return { kind: `installable`, action: t(`sandbox.discoverListing.install`), ...(entry.admitted ? {} : { unaudited: true as const }) };
};

// Pre-lowercased and wider than the card shows: matches on description and publisher too, not just name.
const searchTextOf = (entry: RegistryEntry): string =>
    [entry.name, extensionTitleOf(entry), entry.description, entry.category, entry.version]
        .filter((part) => part !== undefined && part !== ``)
        .join(` `)
        .toLowerCase();

export const toListing = (entry: RegistryEntry, installed: readonly ExtensionSummary[]): DiscoverListing => ({
    entry,
    title: extensionTitleOf(entry),
    state: listingState(entry, installed),
    search: searchTextOf(entry),
});

const FIRST_PARTY = `intentic`;

/** Who published it, when that is worth saying: the first-party publisher is the default, and goes unsaid. */
export const publisherShown = (publisher: string): string | undefined => (publisher === `` || publisher === FIRST_PARTY ? undefined : publisher);

/** The publisher half of a listing's `publisher.name`; empty for a name with no dot, which still has to draw as something. */
export const publisherOf = (name: string): string => name.slice(0, Math.max(0, name.indexOf(`.`)));

// What can be installed here now, best first: what a person vouched for, then the registry's own order, then what is
// blocked or can't be cloned, listed because the reader looked for it and last because it leads nowhere.
const rankOf = (listing: DiscoverListing): number =>
    listing.state.kind !== `installable` ? 2 : listing.entry.trust === `verified` ? 0 : 1;

/** The listings this sandbox does not have. */
export const listingsToAdd = (listings: readonly DiscoverListing[]): readonly DiscoverListing[] =>
    listings.filter((listing) => listing.state.kind !== `installed`).toSorted((left, right) => rankOf(left) - rankOf(right));
