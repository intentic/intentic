import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freezeSession } from "../../../sessions/session-freeze.js";
import {
    answeredChain,
    chainBefore,
    copySession,
    estimateCopy,
    parseSession,
    readSessionChain,
    type SessionLine,
    withPreserved,
    writeBesideSession,
    writeSessionCopy,
} from "./claude-session-copy.js";

// Hand-written sessions, so the expected shape is arithmetic: which results survive, which lines go, where parents point.

let uuid = 0;
const line = (entry: Record<string, unknown>): SessionLine => {
    const full = { uuid: `u${(uuid += 1)}`, sessionId: "old", isSidechain: false, ...entry };
    return { raw: JSON.stringify(full), entry: full };
};

const chain = (entries: Record<string, unknown>[]): SessionLine[] => {
    let parent: string | null = null;
    return entries.map((entry) => {
        const made = line({ parentUuid: parent, ...entry });
        parent = made.entry?.uuid ?? null;
        return made;
    });
};

const usage = (context: number): Record<string, number> => ({ input_tokens: 10, cache_read_input_tokens: context - 10, output_tokens: 50 });
const user = (text: string): Record<string, unknown> => ({ type: "user", message: { role: "user", content: text } });
const call = (id: string, command: string, context = 40_000): Record<string, unknown> => ({
    type: "assistant",
    message: { id: `m-${id}`, role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command } }], usage: usage(context) },
});
const result = (id: string, text: string): Record<string, unknown> => ({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
});
const thinking = (): Record<string, unknown> => ({
    type: "assistant",
    message: { id: "m-think", role: "assistant", content: [{ type: "thinking", thinking: "", signature: "sig" }] },
});
const refused = (): Record<string, unknown> => ({
    type: "assistant",
    isApiErrorMessage: true,
    message: { id: "m-err", role: "assistant", content: [{ type: "text", text: "usage limit reached" }] },
});

const parse = (text: string): Record<string, unknown>[] =>
    text
        .trim()
        .split("\n")
        .map((raw) => JSON.parse(raw) as Record<string, unknown>);

const resultsOf = (entries: Record<string, unknown>[]): string[] =>
    entries.flatMap((entry) => {
        const content = (entry["message"] as { content: unknown }).content;
        return Array.isArray(content)
            ? (content as { type: string; content: string }[]).filter((b) => b.type === "tool_result").map((b) => b.content)
            : [];
    });

// Outputs long enough that a stub is shorter: one no longer than its stub is left as it was (claude-session-trim.ts).
const output = (count: number, word: string): string =>
    Array.from({ length: count }, (_, index) => `${word} ${index}: some output long enough to count`).join("\n");
const TEST_OUT = output(3, "test");
const CAT_OUT = output(1, "x.ts").repeat(4);

const session = (): SessionLine[] =>
    chain([
        user("fix the flaky test"),
        thinking(),
        call("t1", "pnpm test"),
        result("t1", TEST_OUT),
        call("t2", "cat x.ts"),
        result("t2", CAT_OUT),
        call("t3", "git diff", 90_000),
        result("t3", "diff"),
    ]);

const folders: string[] = [];
const folder = async (): Promise<string> => {
    const made = await mkdtemp(join(tmpdir(), "session-copy-"));
    folders.push(made);
    return made;
};
afterEach(async () => {
    await Promise.all(folders.splice(0).map((made) => rm(made, { recursive: true, force: true })));
});

describe("copySession", () => {
    it("keeps the newest results whole and stubs the rest with what they were", () => {
        const { text, stats } = copySession(session(), 1, "new");
        expect(stats).toEqual({ cleared: 2, kept: 1, droppedLines: 1 });
        expect(resultsOf(parse(text))).toEqual([
            "[Output cleared at hand-off to save context: Bash pnpm test, was 3 lines. Re-run pnpm test if you need it.]",
            "[Output cleared at hand-off to save context: Bash cat x.ts, was 1 line. Re-run cat x.ts if you need it.]",
            "diff",
        ]);
    });

    it("drops a thinking-only line and re-parents its child, so the chain a resume walks stays whole", () => {
        const entries = parse(copySession(session(), 10, "new").text);
        const uuids = new Set(entries.map((entry) => entry["uuid"]));
        expect(entries.some((entry) => JSON.stringify(entry).includes('"thinking"'))).toBe(false);
        for (const entry of entries) {
            expect(entry["parentUuid"] === null || uuids.has(entry["parentUuid"])).toBe(true);
            expect(entry["sessionId"]).toBe("new");
        }
        expect(entries[1]?.["parentUuid"]).toBe(entries[0]?.["uuid"]);
    });
});

