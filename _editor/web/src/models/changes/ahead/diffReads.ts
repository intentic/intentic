import type { FileDiffs } from "@intentic/sandbox-contract/schemas/git/file-diffs";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { hashKey, type Query } from "@tanstack/vue-query";
import { unref } from "vue";
import { accessReasonOf } from "../../../client/sandbox/access/accessReason";
import { AMBIENT_READ, queryClient } from "../../../lib/queryPersistence";

// How a review's file diffs are read: a row alone, or many rows in one request. Either way the answer lands in the row's
// own cache entry, so a press finds what was read ahead of it, and joins a read of it already under way.
//
// A ROW THAT SAYS ITS REVISION IS FILED UNDER IT, and that entry never goes stale: the revision moves with either side of
// the diff, so what was read at one is that version for good. Filed by its path alone, every diff read ahead was thrown
// out by the next write anywhere in the workspace, up to once a second while an agent works, and a press nearly always
// found nothing and waited for the daemon (2026-12-26).

/** One row's diff as the cache files it, and how it is read alone. */
export interface DiffQuery {
    readonly queryKey: unknown[];
    readonly queryFn: () => Promise<FileDiff>;
    readonly staleTime: number | `static`;
    readonly gcTime: number;
    readonly retry: false;
}

/** Where a review's diffs come from: the working tree, or one conversation's copy. */
export interface DiffSource<Row> {
    readonly query: (row: Row) => DiffQuery;
    /** Rows one request may carry share this name. */
    readonly lot: (row: Row) => string;
    /** Reads several rows of one lot in one request; undefined for a daemon without the route. */
    readonly lots: () => ((rows: readonly Row[]) => Promise<FileDiffs>) | undefined;
}

// A diff is two whole texts, so one nobody looks at goes: soon where the next write outdates it anyway, and after a
// longer look elsewhere where it is still true.
const OUTDATED_BY_A_WRITE_GC_MS = 5 * 60 * 1000;
const REVISION_GC_MS = 30 * 60 * 1000;

/** `key` is the read's name and input, then its marks, then the sandbox, as `rpcKey` builds it. */
export const diffQuery = (key: readonly unknown[], read: () => Promise<FileDiff>, revision: string | undefined): DiffQuery => {
    // As the cache holds it: `rpcKey` names the active sandbox by its ref, which no comparison or hash here sees through.
    const queryKey = key.map(unref);
    return {
        queryKey,
        queryFn: () => read().then((body) => dropEarlier(queryKey, body)),
        // compat(daemon<1.475.0): a row without a revision; its diff is stale from the next write on, whichever file it was to.
        staleTime: revision === undefined ? Infinity : `static`,
        gcTime: revision === undefined ? OUTDATED_BY_A_WRITE_GC_MS : REVISION_GC_MS,
        // No retry: reading ahead must not multiply requests against a daemon having a moment, and a press asks again.
        retry: false,
    };
};

// Every version of one row's diff the cache holds, in the order they were asked for: same read, input and sandbox.
const versionsOf = (key: readonly unknown[]): Query[] => {
    const input = hashKey([key[1]]);
    return queryClient.getQueryCache().findAll({
        queryKey: key.slice(0, 2),
        predicate: (query) => query.queryKey.at(-1) === key.at(-1) && hashKey([query.queryKey[1]]) === input,
    });
};

// Lets go of the versions asked for before this one, as it lands: a file an agent rewrites every few seconds would
// otherwise keep two texts for every rewrite. One still on screen stays until it is not.
const dropEarlier = (key: readonly unknown[], body: FileDiff): FileDiff => {
    const versions = versionsOf(key);
    const hash = hashKey(key);
    const landed = versions.findIndex((version) => version.queryHash === hash);
    for (const query of versions.slice(0, Math.max(landed, 0))) {
        if (!query.isActive() && query.state.fetchStatus === `idle`) {
            queryClient.getQueryCache().remove(query);
        }
    }
    return body;
};

/** The row's diff as it stands now, when the cache has it. */
export const diffInHand = ({ queryKey, staleTime }: DiffQuery): FileDiff | undefined => {
    const state = queryClient.getQueryState<FileDiff>(queryKey);
    return state === undefined || (state.isInvalidated && staleTime !== `static`) ? undefined : state.data;
};

