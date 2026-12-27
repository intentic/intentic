import { WORKSPACE_ROOT } from "@intentic/constants";
import { IN_MEMORY } from "@intentic/base/sqlite";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { openSearchIndex, quoted, type SearchIndex } from "./search-index.js";
import { openSearchStore } from "./search-store.js";
import { type SpokenLine, spokenLinesOf } from "./transcript-search.js";

const said = (...lines: [string, "user" | "agent"][]): SpokenLine[] => lines.map(([text, speaker]) => ({ text, speaker }));

// The index as a screen reads it: what a search finds, each with the words it is shown by.
const fresh = () => {
    const index = openSearchIndex(IN_MEMORY);
    const search = async (...[needle, kind, caseSensitive, options]: Parameters<SearchIndex["search"]>) => {
        const found = await index.search(needle, kind, caseSensitive, options);
        const words = await quoted(index, needle, caseSensitive, [...found.values()]);
        return new Map([...found].map(([key, line]) => [key, words.get(line)]));
    };
    return { ...index, search };
};

test("finds a source by a phrase either side said, and reports whose words matched", async () => {
    const index = fresh();
    await index.put("c1", "conversation", "1", said(["fix the login redirect", "user"], ["landAgent lives in laneDrop.ts", "agent"]));
    await index.put("c2", "conversation", "1", said(["tidy the changelog", "user"]));

    expect((await index.search("login", "conversation", false)).get("c1")).toEqual({ text: "fix the login redirect", speaker: "user", messages: 1 });
    expect((await index.search("laneDrop", "conversation", false)).get("c1")).toEqual({ text: "landAgent lives in laneDrop.ts", speaker: "agent", messages: 1 });
    expect([...(await index.search("changelog", "conversation", false)).keys()]).toEqual(["c2"]);
    // Trigrams, not words: a fragment and a phrase match, and two letters start a word.
    expect([...(await index.search("gin redi", "conversation", false)).keys()]).toEqual(["c1"]);
    expect([...(await index.search("ch", "conversation", false)).keys()]).toEqual(["c2"]);
    expect((await index.search("dy", "conversation", false)).size).toBe(0);
});

test("words apart in one line are found and said to be, unless the source has them together", async () => {
    const index = fresh();
    await index.put("c1", "conversation", "1", said(["the chat beside a sidebar of any width", "user"]));
    await index.put("c2", "conversation", "1", said(["a width for the sidebar", "user"], ["the sidebar width is 48rem", "agent"]));
    await index.put("c3", "conversation", "1", said(["a sidebar", "user"], ["a width", "user"]));

    const found = await index.search("sidebar width", "conversation", false);
    expect([...found.keys()].sort()).toEqual(["c1", "c2"]);
    expect(found.get("c1")).toEqual({ text: "the chat beside a sidebar of any width", speaker: "user", messages: 1, apart: true });
    expect(found.get("c2")).toEqual({ text: "the sidebar width is 48rem", speaker: "agent", messages: 1 });
});

// The index looks up three letters at the least, and no more of a query than tells its lines apart: the rest is read.
test("words too short for the index, and a query longer than it is asked for, are held to the whole of what was typed", async () => {
    const index = fresh();
    const pasted = `the board ${"waits for an answer that never came and ".repeat(4)}then says so`;
    await index.put("c1", "conversation", "1", said(["we should fix a bug here", "user"], ["一二三 会话搜索", "user"]));
    await index.put("c2", "conversation", "1", said(["fix the bug", "user"], [pasted, "agent"]));
    await index.put("c3", "conversation", "1", said([`${pasted.slice(0, -2)}no more`, "agent"], ["a = > b, then c++", "user"], ["x => y", "agent"]));

    const found = async (needle: string) => [...(await index.search(needle, "conversation", false)).keys()];
    expect(await found("bug a fix")).toEqual(["c1"]);
    expect(await found("会话")).toEqual(["c1"]);
    expect(await found("=>")).toEqual(["c3"]);
    expect(await found("c++")).toEqual(["c3"]);
    expect(await found(pasted)).toEqual(["c2"]);
});