describe("chainBefore and answeredChain", () => {
    it("follows the last line's ancestry, leaving an abandoned branch out", () => {
        const lines = chain([user("first ask"), call("t1", "ls"), result("t1", "a")]);
        const root = lines[0]?.entry?.uuid;
        const abandoned = line({ parentUuid: root, ...call("t9", "rm -rf build") });
        const retried = line({ parentUuid: root, ...call("t2", "ls -la") });
        const all = [...lines, abandoned, retried];
        expect(chainBefore(all, all.length).map((l) => l.entry?.uuid)).toEqual([root, retried.entry?.uuid]);
    });

    it("drops the refused request's error reply and the message nothing answered, keeping tool results", () => {
        const lines = chain([user("go"), call("t1", "ls"), result("t1", "a"), user("now ship it"), refused()]);
        const kept = answeredChain(chainBefore(lines, lines.length), true);
        expect(kept.map((l) => l.entry?.type)).toEqual(["user", "assistant", "user"]);
        expect(JSON.stringify(kept.at(-1)?.entry)).toContain("tool_result");
        expect(answeredChain(chainBefore(lines, lines.length), false).map((l) => l.entry?.type)).toEqual(["user", "assistant", "user", "user"]);
    });
});

describe("calls a reply made side by side", () => {
    // One reply, two calls: each result hangs off its own call, and only the second leads on to the next message.
    const sideBySide = (): SessionLine[] => {
        const asked = line({ parentUuid: null, ...user("read both") });
        const reply = (id: string, parent: SessionLine): SessionLine =>
            line({ parentUuid: parent.entry?.uuid, type: "assistant", message: { id: "m-both", role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command: id } }], usage: usage(40_000) } });
        const first = reply("a", asked);
        const second = reply("b", first);
        const answers = [line({ parentUuid: first.entry?.uuid, ...result("a", "one") }), line({ parentUuid: second.entry?.uuid, ...result("b", "two") })];
        return [asked, first, second, ...answers, line({ parentUuid: answers[1]?.entry?.uuid, ...call("c", "next") })];
    };

    it("keeps the result that leads nowhere, which the next message's ancestry alone would lose", () => {
        const lines = sideBySide();
        const kept = chainBefore(lines, lines.length);
        expect(kept.map((l) => l.entry?.uuid)).toEqual(lines.map((l) => l.entry?.uuid));
        expect(resultsOf(parse(copySession(kept, 10, "new").text).filter((entry) => entry["type"] === "user"))).toEqual(["one", "two"]);
    });

    it("takes one result for a call that was answered twice", () => {
        const lines = sideBySide();
        const again = line({ parentUuid: "gone", ...result("b", "two, again") });
        expect(chainBefore([...lines.slice(0, 5), again, ...lines.slice(5)], lines.length + 1)).toHaveLength(lines.length);
    });
});

describe("a compacted session's copy", () => {
    // Kept word for word by the compaction: the last call, its result and a thought between them. All stand before the
    // boundary, where no parent link reaches them.
    const compacted = () => {
        const old = chain([user("first ask"), call("t1", "ls"), result("t1", "a"), thinking(), call("t2", "pwd"), result("t2", "b")]);
        const kept = old.slice(3).map((l) => l.entry?.uuid ?? "");
        const boundary = line({
            parentUuid: null,
            type: "system",
            subtype: "compact_boundary",
            compactMetadata: {
                trigger: "auto",
                preservedMessages: { anchorUuid: "summary", uuids: kept, allUuids: kept },
                preservedSegment: { headUuid: kept[0], anchorUuid: "summary", tailUuid: kept.at(-1) },
            },
        });
        const summary = line({ uuid: "summary", parentUuid: boundary.entry?.uuid, isCompactSummary: true, ...user("What came before") });
        return { old, kept, boundary, since: [boundary, summary, line({ parentUuid: "summary", ...call("t3", "make") })] };
    };
    const metaOf = (text: string) => (parse(text).find((entry) => entry["subtype"] === "compact_boundary")?.["compactMetadata"] ?? {}) as Record<string, unknown>;

    it("takes the messages the compaction kept, and names on the boundary only the ones it still holds", () => {
        const { old, kept, since } = compacted();
        const lines = [...old, ...since];
        const held = withPreserved(lines, chainBefore(lines, lines.length));
        expect(held.map((l) => l.entry?.uuid)).toEqual([...kept, ...since.map((l) => l.entry?.uuid)]);
        const { text } = copySession(held, 10, "new");
        const [thought, ...left] = kept;
        expect(parse(text).some((entry) => entry["uuid"] === thought)).toBe(false);
        expect(metaOf(text)).toEqual({
            trigger: "auto",
            preservedMessages: { anchorUuid: "summary", uuids: left, allUuids: left },
            preservedSegment: { headUuid: left[0], anchorUuid: "summary", tailUuid: left.at(-1) },
        });
    });

    it("takes none of them where the file lost one, as the CLI does", () => {
        const { old, since } = compacted();
        const lines = [...old.slice(0, -1), ...since];
        expect(withPreserved(lines, chainBefore(lines, lines.length)).map((l) => l.entry?.uuid)).toEqual(since.map((l) => l.entry?.uuid));
    });
});

