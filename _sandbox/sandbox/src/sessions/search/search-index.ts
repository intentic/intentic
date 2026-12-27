import type { MatchSnippet } from "@intentic/sandbox-contract/schemas/agent-search";
import { serialLock } from "@intentic/base/async";
import { siblingModule, workerCalls } from "@intentic/base/worker-calls";
import type { LineVia, SpokenLine } from "./transcript-search.js";

// What was said, indexed durably and written forward as turns settle, so a search reads only this, never the
// transcripts. The SQLite work runs on a worker thread (search-store.ts, search-index-worker.ts): a cold-cache query
// measured 2.2 s and a backfill put 1.3 s, and on the daemon's own loop either one froze every terminal and stream.

// A conversation (fleet board) or a runtime session (history list); kept apart so neither route pays for the other's
// rows.
export type SearchKind = "conversation" | "session";

// A search's evidence for one source: which of its lines it is quoted by, whose, how many of them matched, and for a deed
// what kind it was. Not the words: a common one is in thousands of sources, a screen shows forty, and reading a line of each
// was 100 MB off the disk a keystroke (2026-12-27). `quote` reads them for the ones to be shown.
export interface FoundLine extends Omit<MatchSnippet, "text"> {
    readonly line: number;
    readonly via?: LineVia;
}

// The same with its words: the matched line, windowed around the hit.
export interface QuotedLine extends MatchSnippet {
    readonly via?: LineVia;
}

// What one read of the index finds, of either kind.
export type SearchAnswer = Readonly<Record<SearchKind, Map<string, FoundLine>>>;

export interface SearchOptions {
    // Admits what the conversation did (tool calls, question cards, notices, runs) after what was said; off, speech only.
    readonly deeds?: boolean;
    // Whoever asked is still waiting. A search nobody waits for any more is never made.
    readonly signal?: AbortSignal | undefined;
}

export interface SearchIndexMetrics {
    readonly conversations: number;
    readonly sessions: number;
    readonly lines: number;
}

// One source whole, as it is read from its record.
export interface IndexedSource {
    readonly key: string;
    readonly version: string;
    readonly lines: readonly SpokenLine[];
}

export interface SearchIndex {
    // Replaces everything indexed for one source; a rewind's verb, cheaper than reconciling.
    readonly put: (key: string, kind: SearchKind, version: string, lines: readonly SpokenLine[]) => Promise<void>;
    // The same for several, the backfill's: written together, a small one costs its lines and not a commit of its own.
    readonly putAll: (kind: SearchKind, sources: readonly IndexedSource[]) => Promise<void>;
    // Appends a settled turn's lines, the hot path; append-only, so nothing is read back before writing.
    readonly extend: (key: string, kind: SearchKind, version: string, lines: readonly SpokenLine[]) => Promise<void>;
    // What each source of this kind was last indexed at, for a backfill to diff against the stores.
    readonly versions: (kind: SearchKind) => Promise<Map<string, string>>;
    // Drop a source entirely: a purged conversation, a session whose file is gone.
    readonly forget: (key: string) => Promise<void>;
    // Oldest user line wins, else oldest agent's, one row per source; folds `needle` to match the ingest fold.
    readonly search: (needle: string, kind: SearchKind, caseSensitive: boolean, options?: SearchOptions) => Promise<ReadonlyMap<string, FoundLine>>;
    // The words of these, in their order; empty for a line its source has dropped since.
    readonly quote: (needle: string, caseSensitive: boolean, found: readonly FoundLine[]) => Promise<readonly string[]>;
    // The counts the worker reported with its last write, so the resource sampler reads them without a round trip.
    readonly metrics: () => SearchIndexMetrics;
    readonly close: () => Promise<void>;
}

