import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";
import { diskTree } from "../../disk-tree.testing.js";
import { archiveOf, zipTools } from "./archives.testing.js";
import { extractArchive, UnknownArchiveError } from "./workspace-extract.js";

// Drives the real tar, gzip and unzip the daemon spawns, over real archives.

const listing = async (dir: string): Promise<string[]> => (await readdir(dir)).toSorted();
const landing = async (archive: string, files: Record<string, string>): Promise<[string, string[]]> => {
    const landed = await extractArchive(await archiveOf(await diskTree({}), archive, files));
    return [basename(landed), await listing(landed)];
};

test.each([
    ["one folder of its own name, not as it twice", "page.tar.gz", { "page/index.html": "x", "page/src/app.ts": "x" }, ["page", ["index.html", "src"]]],
    ["the same under a browser's copy marker", "page (2).tar.gz", { "page/index.html": "x" }, ["page (2)", ["index.html"]]],
    ["the same past a Mac's resource forks, which are dropped", "site.tar.gz", { "site/index.html": "x", "__MACOSX/._index.html": "junk" }, ["site", ["index.html"]]],
    ["loose files wrapped in a folder named after it", "notes.tar.gz", { "a.txt": "a", "b.txt": "b" }, ["notes", ["a.txt", "b.txt"]]],
    ["a single folder of another name, kept", "bundle.tar.gz", { "src/app.ts": "x" }, ["bundle", ["src"]]],
])("an archive lands as %s", async (_what, archive, files, landed) => {
    expect(await landing(archive, files as Record<string, string>)).toEqual(landed as [string, string[]]);
});

test.skipIf(!zipTools.runs)(zipTools.title("a zip unpacks by the same rules"), async () => {
    expect(await landing("page (2).zip", { "page/index.html": "x", "page/src/app.ts": "x" })).toEqual(["page (2)", ["index.html", "src"]]);
});

test("an existing folder of that name is never written over", async () => {
    const root = await diskTree({ "notes/mine.txt": "keep" });
    const landed = await extractArchive(await archiveOf(root, "notes.tar.gz", { "a.txt": "a" }));
    expect(basename(landed)).toBe("notes 2");
    expect(await listing(join(root, "notes"))).toEqual(["mine.txt"]);
});

test("one compressed file lands as the file it was made from, beside the archive", async () => {
    const root = await diskTree({ "server.log.gz": gzipSync("line one\n") });
    const landed = await extractArchive(join(root, "server.log.gz"));
    expect([basename(landed), await readFile(landed, "utf8")]).toEqual(["server.log", "line one\n"]);
});

test("a corrupt archive or an unknown format leaves nothing behind", async () => {
    const root = await diskTree({ "bundle.7z": "not really" });
    await expect(extractArchive(join(root, "bundle.7z"))).rejects.toBeInstanceOf(UnknownArchiveError);
    await writeFile(join(root, "broken.tar.gz"), "nothing a reader can use");
    await expect(extractArchive(join(root, "broken.tar.gz"))).rejects.toThrow(/unpack broken\.tar\.gz/);
    expect(await listing(root)).toEqual(["broken.tar.gz", "bundle.7z"]);
});