// Spaces at the ends are asked for: " ui " is the word, whatever stands beside it.
test("a space at either end of the query asks for the edge of a word", async () => {
    const index = fresh();
    await index.put("c1", "conversation", "1", said(["rebuild the quiet panel", "user"]));
    await index.put("c2", "conversation", "1", said(["make the ui, calmer", "user"]));
    await index.put("c3", "conversation", "1", said(["UI first, then the rest", "user"]));

    expect([...(await index.search("ui", "conversation", false)).keys()].sort()).toEqual(["c2", "c3"]);
    expect([...(await index.search(" ui ", "conversation", false)).keys()].sort()).toEqual(["c2", "c3"]);
    expect([...(await index.search(" UI ", "conversation", true)).keys()]).toEqual(["c3"]);
    expect((await index.search("the ui ", "conversation", false)).get("c2")).toEqual({ text: "make the ui, calmer", speaker: "user", messages: 1 });
});

test("prefers the oldest user line, falling back to the agent's", async () => {
    const index = fresh();
    await index.put(
        "c1",
        "conversation",
        "1",
        said(["the agent said worktree first", "agent"], ["my own worktree question", "user"], ["a later worktree question", "user"]),
    );
    expect((await index.search("worktree", "conversation", false)).get("c1")).toEqual({ text: "my own worktree question", speaker: "user", messages: 3 });

    await index.put("c2", "conversation", "1", said(["only the agent mentions worktree", "agent"]));
    expect((await index.search("worktree", "conversation", false)).get("c2")).toEqual({ text: "only the agent mentions worktree", speaker: "agent", messages: 1 });
});

// A background job's progress is steered to the agent as a message, so the record keeps it on the user's side.
test("a note the sandbox put to the agent is never quoted as the user's words", async () => {
    const index = fresh();
    const note = "[sandbox: background job j1 still running after 40s; automatic progress, not the user's words] browser test 1 ok";
    // As an index filled before the note was told apart holds it, and as a record is read now.
    await index.put("c1", "conversation", "1", said([note, "user"], ["the browser half reads it", "agent"]));
    await index.put("c2", "conversation", "1", spokenLinesOf([{ role: "user", text: note }, { role: "user", text: "why does the browser refuse" }]));

    const found = await index.search("browser", "conversation", false);
    expect(found.get("c1")).toMatchObject({ speaker: "agent", messages: 2 });
    expect(found.get("c2")).toEqual({ text: "why does the browser refuse", speaker: "user", messages: 2 });
});

// sqlite's own case-folding is ASCII-only; the index stores a JS-folded column and folds the needle the same way so
// non-ASCII case-insensitive matches work.
test("case-insensitive matching covers non-ASCII, and the Aa switch is exact", async () => {
    const index = fresh();
    await index.put("c1", "conversation", "1", said(["Ärger im Büro", "user"], ["ÉCOLE normale", "user"]));

    expect((await index.search("ärger", "conversation", false)).has("c1")).toBe(true);
    expect((await index.search("ÄRGER", "conversation", false)).has("c1")).toBe(true);
    expect((await index.search("école", "conversation", false)).has("c1")).toBe(true);

    expect((await index.search("Ärger", "conversation", true)).has("c1")).toBe(true);
    expect((await index.search("ärger", "conversation", true)).size).toBe(0);
    // A hit only a later line spells correctly is still found.
    await index.put("c2", "conversation", "1", said(["landagent in lower case", "user"], ["landAgent as written", "user"]));
    expect((await index.search("landAgent", "conversation", true)).get("c2")).toEqual({ text: "landAgent as written", speaker: "user", messages: 1 });
});

