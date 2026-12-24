import { IN_MEMORY } from "@intentic/base/sqlite";
import { createLogger } from "../../logger.js";
import { testConfig } from "../../env.config.testing.js";
import { backfillSearchIndex, type BackfillRequest, type BackfillSource } from "./search-backfill.js";
import { openSearchIndex } from "./search-index.js";
import type { SpokenLine } from "./transcript-search.js";

const logger = createLogger(testConfig);

const source = (key: string, version: string | undefined, text: string, read?: () => Promise<readonly SpokenLine[]>): BackfillSource => ({
    key,
    version: async () => version,
    lines: read ?? (async () => [{ text, speaker: "user" as const }]),
});

// One pass over `sources`, as the conversations' pass runs unless told otherwise.
const pass = (index: ReturnType<typeof openSearchIndex>, sources: readonly BackfillSource[], more: Partial<BackfillRequest> = {}, signal?: AbortSignal) =>
    backfillSearchIndex(index, { kind: "conversation", prune: false, sources, ...more }, logger, signal);
const unreadable = (): Promise<never> => Promise.reject(new Error("record unreadable"));

test("indexes what is behind and skips what is current, unread; a moved version replaces its lines", async () => {
    const index = openSearchIndex(IN_MEMORY);
    // An empty source is pinned as version "none", so it counts as seen and is not re-read every pass.
    expect(await pass(index, [source("c1", "1", "the login redirect"), source("c2", undefined, "")])).toMatchObject({ indexed: 2, skipped: 0, failed: 0 });
    expect(await pass(index, [source("c1", "1", "", unreadable), source("c2", undefined, "", unreadable)])).toMatchObject({ indexed: 0, skipped: 2, failed: 0 });
    expect((await index.search("login", "conversation", false)).has("c1")).toBe(true);

    await pass(index, [source("c1", "2", "replaced words")]);
    expect((await index.search("replaced words", "conversation", false)).has("c1")).toBe(true);
    expect((await index.search("login", "conversation", false)).size).toBe(0);
});

// What a search answered mid-pass reports as coverage: every source counts once it is through, read or skipped or failed.
test("a source that throws is left unpinned and the pass goes on, counting every source as it is through with it", async () => {
    const index = openSearchIndex(IN_MEMORY);
    await pass(index, [source("current", "1", "already")]);
    const seen: [number, number][] = [];
    const sources = [source("current", "1", "already"), source("bad", "1", "", unreadable), source("good", "1", "still indexed")];
    expect(await pass(index, sources, { progress: (done, of) => seen.push([done, of]) })).toMatchObject({ indexed: 1, skipped: 1, failed: 1 });
    expect((await index.search("still indexed", "conversation", false)).has("good")).toBe(true);
    expect((await index.versions("conversation")).has("bad")).toBe(false);
    expect(seen).toEqual([
        [1, 3],
        [2, 3],
        [3, 3],
    ]);
});

// Sessions prune because the history list is a window (an out-of-window session's rows are dead weight); conversations
// never do, since a missing one might just be a mid-sweep reload gap, not a deletion.
test("pruning drops unlisted sources for sessions and never for conversations", async () => {
    const index = openSearchIndex(IN_MEMORY);
    for (const [kind, prune, forgotten] of [["session", true, 1], ["conversation", false, 0]] as const) {
        await pass(index, [source(`${kind}-1`, "1", "old chat"), source(`${kind}-2`, "1", "new chat")], { kind, prune });
        expect(await pass(index, [source(`${kind}-2`, "1", "new chat")], { kind, prune })).toMatchObject({ forgotten });
        expect((await index.search("old chat", kind, false)).size).toBe(1 - forgotten);
        expect((await index.search("new chat", kind, false)).size).toBe(1);
    }
});

// Detached from any single boot, so it must honor abort rather than hold shutdown open mid-sweep.
test("an aborted pass stops where it is", async () => {
    const index = openSearchIndex(IN_MEMORY);
    const controller = new AbortController();
    const read = async (): Promise<readonly SpokenLine[]> => {
        controller.abort();
        return [{ text: "only the first", speaker: "user" }];
    };
    expect((await pass(index, [source("c1", "1", "", read), source("c2", "1", "never reached")], {}, controller.signal)).indexed).toBe(1);
    expect((await index.search("never reached", "conversation", false)).size).toBe(0);
});
