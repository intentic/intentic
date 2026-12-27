import { setImmediate as yieldTurn } from "node:timers/promises";
import type { Logger } from "pino";
import type { SearchIndex, SearchKind } from "./search-index.js";
import type { SpokenLine } from "./transcript-search.js";

// Fills the search index off the request path:
// - a first run or schema bump
// - turns recorded while the daemon was down
// - runtime sessions no turn of ours appends to
// Yields between sources so the daemon keeps serving; a source's version is one cheap stat (byte size, or size+mtime
// for sessions).

// How long a pass runs before it says how far it got, and then how often. A pass is short whenever little is behind,
// which is every pass but a first one or a rebuild: each re-reads the one or two records a running turn just grew, and
// logged both a start and an end line at info for it, 578 and 577 of them in one daemon.log. Those now go to debug.
const LOG_MS = 30_000;

export interface BackfillSource {
    readonly key: string;
    // Current version; undefined still counts as one, pinning an empty source as seen so it's not re-read.
    readonly version: () => Promise<string | undefined>;
    readonly lines: () => Promise<readonly SpokenLine[]>;
}

export interface BackfillRequest {
    readonly kind: SearchKind;
    readonly sources: readonly BackfillSource[];
    // True for sessions, whose unlisted entries are outside the window; false for conversations, pruned elsewhere.
    readonly prune: boolean;
    // Told as the pass goes how many of the sources are in the index, or passed by, so a search answered mid-pass can say how
    // much of it was read.
    readonly progress?: (done: number, of: number) => void;
}

export interface BackfillOutcome {
    readonly indexed: number;
    readonly skipped: number;
    readonly forgotten: number;
    readonly failed: number;
}

const NONE = "none";

// How many lines are read ahead of a write: what the index commits together (search-index-worker.ts).
const GROUP_LINES = 2_000;

// One source as it was read, waiting for the ones it is written with.
interface ReadSource {
    readonly source: BackfillSource;
    readonly version: string;
    readonly lines: readonly SpokenLine[];
}

// One pass; never rejects. A source that cannot be read costs only itself: it stays un-indexed and is retried next
// pass, rather than failing the whole sweep.
export const backfillSearchIndex = async (
    index: SearchIndex,
    request: BackfillRequest,
    logger: Logger,
    signal?: AbortSignal,
): Promise<BackfillOutcome> => {
    const known = await index.versions(request.kind);
    const listed = new Set(request.sources.map((source) => source.key));
    let indexed = 0;
    let skipped = 0;
    let failed = 0;
    let announcedAt = 0;
    const started = Date.now();

    const failedOn = (error: unknown, keys: readonly string[]): void => {
        failed += keys.length;
        logger.warn({ err: error, kind: request.kind, keys }, "search index: source not indexed");
    };
    // Only a pass long enough to be waited on says how far it got, then at a human cadence.
    const announce = (): void => {
        const now = Date.now();
        if (now - started > LOG_MS && now - announcedAt > LOG_MS) {
            announcedAt = now;
            logger.info({ kind: request.kind, indexed, skipped, of: request.sources.length }, "search index: backfilling");
        }
    };
    // A source as it stands now; undefined for one that is current, or cannot be read.
    const read = async (source: BackfillSource, held: string | undefined): Promise<ReadSource | undefined> => {
        try {
            const version = (await source.version()) ?? NONE;
            if (held !== version) {
                return { source, version, lines: await source.lines() };
            }
            skipped += 1;
        } catch (error) {
            failedOn(error, [source.key]);
        }
        return undefined;
    };
    // A turn that settled since a source was read is in the index already, and this older reading would take it back out: a
    // source that moved meanwhile is read again.
    const stillCurrent = async (one: ReadSource): Promise<ReadSource | undefined> =>
        ((await one.source.version().catch(() => undefined)) ?? NONE) === one.version ? one : read(one.source, undefined);
    let group: ReadSource[] = [];
    const write = async (): Promise<void> => {
        const sources = (await Promise.all(group.map(stillCurrent))).flatMap((one) => (one === undefined ? [] : [{ key: one.source.key, version: one.version, lines: one.lines }]));
        group = [];
        try {
            await index.putAll(request.kind, sources);
            indexed += sources.length;
            announce();
        } catch (error) {
            failedOn(
                error,
                sources.map(({ key }) => key),
            );
        }
    };

    for (const source of request.sources) {
        if (signal?.aborted === true) {
            break;
        }
        const one = await read(source, known.get(source.key));
        if (one !== undefined) {
            group.push(one);
        }
        if (group.reduce((lines, { lines: { length } }) => lines + length, 0) >= GROUP_LINES) {
            await write();
        }
        request.progress?.(indexed + skipped + failed, request.sources.length);
        // Yields the loop between sources so a long backfill hums in the background instead of stalling it: a turn of the
        // event loop, not a timer, so I/O waiting behind it runs first and nothing sleeps.
        await yieldTurn();
    }
    if (group.length > 0) {
        await write();
        request.progress?.(indexed + skipped + failed, request.sources.length);
    }

    let forgotten = 0;
    if (request.prune) {
        for (const key of known.keys()) {
            if (!listed.has(key)) {
                await index.forget(key);
                forgotten += 1;
            }
        }
    }

    // At info only for a pass that announced itself; a short one that changed something is a debug line, and a no-op
    // pass says nothing at all.
    const outcome = { kind: request.kind, indexed, skipped, forgotten, failed, ms: Date.now() - started };
    if (announcedAt > 0) {
        logger.info(outcome, "search index: backfill complete");
    } else if (indexed + forgotten + failed > 0) {
        logger.debug(outcome, "search index: backfill complete");
    }
    return { indexed, skipped, forgotten, failed };
};