// Punctuation is no part of the indexed column, so a line that passed on its words alone is read again as it was written.
test("wildcards a user types are literal, not patterns", async () => {
    const index = fresh();
    await index.put("c1", "conversation", "1", said(["we hit 100% of it", "user"]));
    await index.put("c2", "conversation", "1", said(["nothing special here", "user"]));

    expect([...(await index.search("100%", "conversation", false)).keys()]).toEqual(["c1"]);
    expect((await index.search("%", "conversation", false)).size).toBe(1);
    expect((await index.search("_", "conversation", false)).size).toBe(0);
    await index.put("c3", "conversation", "1", said(["rename snake_case keys", "user"]));
    await index.put("c4", "conversation", "1", said(["rename snake case keys", "user"]));
    expect([...(await index.search("snake_case", "conversation", false)).keys()]).toEqual(["c3"]);
    expect([...(await index.search("snake_case", "conversation", true)).keys()]).toEqual(["c3"]);
});

// `extend` appends (the settle path); `put` re-states a source whole (the backfill's), which is what lets a rewind's
// shrink actually take effect.
test("a settled turn extends a source; a rewind's re-statement drops what went", async () => {
    const index = fresh();
    await index.put("c1", "conversation", "1", said(["first turn", "user"]));
    await index.extend("c1", "conversation", "2", said(["second turn", "user"]));

    expect((await index.search("first turn", "conversation", false)).has("c1")).toBe(true);
    expect((await index.search("second turn", "conversation", false)).has("c1")).toBe(true);
    expect((await index.versions("conversation")).get("c1")).toBe("2");

    await index.put("c1", "conversation", "3", said(["first turn", "user"]));
    expect((await index.search("second turn", "conversation", false)).has("c1")).toBe(false);
    expect((await index.search("first turn", "conversation", false)).has("c1")).toBe(true);
});

// Lines are forgotten by the ids kept for the key, so interleaved writes of two sources must not leak
// into each other: every line of the forgotten one goes, every line of the other stays.
test("forget removes exactly that source's lines and leaves the others searchable", async () => {
    const index = fresh();
    await index.put("c1", "conversation", "1", said(["shared phrase from one", "user"]));
    await index.put("c2", "conversation", "1", said(["shared phrase from two", "user"]));
    await index.extend("c1", "conversation", "2", said(["only one said this", "agent"]));
    await index.extend("c2", "conversation", "2", said(["only two said this", "agent"]));
    await index.put("s1", "session", "1", said(["shared phrase in a session", "user"]));

    await index.forget("c1");

    expect([...(await index.search("shared phrase", "conversation", false)).keys()]).toEqual(["c2"]);
    expect((await index.search("only one said", "conversation", false)).size).toBe(0);
    expect((await index.search("only two said", "conversation", false)).get("c2")).toEqual({ text: "only two said this", speaker: "agent", messages: 1 });
    expect([...(await index.search("shared phrase", "session", false)).keys()]).toEqual(["s1"]);
    expect(index.metrics()).toEqual({ conversations: 1, sessions: 1, lines: 3 });
    expect(await index.versions("conversation")).toEqual(new Map([["c2", "2"]]));

    // A forgotten key indexes afresh, with none of its old lines coming back.
    await index.put("c1", "conversation", "3", said(["one again", "user"]));
    expect((await index.search("shared phrase from one", "conversation", false)).size).toBe(0);
    expect((await index.search("one again", "conversation", false)).has("c1")).toBe(true);
});

// Its version is what the backfill passes a source by, so a turn settled on one cut short must not give it one.
test("a source whose lines never all landed has no version, and a turn added to it gives it none", () => {
    const store = openSearchStore(IN_MEMORY);
    store.write("conversation", [{ key: "c1", begins: true, lines: said(["the first half", "user"]) }]);
    store.extend("c1", "conversation", "2", said(["a later turn", "user"]));
    store.extend("c2", "conversation", "1", said(["a whole one", "user"]));
    expect(store.versions("conversation")).toEqual(new Map([["c2", "1"]]));
    expect([...store.search("later turn", false).conversation.keys()]).toEqual(["c1"]);
    store.write("conversation", [{ key: "c1", begins: true, lines: said(["the first half", "user"]) }]);
    store.write("conversation", [{ key: "c1", begins: false, lines: said(["the other half", "agent"]), whole: { version: "2", lines: 2 } }]);
    expect(store.versions("conversation")).toEqual(new Map([["c2", "1"], ["c1", "2"]]));
    expect(store.metrics()).toEqual({ conversations: 2, sessions: 0, lines: 3 });
    expect(store.search("later turn", false).conversation.size).toBe(0);
    store.close();
});