// One question for the worker; the channel adds the `id` that pairs it with its answer.
export type SearchAsk =
    | { readonly op: "put"; readonly kind: SearchKind; readonly sources: readonly IndexedSource[] }
    | { readonly op: "extend"; readonly key: string; readonly kind: SearchKind; readonly version: string; readonly lines: readonly SpokenLine[] }
    | { readonly op: "forget"; readonly key: string }
    | { readonly op: "versions"; readonly kind: SearchKind }
    | { readonly op: "search"; readonly needle: string; readonly caseSensitive: boolean; readonly deeds: boolean }
    | { readonly op: "quote"; readonly needle: string; readonly caseSensitive: boolean; readonly lines: readonly number[] }
    | { readonly op: "close" };

const unread = (evidence: FoundLine | QuotedLine): evidence is FoundLine => "line" in evidence;

/** Evidence as it goes out where nobody is to see its words: with none. */
export const unquoted = (evidence: FoundLine | QuotedLine): QuotedLine => {
    if (!unread(evidence)) {
        return evidence;
    }
    const { line: _line, ...said } = evidence;
    return { text: "", ...said };
};

/** Evidence with its words, each by the evidence it is of: read for what the index found, as it is for what never left memory. */
export const quoted = async (
    index: Pick<SearchIndex, "quote">,
    needle: string,
    caseSensitive: boolean,
    evidence: readonly (FoundLine | QuotedLine)[],
): Promise<ReadonlyMap<FoundLine | QuotedLine, QuotedLine>> => {
    const found = evidence.filter(unread);
    const texts = found.length === 0 ? [] : await index.quote(needle, caseSensitive, found);
    return new Map([...evidence.map((one) => [one, unquoted(one)] as const), ...found.map((one, at) => [one, { ...unquoted(one), text: texts[at] ?? "" }] as const)]);
};

// ONE SEARCH AT A TIME, AND ONLY ONE SOMEBODY WAITS FOR. The thread answers in turn, so the four searches of a word being
// typed each waited out the ones before it, whose askers had moved on, and all came back together after seven seconds
// (2026-12-27). They wait here instead, where one whose askers are all gone by its turn is dropped. And a board asks for its
// conversations and for the sessions no conversation owns in the same moment, which one read of the index answers.
const searchesInTurn = (ask: (question: Extract<SearchAsk, { op: "search" }>) => Promise<SearchAnswer>): SearchIndex["search"] => {
    const turn = serialLock();
    const asked = new Map<string, { readonly signals: (AbortSignal | undefined)[]; readonly answer: Promise<SearchAnswer> }>();
    return async (needle, kind, caseSensitive, { deeds = false, signal } = {}) => {
        const key = JSON.stringify([needle, caseSensitive, deeds]);
        const joined = asked.get(key);
        if (joined !== undefined) {
            joined.signals.push(signal);
            return (await joined.answer)[kind];
        }
        const signals = [signal];
        const answer = turn(async () => {
            if (signals.every((asker) => asker?.aborted === true)) {
                signal?.throwIfAborted();
            }
            return ask({ op: "search", needle, caseSensitive, deeds });
        }).finally(() => asked.delete(key));
        asked.set(key, { signals, answer });
        return (await answer)[kind];
    };
};

export const openSearchIndex = (dir: string): SearchIndex => {
    let latest: SearchIndexMetrics = { conversations: 0, sessions: 0, lines: 0 };
    // The worker reports fresh counts with every write's answer and once on opening.
    const calls = workerCalls<SearchAsk, SearchIndexMetrics>(siblingModule(import.meta, "search-index-worker"), { dir }, (metrics) => {
        latest = metrics;
    });
    return {
        put: (key, kind, version, lines) => calls.call({ op: "put", kind, sources: [{ key, version, lines }] }),
        putAll: (kind, sources) => calls.call({ op: "put", kind, sources }),
        extend: (key, kind, version, lines) => calls.call({ op: "extend", key, kind, version, lines }),
        versions: (kind) => calls.call({ op: "versions", kind }),
        forget: (key) => calls.call({ op: "forget", key }),
        search: searchesInTurn((question) => calls.call(question)),
        quote: (needle, caseSensitive, found) => calls.call({ op: "quote", needle, caseSensitive, lines: found.map(({ line }) => line) }),
        metrics: () => latest,
        close: async () => {
            await calls.call({ op: "close" });
            await calls.close();
        },
    };
};