describe("estimateCopy", () => {
    it("scales the session's own measured context by the share of characters trimming keeps", () => {
        const big = "line\n".repeat(20_000);
        const lines = chain([user("go"), call("t1", "cat big.log", 20_000), result("t1", big), call("t2", "ls", 60_000), result("t2", "a")]);
        const estimate = estimateCopy(lines, undefined);
        expect(estimate?.carryTokens).toBe(60_000);
        expect(estimate?.cleared).toBe(0);
        // Keep-10 clears nothing here; a session with more results than that is cut down to a fraction.
        const many = chain([
            user("go"),
            ...Array.from({ length: 12 }, (_, index) => [
                call(`c${index}`, `cat ${index}.log`, 20_000 + index * 10_000),
                result(`c${index}`, big),
            ]).flat(),
        ]);
        const trimmed = estimateCopy(many, undefined);
        expect(trimmed?.cleared).toBe(2);
        expect(trimmed?.trimTokens).toBeLessThan(trimmed?.carryTokens ?? 0);
        expect(trimmed?.trimTokens).toBeGreaterThan(trimmed?.overhead ?? 0);
    });
});

describe("writeSessionCopy", () => {
    it("writes the trimmed copy beside the original under a new id and leaves the original alone", async () => {
        const store = await folder();
        const dir = join(store, "projects", "-work-repo");
        await mkdir(dir, { recursive: true });
        const lines = chain([
            user("go"),
            ...Array.from({ length: 12 }, (_, index) => [call(`c${index}`, `cat ${index}`), result(`c${index}`, output(4, `out ${index}`))]).flat(),
            user("and the docs"),
            refused(),
        ]);
        const original = `${lines.map((l) => l.raw).join("\n")}\n`;
        await writeFile(join(dir, "s-1.jsonl"), original);
        const copy = await writeSessionCopy(store, "s-1", { keep: 10, dropUnanswered: true });
        expect(copy?.cleared).toBe(2);
        const written = parseSession(await readFile(join(dir, `${copy?.sessionId}.jsonl`), "utf8"));
        expect(written.every((l) => l.entry?.sessionId === copy?.sessionId)).toBe(true);
        expect(written.some((l) => JSON.stringify(l.entry).includes("and the docs"))).toBe(false);
        expect(await readFile(join(dir, "s-1.jsonl"), "utf8")).toBe(original);
        expect(await writeSessionCopy(store, "../escape", { keep: 10, dropUnanswered: true })).toBeUndefined();
        expect(await writeSessionCopy(store, "missing", { keep: 10, dropUnanswered: true })).toBeUndefined();
    });
});

