import { setImmediate as yieldTurn } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import { serialLock } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { post, type WorkerAnswer } from "@intentic/base/worker-calls";
import type { IndexedSource, SearchAsk, SearchIndexMetrics, SearchKind } from "./search-index.js";
import { openSearchStore, type SourcePart } from "./search-store.js";

// The phrase index's own thread: every SQLite call runs here, so a slow query or a large write stalls this thread and
// never the daemon's. Writes run one at a time in arrival order; reads answer as they arrive, which during a long put
// means between its batches rather than behind the whole of it.

const port = parentPort;
if (port === null) {
    throw new Error("the search index worker requires a parent port");
}

const store = openSearchStore((workerData as { readonly dir: string }).dir);

// One put's lines per transaction, by count and by text, whole sources or a part of one: past either, a batch holds the
// thread long enough to keep a search waiting behind it. Under it, every commit writes the same pages again: a rebuild that
// committed each conversation for itself wrote two and a half times as much.
const BATCH_LINES = 2_000;
const BATCH_CHARS = 512 * 1024;

const batches = function* (sources: readonly IndexedSource[]): Generator<readonly SourcePart[]> {
    let batch: SourcePart[] = [];
    let held = 0;
    let chars = 0;
    for (const { key, version, lines } of sources) {
        let from = 0;
        for (const [at, line] of lines.entries()) {
            held += 1;
            chars += line.text.length;
            if (held >= BATCH_LINES || chars >= BATCH_CHARS) {
                yield [...batch, { key, begins: from === 0, lines: lines.slice(from, at + 1) }];
                [batch, held, chars, from] = [[], 0, 0, at + 1];
            }
        }
        // The version goes in with the last of the lines, so a put cut short leaves none behind and the next backfill redoes it.
        batch.push({ key, begins: from === 0, lines: lines.slice(from), whole: { version, lines: lines.length } });
    }
    yield batch;
};

// A search in between sees the lines written so far.
const put = async (kind: SearchKind, sources: readonly IndexedSource[]): Promise<void> => {
    for (const batch of batches(sources)) {
        store.write(kind, batch);
        await yieldTurn();
    }
};

type SearchRequest = SearchAsk & { readonly id: number };
type SearchAnswer = WorkerAnswer<SearchIndexMetrics>;

const reply = (message: SearchAnswer): void => post(port, message);

const answer = async (request: SearchRequest): Promise<SearchAnswer> => {
    try {
        switch (request.op) {
            case "search":
                return { id: request.id, ok: true, value: store.search(request.needle, request.caseSensitive, request.deeds) };
            case "quote":
                return { id: request.id, ok: true, value: store.quote(request.needle, request.caseSensitive, request.lines) };
            case "versions":
                return { id: request.id, ok: true, value: store.versions(request.kind) };
            case "put":
                await put(request.kind, request.sources);
                return { id: request.id, ok: true, news: store.metrics() };
            case "extend":
                store.extend(request.key, request.kind, request.version, request.lines);
                return { id: request.id, ok: true, news: store.metrics() };
            case "forget":
                store.forget(request.key);
                return { id: request.id, ok: true, news: store.metrics() };
            case "close":
                store.close();
                return { id: request.id, ok: true };
        }
    } catch (error) {
        return { id: request.id, ok: false, message: errorMessage(error) };
    }
};

// Writes queue behind each other; reads skip the queue.
const writes = serialLock();
port.on("message", (request: SearchRequest) => {
    if (request.op === "search" || request.op === "quote" || request.op === "versions") {
        void answer(request).then(reply);
        return;
    }
    void writes(async () => reply(await answer(request)));
});

reply({ news: store.metrics() });
