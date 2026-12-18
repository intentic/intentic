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
const result = (id: string, text: string): Record<string, unknown> => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] } });
const thinking = (): Record<string, unknown> => ({ type: "assistant", message: { id: "m-think", role: "assistant", content: [{ type: "thinking", thinking: "", signature: "sig" }] } });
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
        return Array.isArray(content) ? (content as { type: string; content: string }[]).filter((b) => b.type === "tool_result").map((b) => b.content) : [];
    });

// Outputs long enough that a stub is shorter: one no longer than its stub is left as it was (claude-session-trim.ts).
const output = (count: number, word: string): string => Array.from({ length: count }, (_, index) => `${word} ${index}: some output long enough to count`).join("\n");
const TEST_OUT = output(3, "test");
const CAT_OUT = output(1, "x.ts").repeat(4);

const session = (): SessionLine[] =>
    chain([user("fix the flaky test"), thinking(), call("t1", "pnpm test"), result("t1", TEST_OUT), call("t2", "cat x.ts"), result("t2", CAT_OUT), call("t3", "git diff", 90_000), result("t3", "diff")]);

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

    it("with no limit copies every result and only strips thinking", () => {
        const { text, stats } = copySession(session(), Number.POSITIVE_INFINITY, "new");
        expect(stats.cleared).toBe(0);
        expect(resultsOf(parse(text))).toEqual([TEST_OUT, CAT_OUT, "diff"]);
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
            ...Array.from({ length: 12 }, (_, index) => [call(`c${index}`, `cat ${index}.log`, 20_000 + index * 10_000), result(`c${index}`, big)]).flat(),
        ]);
        const trimmed = estimateCopy(many, undefined);
        expect(trimmed?.cleared).toBe(2);
        expect(trimmed?.trimTokens).toBeLessThan(trimmed?.carryTokens ?? 0);
        expect(trimmed?.trimTokens).toBeGreaterThan(trimmed?.overhead ?? 0);
    });
});

describe("writeSessionCopy", () => {
    it("writes the trimmed copy beside the original under a new id and leaves the original alone", async () => {
        const store = await mkdtemp(join(tmpdir(), "session-copy-"));
        try {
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
        } finally {
            await rm(store, { recursive: true, force: true });
        }
    });
});

// A fenced or jailed turn writes its own store, so it can put a link where the CLI keeps its session. The daemon reading
// through it would copy another conversation's session into this one's store, for its next turn to resume.
describe("a session reached through a link out of the store", () => {
    const ownSession = async (): Promise<{ readonly store: string; readonly elsewhere: string; readonly theirs: string }> => {
        const store = await mkdtemp(join(tmpdir(), "session-copy-own-"));
        const elsewhere = await mkdtemp(join(tmpdir(), "session-copy-other-"));
        const theirs = join(elsewhere, "projects", "-work");
        await mkdir(theirs, { recursive: true });
        await writeFile(join(theirs, "s-1.jsonl"), `${session().map((l) => l.raw).join("\n")}\n`);
        await mkdir(join(store, "projects"), { recursive: true });
        return { store, elsewhere, theirs };
    };

    it("is not read when the session file is a link", async () => {
        const { store, elsewhere, theirs } = await ownSession();
        try {
            await mkdir(join(store, "projects", "-work"));
            await symlink(join(theirs, "s-1.jsonl"), join(store, "projects", "-work", "s-1.jsonl"));
            expect(await readSessionChain(store, "s-1", false)).toBeUndefined();
            expect(await writeSessionCopy(store, "s-1", { keep: 10, dropUnanswered: false })).toBeUndefined();
        } finally {
            await rm(store, { recursive: true, force: true });
            await rm(elsewhere, { recursive: true, force: true });
        }
    });

    it("is not read, nor a copy written there, when the projects folder is a link", async () => {
        const { store, elsewhere } = await ownSession();
        try {
            await rm(join(store, "projects"), { recursive: true });
            await symlink(join(elsewhere, "projects"), join(store, "projects"));
            expect(await readSessionChain(store, "s-1", false)).toBeUndefined();
            expect(await writeSessionCopy(store, "s-1", { keep: 10, dropUnanswered: false })).toBeUndefined();
            expect(await readdir(join(elsewhere, "projects", "-work"))).toEqual(["s-1.jsonl"]);
        } finally {
            await rm(store, { recursive: true, force: true });
            await rm(elsewhere, { recursive: true, force: true });
        }
    });

    // The folder swapped for a link between the read and the write: the copy lands nowhere rather than outside.
    it("never has a copy written into a folder outside the store", async () => {
        const { store, elsewhere, theirs } = await ownSession();
        try {
            await symlink(theirs, join(store, "projects", "-work"));
            const beside = join(store, "projects", "-work", "s-1.jsonl");
            await expect(writeBesideSession(store, beside, "copy.jsonl", "{}\n")).rejects.toThrow();
            await rm(join(store, "projects"), { recursive: true });
            await symlink(join(elsewhere, "projects"), join(store, "projects"));
            await expect(writeBesideSession(store, beside, "copy.jsonl", "{}\n")).rejects.toThrow("not inside its store");
            expect(await readdir(theirs)).toEqual(["s-1.jsonl"]);
        } finally {
            await rm(store, { recursive: true, force: true });
            await rm(elsewhere, { recursive: true, force: true });
        }
    });
});

// What a cold trim and a hand-off read before a turn resumes the session: one the cold-session sweep compressed is
// thawed first, whole, rather than read as a session the store does not hold.
test("a session the cold-session sweep compressed is read whole, and thawed in place", async () => {
    const store = await mkdtemp(join(tmpdir(), "session-copy-thaw-"));
    try {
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
    } finally {
        await rm(store, { recursive: true, force: true });
    }
});

const fileCall = (id: string, name: string, input: Record<string, string | number>) => ({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name, input }] },
});
// The CLI's Read output for lines first..last: each numbered, then a tab.
const numbered = (first: number, last: number): string => Array.from({ length: last - first + 1 }, (_, index) => `${first + index}\tconst row = ${first + index}; // a line of code`).join("\n");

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

test("a later Write replaces what a Read showed; an Edit or MultiEdit does not", () => {
    for (const [name, cleared] of [["Write", 1], ["Edit", 0], ["MultiEdit", 0]] as const) {
        const entries = chain([fileCall("r", "Read", { file_path: "/a/./b" }), result("r", numbered(1, 12)), fileCall("w", name, { file_path: "/a/b" }), result("w", "written")]);
        expect(copySession(entries, 10, "copy").stats).toEqual({ cleared, kept: 2 - cleared, droppedLines: 0 });
    }
});

test("failed file edits and failed re-reads leave the earlier snapshot current", () => {
    const entries = chain([
        { type: "assistant", message: { content: [{ type: "tool_use", id: "r", name: "Read", input: { file_path: "/a" } }] } },
        result("r", "current"),
        ...["Edit", "Read"].flatMap((name) => [
            { type: "assistant", message: { content: [{ type: "tool_use", id: name, name, input: { file_path: "/a" } }] } },
            { type: "user", message: { content: [{ type: "tool_result", tool_use_id: name, is_error: true, content: "failed" }] } },
        ]),
    ]);
    expect(copySession(entries, 10, "copy").stats).toEqual({ cleared: 0, kept: 3, droppedLines: 0 });
});