// A screen shows a page of what thousands hold, so nothing is read to find them, and a line may go between the two.
test("a match says whose it is and how often, and is quoted only when asked, with nothing for a line gone since", async () => {
    const index = openSearchIndex(IN_MEMORY);
    await index.put("c1", "conversation", "1", said(["the rail opens slowly", "user"], ["the rail is a list", "agent"]));
    const found = await index.search("rail", "conversation", false);
    expect(found.get("c1")).toEqual({ line: expect.any(Number), speaker: "user", messages: 2 });
    const lines = [...found.values()];
    expect(await index.quote("rail", false, lines)).toEqual(["the rail opens slowly"]);
    await index.forget("c1");
    expect(await index.quote("rail", false, lines)).toEqual([""]);
});

// Commits go by lines, not by source: small ones share one, a large one is several, and each source is whole after.
test("sources put together land whole however their lines fall into commits", async () => {
    const index = fresh();
    const many = (key: string, count: number) => ({ key, version: `${key}-1`, lines: said(...Array.from({ length: count }, (_, at): [string, "user"] => [`${key} line ${at}`, "user"])) });
    await index.putAll("conversation", [many("a", 3), many("b", 4_500), many("c", 0), many("d", 1_997), many("e", 2)]);
    expect(await index.versions("conversation")).toEqual(new Map(["a", "b", "c", "d", "e"].map((key) => [key, `${key}-1`])));
    expect(index.metrics()).toEqual({ conversations: 5, sessions: 0, lines: 6_502 });
    expect([...(await index.search("line", "conversation", false))].map(([key, line]) => [key, line?.messages, line?.text])).toEqual([
        ["a", 3, "a line 0"],
        ["b", 4_500, "b line 0"],
        ["d", 1_997, "d line 0"],
        ["e", 2, "e line 0"],
    ]);
    await index.putAll("conversation", [many("b", 1)]);
    expect((await index.search("b line", "conversation", false)).get("b")).toMatchObject({ messages: 1 });
});

// Four letters typed were four searches, each waiting out the ones before it, and the last one's answer came with them.
test("a search whose askers have all gone by its turn is never made, and the one still waited for is", async () => {
    const index = fresh();
    await index.put("c1", "conversation", "1", said(["search the board", "user"]));
    await index.put("s1", "session", "1", said(["search the history", "user"]));
    const typed = ["se", "sea", "sear"].map((needle) => {
        const gone = new AbortController();
        const answers = [index.search(needle, "conversation", false, { signal: gone.signal }), index.search(needle, "session", false, { signal: gone.signal })];
        return { gone, answers };
    });
    const half = new AbortController();
    const left = index.search("search", "conversation", false, { signal: half.signal });
    const stayed = index.search("search", "session", false);
    for (const { gone } of typed) {
        gone.abort();
    }
    half.abort();
    const ended = await Promise.allSettled(typed.flatMap(({ answers }) => answers));
    expect(ended.filter(({ status }) => status === "rejected")).toHaveLength(6);
    expect([...(await stayed).keys()]).toEqual(["s1"]);
    expect([...(await left).keys()]).toEqual(["c1"]);
});

