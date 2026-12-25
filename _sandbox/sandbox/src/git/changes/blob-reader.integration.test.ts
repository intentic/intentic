import { spawnSync } from "node:child_process";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { readObject } from "./blob-reader.js";

// The resident reader against a real repository: the bytes git has, nothing for a missing or oversized object, and an
// index spec read afresh, since a long-lived reader would answer it from the index it started with.

const text = async (dir: string, spec: string): Promise<string | undefined> => (await readObject(dir, spec, 1024))?.toString("utf8");

test("reads blobs and committed paths many at once, and nothing for a missing object or one past the cap", async () => {
    const dir = await newRepo(await tempDir());
    const head = await commit(dir, { "a.txt": "first\n", "big.txt": "x".repeat(4096) });
    const blob = await sh(dir, "rev-parse", "HEAD:a.txt");
    const reads = await Promise.all(Array.from({ length: 20 }, (_, index) => text(dir, index % 2 === 0 ? blob : `${head}:a.txt`)));
    expect(new Set(reads)).toEqual(new Set(["first\n"]));
    expect(await Promise.all([`${head}:nope.txt`, "0".repeat(40), `${head}:big.txt`].map((spec) => text(dir, spec)))).toEqual([undefined, undefined, undefined]);
    expect((await readObject(dir, `${head}:big.txt`, 8192))?.toString("utf8")).toBe("x".repeat(4096));

    for (const staged of ["staged\n", "staged again\n"]) {
        await write(dir, { "a.txt": staged });
        await sh(dir, "add", "a.txt");
        expect(await text(dir, ":0:a.txt")).toBe(staged);
    }
});

test("a reader whose git was killed costs the read in flight, never the daemon, and the next read starts another", async () => {
    const dir = await newRepo(await tempDir());
    const spec = `${await sh(dir, "rev-parse", "HEAD")}:readme.md`;
    expect(await text(dir, spec)).toBe("v1\n");
    // Synchronous, so the read after it is written before this process can have seen the exit.
    expect(spawnSync("pkill", ["-9", "-f", `${dir} cat-file`]).status).toBe(0);
    await text(dir, spec);
    expect(await text(dir, spec)).toBe("v1\n");
});