/** The newest version of the row's diff the cache has, its current one or not, to draw while the current one is read. */
export const lastDiff = ({ queryKey }: DiffQuery): FileDiff | undefined =>
    versionsOf(queryKey).findLast((query) => query.state.data !== undefined)?.state.data as FileDiff | undefined;

// What a lot's answer said of a row it brought nothing for: too large to send among others, or unreadable there (its
// reason is said when it is read alone). The entry keeps it, which is what stops the row being asked for ahead again.
class LeftOut extends Error {}
// The answer was full before it came to this row, which is asked for again.
class NotReached extends Error {}

/** Whether reading the row ahead has something to do: it is not in hand, on its way, or already refused to a lot. */
export const worthReading = (query: DiffQuery): boolean => {
    const state = queryClient.getQueryState(query.queryKey);
    return (
        diffInHand(query) === undefined && state?.fetchStatus !== `fetching` && !(state?.error instanceof LeftOut) && accessReasonOf(state?.error) === undefined
    );
};

// Rows waiting for a lot's answer, by their entry, each with how to stop waiting and be read alone.
const waiting = new Map<string, () => void>();

const fromLot = (query: DiffQuery, answer: Promise<FileDiff>): Promise<FileDiff> =>
    new Promise((resolve, reject) => {
        const hash = hashKey(query.queryKey);
        let parted = false;
        const part = (): void => {
            if (!parted) {
                parted = true;
                query.queryFn().then(resolve, reject);
            }
        };
        waiting.set(hash, part);
        const settled = (): void => {
            if (waiting.get(hash) === part) {
                waiting.delete(hash);
            }
        };
        answer.then(
            (body) => {
                settled();
                resolve(dropEarlier(query.queryKey, body));
            },
            (error: unknown) => {
                settled();
                if (parted) {
                    return;
                }
                // Somebody opened the row meanwhile: the lot had nothing for it, so it is read alone rather than failed.
                if (queryClient.getQueryCache().get(hash)?.isActive() === true) {
                    part();
                    return;
                }
                reject(error);
            },
        );
    });

/** Reads several rows of one lot in one request, each into its own entry. False when that brought it no further. */
export const readLot = async <Row>(source: DiffSource<Row>, rows: readonly Row[]): Promise<boolean> => {
    const ask = source.lots();
    if (ask === undefined) {
        return false;
    }
    const answer = ask(rows);
    const queries = rows.map((row) => source.query(row));
    const bodyAt = (at: number): Promise<FileDiff> =>
        answer.then(({ diffs }) => {
            const entry = diffs[at];
            if (entry?.diff === undefined) {
                throw entry === undefined ? new NotReached() : new LeftOut();
            }
            return entry.diff;
        });
    await Promise.allSettled(
        // Ambient: nobody is waiting on it, and a press that is asks for itself.
        queries.map((query, at) => queryClient.fetchQuery({ ...query, queryFn: () => fromLot(query, bodyAt(at)), meta: AMBIENT_READ })),
    );
    const answered = await answer.then(
        () => true,
        () => false,
    );
    // By what is left to read as well as by the answer: whoever asks lot after lot stops here if one changes nothing.
    return answered && queries.some((query) => !worthReading(query));
};

/** Somebody is waiting on the row: when it was asked for in a lot, it is read alone as well, and whichever comes first is it. */
export const waitForNoLot = (query: DiffQuery): void => waiting.get(hashKey(query.queryKey))?.();

/** Reads one row for somebody waiting on it. */
export const readDiff = (query: DiffQuery): Promise<FileDiff> => {
    waitForNoLot(query);
    return queryClient.fetchQuery(query);
};

/** Reads one row somebody may be about to press, or joins the read of it under way. */
export const readDiffAhead = async (query: DiffQuery): Promise<void> => {
    if (diffInHand(query) === undefined) {
        // allow(silent-catch): nobody has asked for it yet; the press that does reads it again and says why it failed.
        await queryClient.fetchQuery({ ...query, meta: AMBIENT_READ }).catch(() => undefined);
    }
};