// The worker answers a read between a long put's batches, so a keystroke's search is not held behind a whole backfill
// write; the put itself still lands every line.
test("a search sent during a long put answers before the put finishes", async () => {
    const index = fresh();
    await index.put("c0", "conversation", "1", said(["already here", "user"]));
    const order: string[] = [];
    const lines = Array.from({ length: 5_000 }, (_, i): [string, "user"] => [`bulk line ${String(i)}`, "user"]);
    const writing = index.put("c1", "conversation", "1", said(...lines)).then(() => void order.push("put"));
    const reading = index.search("already here", "conversation", false).then((found) => {
        order.push("search");
        return found;
    });

    expect((await reading).has("c0")).toBe(true);
    await writing;
    expect(order).toEqual(["search", "put"]);
    expect((await index.search("bulk line 4999", "conversation", false)).has("c1")).toBe(true);
    expect(index.metrics()).toEqual({ conversations: 2, sessions: 0, lines: 5_001 });
});

// A record yields what the conversation did beside what it said; only a search that asks for deeds sees them, so the
// board's filter and the history box still match speech alone.
test("deeds are found only when asked for, each saying what kind of line it was", async () => {
    const index = fresh();
    const rows: TranscriptRow[] = [
        { role: "user", text: "why does the daemon die", run: "run-1" },
        {
            role: "assistant",
            text: "Looking at the socket.",
            run: "run-1",
            tools: [
                { id: "t1", name: "Bash", category: "execute", status: "completed", target: "curl --unix-socket /run/intentic/front.sock http://x/" },
                { id: "t2", name: "mcp__omen__manage_sandbox", category: "other", status: "completed" },
                {
                    id: "t3",
                    name: "Agent",
                    category: "other",
                    status: "completed",
                    subagent: { kind: "subagent", status: "completed", description: "Map the land queue" },
                    children: [{ id: "t4", name: "Read", category: "read", status: "completed", target: `${WORKSPACE_ROOT}/queue-run.ts` }],
                },
            ],
            question: {
                requestId: "q1",
                status: "answered",
                questions: [{ question: "Restart the daemon now?", header: "Restart", multiSelect: false, options: [] }],
                answers: { "Restart the daemon now?": ["Later"] },
            },
        },
        { role: "notice", text: "The sandbox came back, this turn picked up where it left off.", run: "run-1" },
    ];
    await index.put("c1", "conversation", "1", spokenLinesOf(rows));

    expect((await index.search("front.sock", "conversation", false)).size).toBe(0);
    const found = async (needle: string) => (await index.search(needle, "conversation", false, { deeds: true })).get("c1");
    expect(await found("front.sock")).toEqual({ text: "Bash curl --unix-socket /run/intentic/front.sock http://x/", speaker: "agent", via: "ran", messages: 1 });
    expect(await found("manage_sandbox")).toMatchObject({ via: "ran" });
    expect(await found("land queue")).toMatchObject({ text: "Agent Map the land queue", via: "ran" });
    expect(await found("queue-run.ts")).toMatchObject({ via: "ran" });
    expect(await found("restart the daemon")).toEqual({ text: "Restart the daemon now? → Later", speaker: "agent", via: "asked", messages: 1 });
    expect(await found("picked up where")).toMatchObject({ via: "notice" });
    expect(await found("run-1")).toEqual({ text: "run run-1", speaker: "agent", via: "run", messages: 1 });
    // What was said still wins over what was done when both match.
    expect(await found("socket")).toMatchObject({ text: "Looking at the socket.", speaker: "agent" });
});

// A command is found by its opening; a heredoc kept whole would make deeds several times the size of everything said.
test("a deed's line is cut to its opening and kept once however often it was done", () => {
    const tool = { id: "t", name: "Bash", category: "execute" as const, status: "completed" as const, target: `cat <<'EOF'\n${"x".repeat(400)}\nEOF` };
    const lines = spokenLinesOf([{ role: "assistant", text: "", tools: [tool, { ...tool, id: "t2" }] }]);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.text.length).toBe(160);
    expect(lines[0]?.text.startsWith("Bash cat <<'EOF' xxx")).toBe(true);
});
