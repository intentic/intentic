import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ignoreMatcher } from "../project/project-files.js";
import { readListingRecord, walkLocal, writeListingRecord, type CachedHash } from "../project/project-local.js";
import { PROJECT_IGNORES } from "../ssh.js";

test("reading a 10,000-entry listing hash cache and walking a local tree avoids intermediate arrays and per-entry path splits", async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "machine-listing-record-"));
    const goodPath = join(dir, "good.json");
    const badPath = join(dir, "bad.json");
    const otherDirPath = join(dir, "other.json");
    const treeDir = join(dir, "tree");
    const localDir = "/home/dev/project";
    const remoteDir = "/work/project";

    const files = new Map<string, CachedHash>();
    const agreed = new Map<string, string>();
    const hash = "a".repeat(64);
    for (let i = 0; i < 10_000; i += 1) {
        const path = `packages/pkg-${i % 20}/src/file-${i}.ts`;
        files.set(path, { size: 100 + i, mtimeMs: 1_700_000_000_000 + i, ctimeMs: 1_700_000_000_000 + i, hash });
        agreed.set(path, hash);
    }

    await writeListingRecord(goodPath, localDir, remoteDir, { files, agreed });
    fs.writeFileSync(badPath, JSON.stringify({ localDir, remoteDir, files: { "a.ts": [1, 2, "bad", hash] }, agreed: {} }));
    fs.writeFileSync(otherDirPath, JSON.stringify({ localDir: "/other", remoteDir, files: {}, agreed: {} }));

    // Build a 400-file local tree across 10 nested folders to exercise walkLocal's per-segment portability check.
    for (let d = 0; d < 10; d += 1) {
        const sub = join(treeDir, "packages", `pkg-${d}`, "src");
        fs.mkdirSync(sub, { recursive: true });
        for (let f = 0; f < 40; f += 1) {
            fs.writeFileSync(join(sub, `mod-${f}.ts`), `export const n = ${f};\n`);
        }
    }
    const ignored = ignoreMatcher(PROJECT_IGNORES);

    const entriesSpy = jest.spyOn(Object, "entries");
    const keysSpy = jest.spyOn(Object, "keys");
    const mapSpy = jest.spyOn(Array.prototype, "map");
    const splitSpy = jest.spyOn(String.prototype, "split");
    try {
        const loaded = await readListingRecord(goodPath, localDir, remoteDir);
        const bad = await readListingRecord(badPath, localDir, remoteDir);
        const other = await readListingRecord(otherDirPath, localDir, remoteDir);
        const walked = await walkLocal({ root: treeDir, ignored, cached: new Map(), wantsHash: () => false });

        const measured = entriesSpy.mock.calls.length + keysSpy.mock.calls.length + mapSpy.mock.calls.length + splitSpy.mock.calls.length;

        expect(loaded.files.size).toBe(10_000);
        expect(loaded.agreed.size).toBe(10_000);
        expect(loaded.files.get("packages/pkg-0/src/file-0.ts")).toEqual({ size: 100, mtimeMs: 1_700_000_000_000, ctimeMs: 1_700_000_000_000, hash });
        expect(bad.files.size).toBe(0);
        expect(other.files.size).toBe(0);
        expect(walked.listing.size).toBe(400);

        const result = `${loaded.files.size}/${loaded.agreed.size}/${bad.files.size}/${other.files.size}/${walked.listing.size}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-listing-record ${measured} ${result}\n`);
        } else {
            expect(measured).toBe(0);
        }
    } finally {
        entriesSpy.mockRestore();
        keysSpy.mockRestore();
        mapSpy.mockRestore();
        splitSpy.mockRestore();
        fs.rmSync(dir, { force: true, recursive: true });
    }
});