// A fenced or jailed turn writes its own store, so it can put a link where the CLI keeps its session. The daemon reading
// through it would copy another conversation's session into this one's store, for its next turn to resume.
describe("a session reached through a link out of the store", () => {
    const ownSession = async (): Promise<{ readonly store: string; readonly elsewhere: string; readonly theirs: string }> => {
        const store = await folder();
        const elsewhere = await folder();
        const theirs = join(elsewhere, "projects", "-work");
        await mkdir(theirs, { recursive: true });
        await writeFile(
            join(theirs, "s-1.jsonl"),
            `${session()
                .map((l) => l.raw)
                .join("\n")}\n`,
        );
        await mkdir(join(store, "projects"), { recursive: true });
        return { store, elsewhere, theirs };
    };

    it("is not read when the session file is a link", async () => {
        const { store, theirs } = await ownSession();
        await mkdir(join(store, "projects", "-work"));
        await symlink(join(theirs, "s-1.jsonl"), join(store, "projects", "-work", "s-1.jsonl"));
        expect(await readSessionChain(store, "s-1", false)).toBeUndefined();
        expect(await writeSessionCopy(store, "s-1", { keep: 10, dropUnanswered: false })).toBeUndefined();
    });

    it("is not read, nor a copy written there, when the projects folder is a link", async () => {
        const { store, elsewhere } = await ownSession();
        await rm(join(store, "projects"), { recursive: true });
        await symlink(join(elsewhere, "projects"), join(store, "projects"));
        expect(await readSessionChain(store, "s-1", false)).toBeUndefined();
        expect(await writeSessionCopy(store, "s-1", { keep: 10, dropUnanswered: false })).toBeUndefined();
        expect(await readdir(join(elsewhere, "projects", "-work"))).toEqual(["s-1.jsonl"]);
    });

    // The folder swapped for a link between the read and the write: the copy lands nowhere rather than outside.
    it("never has a copy written into a folder outside the store", async () => {
        const { store, elsewhere, theirs } = await ownSession();
        await symlink(theirs, join(store, "projects", "-work"));
        const beside = join(store, "projects", "-work", "s-1.jsonl");
        await expect(writeBesideSession(store, beside, "copy.jsonl", "{}\n")).rejects.toThrow();
        await rm(join(store, "projects"), { recursive: true });
        await symlink(join(elsewhere, "projects"), join(store, "projects"));
        await expect(writeBesideSession(store, beside, "copy.jsonl", "{}\n")).rejects.toThrow("not inside its store");
        expect(await readdir(theirs)).toEqual(["s-1.jsonl"]);
    });
});

// What a cold trim and a hand-off read before a turn resumes the session: one the cold-session sweep compressed is
// thawed first, whole, rather than read as a session the store does not hold.
test("a session the cold-session sweep compressed is read whole, and thawed in place", async () => {
    const store = await folder();
    const dir = join(store, "projects", "-work");
    await mkdir(dir, { recursive: true });
    const lines = session();
    const original = `${lines.map((l) => l.raw).join("\n")}\n`;
    const path = join(dir, "s-cold.jsonl");
    await writeFile(path, original);
    expect((await freezeSession("s-cold", [{ path, seen: await lstat(path) }], Date.now() + 1)).files).toBe(1);
    expect(await readdir(dir)).toEqual(["s-cold.jsonl.zst"]);
    const read = await readSessionChain(store, "s-cold", false);
    expect(read?.path).toBe(path);
    expect(read?.chain.map((l) => l.raw)).toEqual(answeredChain(chainBefore(lines, lines.length), false).map((l) => l.raw));
    expect(await readFile(path, "utf8")).toBe(original);
    expect(await readdir(dir)).toEqual(["s-cold.jsonl"]);
});

const fileCall = (id: string, name: string, input: Record<string, string | number>) => ({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name, input }] },
});
// The CLI's Read output for lines first..last: each numbered, then a tab.
const numbered = (first: number, last: number): string =>
    Array.from({ length: last - first + 1 }, (_, index) => `${first + index}\tconst row = ${first + index}; // a line of code`).join("\n");

test("a read later reads show again clears even among the newest results, while an edit leaves its read current", () => {
    const entries = chain([
        fileCall("r1", "Read", { file_path: "/a.ts", offset: 5, limit: 6 }),
        result("r1", numbered(5, 10)),
        fileCall("r2", "Read", { file_path: "/b.ts" }),
        result("r2", numbered(1, 8)),
        fileCall("r3", "Read", { file_path: "/a.ts" }),
        result("r3", numbered(1, 20)),
        fileCall("e", "Edit", { file_path: "/b.ts", old_string: "row = 2", new_string: "row = 3" }),
        result("e", "The file /b.ts has been updated."),
    ]);
    const copied = copySession(entries, 10, "copy");
    expect(copied.stats).toEqual({ cleared: 1, kept: 3, droppedLines: 0 });
    expect(resultsOf(parse(copied.text))).toEqual([
        "[Output cleared at hand-off to save context: Read /a.ts, was 6 lines. Later reads of /a.ts show these lines again.]",
        numbered(1, 8),
        numbered(1, 20),
        "The file /b.ts has been updated.",
    ]);
    expect(copySession(entries, Infinity, "whole").stats.cleared).toBe(0);
});
