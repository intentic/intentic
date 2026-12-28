import { mkdir, mkdtemp, readdir, readFile, stat, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { foldTurn } from "@intentic/sandbox-contract/transcript-fold";
import { conversationUnits, QUARANTINE_MS } from "../store/conversation-units.js";
import { blobsRoot } from "./record/record-blobs.js";
import { backupFile } from "./record/record-convert.js";
import { BLOB_GRACE_MS, fileTranscriptRecord, legacyTranscriptFile, transcriptFile, windowOf } from "./transcript-record.js";
import { openingRows } from "./turn-transcript.js";

const dir = (): Promise<string> => mkdtemp(join(tmpdir(), "transcript-record-"));

const said = (text: string): TranscriptRow => ({ role: "assistant", text });
const asked = (text: string): TranscriptRow => ({ role: "user", text });
const textsOf = (rows: readonly TranscriptRow[]): string[] => rows.map((row) => row.text);
// A row whose output is long enough to be kept out of line, as a blob.
const ran = (output: string): TranscriptRow => ({
    role: "assistant",
    text: "ran it",
    tools: [{ id: "t1", name: "Bash", category: "execute", status: "completed", target: "cat", content: [{ type: "text", text: output }] }],
});
const blobsIn = async (root: string): Promise<string[]> => (await readdir(blobsRoot(root), { recursive: true })).filter((name) => name.endsWith(".zst"));
// Every blob as old as the sweep's grace, so the next one judges it.
const ageBlobs = async (root: string): Promise<void> => {
    const past = new Date(Date.now() - 2 * BLOB_GRACE_MS);
    await Promise.all((await blobsIn(root)).map((name) => utimes(join(blobsRoot(root), name), past, past)));
};
// SAFETY: a matcher standing in for the id the record mints as it appends, compared only by toEqual.
const ROW_ID = expect.any(String) as string;

// 2026-12-28: a chat opened on its last turns with nothing to answer, the card it waited with a page above.
describe("a page that has cards to reach back to", () => {
    const waits = (requestId: string): TranscriptRow => ({ role: "assistant", text: `ask ${requestId}`, permission: { requestId, toolName: "Bash", status: "pending" } });
    // Eight turns of a question and an answer, with a card after the answer in the second and the fourth.
    const rows: TranscriptRow[] = Array.from({ length: 8 }, (_, turn) => [asked(`q${turn}`), said(`a${turn}`), ...(turn === 1 || turn === 3 ? [waits(`need-${turn}`)] : [])]).flat();
    const opensOn = async (window: Parameters<typeof windowOf>[1]) => {
        const { rows: page, from, more } = await windowOf(rows, { turns: 2, ...window });
        expect(rows.slice(from).map(({ text }) => text)).toEqual(textsOf(page));
        return [page[0]?.text, more];
    };

    it("opens on the turn that asked the oldest of them, and on its own turns where none waits further back", async () => {
        expect(await opensOn({})).toEqual(["q6", true]);
        expect(await opensOn({ reach: ["need-3"] })).toEqual(["q3", true]);
        expect(await opensOn({ reach: ["need-3", "need-1"] })).toEqual(["q1", true]);
        expect(await opensOn({ turns: 6, reach: ["need-3"] })).toEqual(["q2", true]);
    });

    it("goes no further than a page may hold, and carries nothing for a card it could not reach", async () => {
        expect(await opensOn({ reach: ["need-1"], maxRows: 12 })).toEqual(["q6", true]);
        expect(await opensOn({ reach: ["need-3", "need-1"], maxRows: 13 })).toEqual(["q3", true]);
        expect(await opensOn({ reach: ["need-gone"] })).toEqual(["q6", true]);
        expect(await opensOn({ reach: ["need-gone"], turns: 20 })).toEqual(["q0", false]);
    });
});

describe("fileTranscriptRecord", () => {
    // The row index is kept across calls and extended over the appended tail; every answer must still be what a fresh
    // read of the file would say.
    it("reads back the turns it was given, counting, paging and finding as a fresh read of the record would", async () => {
        const root = await dir();
        const record = fileTranscriptRecord(root);
        await record.append("c1", [asked("one"), said("first")]);
        expect(await record.count("c1")).toBe(2);
        await record.append("c1", [asked("two"), said("second")]);
        expect(await record.count("c1")).toBe(4);
        expect(textsOf(await record.read("c1"))).toEqual(["one", "first", "two", "second"]);
        expect(textsOf((await record.window("c1", { turns: 1 })).rows)).toEqual(["two", "second"]);
        expect((await record.findBack("c1", (message) => message.text.startsWith("fir")))?.text).toBe("first");
        expect(await fileTranscriptRecord(root).count("c1")).toBe(4);
        expect(await record.read("c2")).toEqual([]);
        // An id that is not filename-safe never reaches a path.
        await record.append("../escape", [said("nope")]);
        expect(await record.read("../escape")).toEqual([]);
    });

    it("fails a record that exists but cannot be read, rather than answering a conversation with no history", async () => {
        const root = await dir();
        const record = fileTranscriptRecord(root);
        await mkdir(transcriptFile(root, "c1"), { recursive: true });
        await expect(record.read("c1")).rejects.toThrow(/EISDIR/);
        await expect(record.truncate("c1", 0)).rejects.toThrow(/EISDIR/);
    });

    it("opens a branch with the source's first rows, once, and leaves the source alone", async () => {
        const record = fileTranscriptRecord(await dir());
        await record.append("c1", [asked("one"), said("first"), asked("two"), said("second")]);
        await record.fork("c2", "c1", 2);
        await record.append("c2", [asked("two, revised"), said("redone")]);
        // A repeated origin cannot re-copy over the branch's own turns.
        await record.fork("c2", "c1", 2);
        expect(textsOf(await record.read("c2"))).toEqual(["one", "first", "two, revised", "redone"]);
        expect(textsOf(await record.read("c1"))).toEqual(["one", "first", "two", "second"]);
    });

    it("truncates to the rows it keeps, says how many it dropped, and forgets the index that held them", async () => {
        const root = await dir();
        const record = fileTranscriptRecord(root);
        await record.append("c1", [asked("one"), said("first"), asked("two"), said("second")]);
        expect(await record.count("c1")).toBe(4);
        expect(await record.truncate("c1", 2)).toBe(2);
        expect(await record.count("c1")).toBe(2);
        expect(textsOf((await record.window("c1", {})).rows)).toEqual(["one", "first"]);
        expect(await record.truncate("c1", 2)).toBe(0);
        expect(await readdir(dirname(transcriptFile(root, "c1")))).toEqual(["transcript.jsonl.zst"]);
    });

    it("costs a torn final turn its own rows, and the next append lands whole instead of joining it", async () => {
        const root = await dir();
        const record = fileTranscriptRecord(root);
        await record.append("c1", [said("whole")]);
        await record.append("c1", [said("torn")]);
        // A write the daemon was killed in the middle of.
        await truncate(transcriptFile(root, "c1"), (await stat(transcriptFile(root, "c1"))).size - 5);
        const reopened = fileTranscriptRecord(root);
        expect(textsOf(await reopened.read("c1"))).toEqual(["whole"]);
        await reopened.append("c1", [said("after")]);
        expect(await reopened.count("c1")).toBe(2);
        expect(textsOf(await fileTranscriptRecord(root).read("c1"))).toEqual(["whole", "after"]);
    });

    it("reads a record from before the log as it stands, and converts it, backed up, before its first change", async () => {
        const root = await dir();
        const legacy = legacyTranscriptFile(root, "c1");
        await mkdir(dirname(legacy), { recursive: true });
        const rows = [{ role: "user", text: "one" }, said("first")];
        await writeFile(legacy, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
        const record = fileTranscriptRecord(root);
        expect(textsOf(await record.read("c1"))).toEqual(["one", "first"]);
        expect(textsOf((await record.window("c1", {})).rows)).toEqual(["one", "first"]);
        await record.append("c1", [said("second")]);
        expect(textsOf(await record.read("c1"))).toEqual(["one", "first", "second"]);
        expect(await readdir(dirname(legacy))).toEqual(["transcript.jsonl.zst"]);
        expect(zstdDecompressSync(await readFile(backupFile(root, "c1"))).toString("utf8")).toBe(`${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
    });

    it("keeps a long output whole through a fork, stored once for both conversations", async () => {
        const root = await dir();
        const record = fileTranscriptRecord(root);
        const dump = "0123456789".repeat(5_000);
        await record.append("c1", [asked("go"), ran(dump)]);
        await record.fork("c2", "c1", 2);
        for (const id of ["c1", "c2"]) {
            expect((await record.read(id))[1]?.tools?.[0]?.content).toEqual([{ type: "text", text: dump }]);
        }
        expect(await blobsIn(root)).toHaveLength(1);
    });

    it("sweeps the blobs only a gone record named, and every output another record names stays whole", async () => {
        const root = await dir();
        const record = fileTranscriptRecord(root);
        const shared = "s".repeat(20_000);
        const kept = [ran(shared), ran("k".repeat(20_000))];
        await record.append("gone-1", [ran(shared), ran("g".repeat(20_000))]);
        await record.append("kept-1", kept);
        // Named within the grace, so nothing is judged yet.
        expect(await record.sweep(new Set(["gone-1"]))).toBe(0);
        await ageBlobs(root);

        expect(await record.sweep(new Set(["gone-1"]))).toBe(1);
        expect(await blobsIn(root)).toHaveLength(2);
        // Each row named as it was appended, its output read back whole.
        expect(await record.read("kept-1")).toEqual(kept.map((row) => ({ ...row, rowId: ROW_ID })));
    });

    it("keeps the blobs a record the orphan sweep set aside names, until that record is removed for good", async () => {
        const root = await dir();
        const record = fileTranscriptRecord(root);
        await record.append("orphan-1", [ran("o".repeat(20_000))]);
        await record.append("kept-1", [ran("k".repeat(20_000))]);
        const later = Date.now() + 2 * 60 * 60_000;
        const units = conversationUnits(root, { has: (id) => id === "kept-1", any: () => true, recreated: false });
        expect(await units.sweep(later)).toEqual({ quarantined: ["orphan-1"], pruned: [] });
        await ageBlobs(root);

        expect(await record.sweep(new Set())).toBe(0);
        expect(await blobsIn(root)).toHaveLength(2);

        expect(await units.sweep(later + QUARANTINE_MS + 1)).toEqual({ quarantined: [], pruned: ["orphan-1"] });
        expect(await record.sweep(new Set())).toBe(1);
        expect(await blobsIn(root)).toHaveLength(1);
    });
});

// Every row is named: a run's rows by the ids the run drew, a row written outside one by the record as it is appended, and
// a row recorded before ids by its position. A reader keeps a cursor (a position and the id of the row before it) and
// reads only what the record gained past it, or the latest page when the record no longer runs through it.
describe("row ids and reading forward", () => {
    const ids = (rows: readonly TranscriptRow[]): (string | undefined)[] => rows.map((row) => row.rowId);

    it("names a row written without an id as it is appended, keeps one given, and every read answers the same ids", async () => {
        const record = fileTranscriptRecord(await dir());
        await record.append("c1", [{ role: "user", text: "one", rowId: "given" }, said("first")]);
        const read = await record.read("c1");
        expect(read[0]?.rowId).toBe("given");
        expect(read[1]?.rowId).toMatch(/^[0-9a-z]{12}$/u);
        expect(ids(await record.rows("c1"))).toEqual(ids(read));
        expect(ids((await record.window("c1", {})).rows)).toEqual(ids(read));
        expect((await record.findBack("c1", (row) => row.text === "first"))?.rowId).toBe(read[1]?.rowId);
        // A branch copies stored lines, so its copied rows keep their names.
        await record.fork("c2", "c1", 2);
        expect(ids(await record.read("c2"))).toEqual(ids(read));
    });

    it("names a row recorded before ids by its position in the whole record, on every read", async () => {
        const root = await dir();
        const legacy = legacyTranscriptFile(root, "c1");
        await mkdir(dirname(legacy), { recursive: true });
        const rows = [{ role: "user", text: "one" }, said("first"), { role: "user", text: "two" }, said("second")];
        await writeFile(legacy, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
        const record = fileTranscriptRecord(root);
        expect(ids(await record.read("c1"))).toEqual(["@0", "@1", "@2", "@3"]);
        expect(ids((await record.window("c1", { before: 4, turns: 1 })).rows)).toEqual(["@2", "@3"]);
        expect((await record.findBack("c1", (row) => row.text === "first"))?.rowId).toBe("@1");
        // Converted on its first change, its old rows keep their positions' names and the new one is minted.
        await record.append("c1", [said("third")]);
        const after = await record.read("c1");
        expect(ids(after).slice(0, 4)).toEqual(["@0", "@1", "@2", "@3"]);
        expect(after[4]?.rowId).toMatch(/^[0-9a-z]{12}$/u);
        expect(ids((await record.forward("c1", { after: 4, afterRow: "@3" }))?.rows ?? [])).toEqual([after[4]?.rowId]);
    });

    it("reads forward only what the record gained past a reader's cursor", async () => {
        const record = fileTranscriptRecord(await dir());
        await record.append("c1", [{ role: "user", text: "one" }, said("first")]);
        const page = await record.window("c1", {});
        expect(page.through).toBe(2);
        await record.append("c1", [{ role: "user", text: "two" }, said("second")]);
        const cursor = { after: page.through ?? 0, afterRow: page.rows.at(-1)?.rowId };
        const gained = await record.forward("c1", cursor);
        expect(gained).toMatchObject({ from: 2, through: 4 });
        expect(textsOf(gained?.rows ?? [])).toEqual(["two", "second"]);
        expect(await record.window("c1", cursor)).toMatchObject({ from: 2, through: 4, more: true, continuous: true });
        // Nothing gained is an empty read that still carries on, and a reader at 0 needs no row to name.
        expect(await record.forward("c1", { after: 4, afterRow: gained?.rows.at(-1)?.rowId })).toEqual({ rows: [], from: 4, through: 4 });
        expect(textsOf((await record.forward("c1", { after: 0 }))?.rows ?? [])).toEqual(["one", "first", "two", "second"]);
        expect(await record.forward("c-none", { after: 0 })).toEqual({ rows: [], from: 0, through: 0 });
    });

    it("answers the latest page instead when the record was rewound under the cursor, or ran past what one page carries", async () => {
        const record = fileTranscriptRecord(await dir());
        await record.append("c1", [{ role: "user", text: "one" }, said("first"), { role: "user", text: "two" }, said("second")]);
        const held = await record.read("c1");
        const cursor = { after: 4, afterRow: held[3]?.rowId };
        // Rewound to the first turn and written again: position 4 exists once more, but the row before it is not the one
        // the reader holds.
        await record.truncate("c1", 2);
        await record.append("c1", [{ role: "user", text: "again" }, said("anew")]);
        expect(await record.forward("c1", cursor)).toBeUndefined();
        const page = await record.window("c1", cursor);
        expect(page).toMatchObject({ from: 0, through: 4, more: false, continuous: false });
        expect(textsOf(page.rows)).toEqual(["one", "first", "again", "anew"]);
        // A cursor past the end, a row the reader never held, and more than one page all answer the latest page too.
        expect(await record.forward("c1", { after: 5, afterRow: "x" })).toBeUndefined();
        expect(await record.forward("c1", { after: 2, afterRow: "not-the-row" })).toBeUndefined();
        const afterRow = (await record.read("c1"))[1]?.rowId;
        expect(await record.forward("c1", { after: 2, afterRow, maxRows: 1 })).toBeUndefined();
        expect(await record.forward("c1", { after: 2, afterRow, maxBytes: 10 })).toBeUndefined();
        expect(textsOf((await record.forward("c1", { after: 2, afterRow }))?.rows ?? [])).toEqual(["again", "anew"]);
        // `before` is paging back, whatever `after` says.
        expect((await record.window("c1", { ...cursor, before: 2 })).continuous).toBeUndefined();
    });

    it("reads forward the same in memory, for the route fakes", async () => {
        const rows: TranscriptRow[] = [{ role: "user", text: "one" }, said("first"), { role: "user", text: "two", rowId: "r2" }, said("second")];
        expect(await windowOf(rows, { after: 3, afterRow: "r2" })).toMatchObject({ from: 3, through: 4, continuous: true, rows: [{ text: "second", rowId: "@3" }] });
        expect(await windowOf(rows, { after: 3, afterRow: "@2" })).toMatchObject({ from: 0, through: 4, continuous: false });
        expect(ids((await windowOf(rows, {})).rows)).toEqual(["@0", "@1", "r2", "@3"]);
    });
});

// The fold the daemon runs live, through the record: what a restart reads back of a turn.
test("a turn folded live reads back whole, the message id a rewind recognises it by included", async () => {
    const record = fileTranscriptRecord(await dir());
    const events: AgentEvent[] = [
        { kind: "delta", text: "on it" },
        { kind: "text_end" },
        { kind: "tool_call", id: "t1", name: "Bash", category: "execute", status: "in_progress", target: "pnpm test" },
        { kind: "tool_call_update", id: "t1", status: "completed", content: [{ type: "text", text: "1 passed" }] },
    ];
    await record.append("c1", foldTurn(openingRows({ prompt: "do the thing", messageId: "m-1" }, WORKSPACE_ROOT, 1_767_225_600_000), events));
    const restored = await record.read("c1");
    expect(restored[0]).toEqual({ role: "user", text: "do the thing", sentAt: 1_767_225_600_000, messageId: "m-1", rowId: ROW_ID });
    expect(restored.map((message) => message.text)).toContain("on it");
    expect(restored.flatMap((message) => message.tools ?? [])).toEqual([
        { id: "t1", name: "Bash", category: "execute", status: "completed", target: "pnpm test", content: [{ type: "text", text: "1 passed" }] },
    ]);
});
