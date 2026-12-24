import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { clearNewestRun, isDowngrade, newerBuildRan, newestRunDocument, newestRunVersion, recordNewestRun } from "./newest-run.js";

const workspace = (): Promise<string> => mkdtemp(join(tmpdir(), "newest-run-"));
const stampOf = async (root: string): Promise<unknown> => JSON.parse(await readFile(join(root, newestRunDocument.path), "utf8"));
const stampWith = async (root: string, content: string): Promise<void> => {
    const path = join(root, newestRunDocument.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
};

afterEach(() => {
    clearNewestRun();
});

test("the stamp only moves forward: a rollback must not erase the evidence it exists to explain", async () => {
    const root = await workspace();
    await recordNewestRun(root, "1.200.0", { engine: 12, digest: "aaaa000011112222" });
    // The rolled-back daemon boots older and knows fewer conversions; the stamp keeps naming the newer run.
    await recordNewestRun(root, "1.199.0", { engine: 9, digest: "0000000011112222" });
    expect(await stampOf(root)).toEqual({ version: "1.200.0", engine: 12, digest: "aaaa000011112222" });
    expect([newerBuildRan("1.199.0"), isDowngrade("1.199.0"), isDowngrade("1.200.0"), isDowngrade("1.201.0")]).toEqual([true, true, false, false]);
    // A dev build names no release: it is never the older one, stamps nothing, and still learns the stamp.
    await recordNewestRun(root, "0.0.0");
    expect([newestRunVersion(), isDowngrade("0.0.0")]).toEqual(["1.200.0", false]);
    // A newer build that retired a document counts fewer conversions: the count stays up for older readers, the digest is its own.
    await recordNewestRun(root, "1.201.0", { engine: 11, digest: "bbbb000011112222" });
    expect(await stampOf(root)).toEqual({ version: "1.201.0", engine: 12, digest: "bbbb000011112222" });
});

test("a mangled stamp reads as absent and re-establishes itself", async () => {
    const root = await workspace();
    await stampWith(root, "not json");
    await recordNewestRun(root, "1.199.0");
    expect(newestRunVersion()).toBe("1.199.0");
});

// An older build counted whatever it had loaded, often more than a newer one's registry holds.
test.each([
    { stamp: { version: "1.300.0", engine: 400 }, learned: "1.300.0", olderIsDowngrade: true },
    // Naming no release, it reports no downgrade.
    { stamp: { engine: 400 }, learned: undefined, olderIsDowngrade: false },
])("a stamp from before the digest reads by its version, and its count carries forward: $stamp", async ({ stamp, learned, olderIsDowngrade }) => {
    const root = await workspace();
    await stampWith(root, JSON.stringify(stamp));
    // A daemon that may not converge the workspace learns the stamp and writes nothing.
    await recordNewestRun(root, "1.301.0", { write: false });
    expect([newestRunVersion(), isDowngrade("1.301.0"), isDowngrade("1.299.0")]).toEqual([learned, false, olderIsDowngrade]);
    expect(await stampOf(root)).toEqual(stamp);
    await recordNewestRun(root, "1.301.0", { engine: 84, digest: "cccc000011112222" });
    expect(await stampOf(root)).toEqual({ version: "1.301.0", engine: 400, digest: "cccc000011112222" });
});
