import {
    type ArchiveAnswer,
    type ArchiveHit,
    type ArchiveProblem,
    type AppsState,
    SANDBOX_PLACE,
} from "@intentic/sandbox-contract/schemas/native-apps";

/* Debian's other apps in Get apps (GET /apps/archive). The polled catalog stays the curated list. A search is its own
   request, and one app opened by its address is looked up on its own. */

export interface ArchiveView {
    readonly hits: readonly ArchiveHit[];
    readonly total: number;
    readonly pending: boolean;
    readonly problem: ArchiveProblem | undefined;
}

export const archiveIdle = (): ArchiveView => ({ hits: [], total: 0, pending: false, problem: undefined });

/** A search just asked: the previous hits go, and the empty-catalog offer waits until this answers. */
export const archiveAsked = (): ArchiveView => ({ hits: [], total: 0, pending: true, problem: undefined });

/** Keep earlier pages on a failed read, so the next press retries the same offset. Older daemons omit the total. */
export const archiveAnswered = (answer: ArchiveAnswer, previous: ArchiveView = archiveIdle()): ArchiveView => {
    if (answer.problem !== undefined) {
        return { ...previous, pending: false, problem: answer.problem };
    }
    const hits = [...previous.hits, ...answer.hits];
    return { hits, total: answer.total ?? hits.length, pending: false, problem: undefined };
};

/** The archive query for this search, or none: a computer, a daemon without the route, or fewer than two characters. */
export const archiveQueryOf = (search: string, place: string | undefined, supported: boolean): { readonly q: string } | undefined => {
    const q = search.trim().slice(0, 80);
    if (!supported || place !== SANDBOX_PLACE || q.length < 2) {
        return undefined;
    }
    return { q };
};

/** The catalog plus one Debian app it does not already list. A curated listing is left as it is. */
export const withHit = (state: AppsState, hit: ArchiveHit): AppsState => {
    if (state.listings.some((listing) => listing.id === hit.listing.id)) {
        return state;
    }
    return { ...state, listings: [...state.listings, hit.listing], fits: [...state.fits, hit.fit] };
};

/** The locale key for why Debian's list was not read. */
export const archiveProblemKey = (problem: ArchiveProblem): `run.apps.debianList${"Offline" | "Signature" | "Unread"}` => {
    switch (problem) {
        case "offline":
            return "run.apps.debianListOffline";
        case "signature":
            return "run.apps.debianListSignature";
        case "unread":
            return "run.apps.debianListUnread";
    }
};
