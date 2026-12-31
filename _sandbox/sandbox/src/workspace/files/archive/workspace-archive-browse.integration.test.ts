import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { diskTree } from "../../disk-tree.testing.js";
import { archiveOf, zipTools } from "./archives.testing.js";
import {
    ArchiveTooLargeError,
    archiveChildrenOf,
    archiveMemberPath,
    isBrowsableArchiveFile,
    resetArchiveCache,
    unpackedArchiveDir,
} from "./workspace-archive-browse.js";

// Drives the real unzip and tar the daemon spawns, over real archives, since what a listing says about an archive is only
// as true as the tool that unpacked it.

let root: string;
beforeEach(async () => {
    root = await diskTree({});
    await resetArchiveCache();
});
afterEach(resetArchiveCache);

const names = async (absArchive: string, workspacePath: string, inside = ``): Promise<string[]> =>
    (await archiveChildrenOf(absArchive, workspacePath, inside)).entries.map((entry) => entry.path).toSorted();

test("an archive lists like the folder it holds, under its own path, laid out the way Extract lays it out", async () => {
    const archive = await archiveOf(root, `site.tar.gz`, { "site/a.txt": `hello`, "site/deep/b.txt": `b`, "__MACOSX/._a.txt": `junk` });
    const { entries } = await archiveChildrenOf(archive, `drop/site.tar.gz`, ``);
    expect(entries).toMatchObject([
        { path: `drop/site.tar.gz/deep`, type: `dir` },
        { path: `drop/site.tar.gz/a.txt`, type: `file`, size: 5 },
    ]);
    expect(await names(archive, `drop/site.tar.gz`, `deep`)).toEqual([`drop/site.tar.gz/deep/b.txt`]);
    expect(await archiveMemberPath(archive, `../../etc/passwd`)).toBeUndefined();
});

test.skipIf(!zipTools.runs)(zipTools.title("a zip lists by the same rules"), async () => {
    const archive = await archiveOf(root, `holiday.zip`, { "holiday/a.txt": `a`, "holiday/deep/b.txt": `b` });
    expect(await names(archive, `drop/holiday.zip`)).toEqual([`drop/holiday.zip/a.txt`, `drop/holiday.zip/deep`]);
});

test("a .gitignore inside an archive hides nothing: it is the archive's own content", async () => {
    const archive = await archiveOf(root, `bundle.tar.gz`, { ".gitignore": `secret.txt\n`, "secret.txt": `s`, "node_modules/left.js": `x` });
    expect(await names(archive, `bundle.tar.gz`)).toEqual([`bundle.tar.gz/.gitignore`, `bundle.tar.gz/node_modules`, `bundle.tar.gz/secret.txt`]);
});

test("an archive unpacks once however many readers ask, and somewhere else once it is rewritten", async () => {
    const archive = await archiveOf(root, `notes.tar.gz`, { "a.txt": `a` });
    const [first, ...rest] = await Promise.all([unpackedArchiveDir(archive), unpackedArchiveDir(archive), unpackedArchiveDir(archive)]);
    expect(rest).toEqual([first!, first!]);
    const after = await unpackedArchiveDir(await archiveOf(root, `notes.tar.gz`, { "a.txt": `changed` }));
    expect(after).not.toBe(first);
    expect(await readFile(join(after, `a.txt`), `utf8`)).toBe(`changed`);
});

test("an archive inside an archive opens too, out of its own unpacked copy", async () => {
    const inner = await archiveOf(root, `inner.tar.gz`, { "a.txt": `deep` });
    const outer = await archiveOf(root, `outer.tar.gz`, { "inner.tar.gz": await readFile(inner) });
    expect(await names(outer, `outer.tar.gz`)).toEqual([`outer.tar.gz/inner.tar.gz`]);
    expect(await names(outer, `outer.tar.gz`, `inner.tar.gz`)).toEqual([`outer.tar.gz/inner.tar.gz/a.txt`]);
    expect(await readFile((await archiveMemberPath(outer, `inner.tar.gz/a.txt`)) ?? ``, `utf8`)).toBe(`deep`);
});

test("a corrupt archive fails each time it is asked, never leaving a half-written tree to be read as complete", async () => {
    const archive = join(root, `broken.tar.gz`);
    await writeFile(archive, `nothing a reader can use`);
    await expect(unpackedArchiveDir(archive)).rejects.toThrow(/unpack broken\.tar\.gz/);
    await expect(unpackedArchiveDir(archive)).rejects.toThrow(/unpack broken\.tar\.gz/);
});

test("only a file of a format that holds folders opens as one, and none past the ceiling", async () => {
    await writeFile(join(root, `real.zip`), `x`);
    await writeFile(join(root, `notes.txt.gz`), `x`);
    await mkdir(join(root, `photos.zip`));
    expect(await Promise.all([`real.zip`, `notes.txt.gz`, `photos.zip`].map((name) => isBrowsableArchiveFile(join(root, name))))).toEqual([true, false, false]);
    await expect(unpackedArchiveDir(join(root, `notes.txt.gz`))).rejects.toThrow(/holds no directory/);
    await expect(unpackedArchiveDir(join(root, `real.zip`), { maxBytes: 0 })).rejects.toBeInstanceOf(ArchiveTooLargeError);
});
