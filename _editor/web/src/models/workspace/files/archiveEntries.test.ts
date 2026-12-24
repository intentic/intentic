import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { archiveAbove, isArchiveContent, opensAsFolder } from "./archiveEntries";

const entry = (path: string, type: `file` | `dir` = `file`): WorkspaceTreeEntry => ({ name: path.split(`/`).at(-1) ?? path, path, type });
// The tree as these helpers read it: a path it knows, or undefined for one the walk never listed.
const treeOf = (...entries: readonly WorkspaceTreeEntry[]) => {
    const byPath = new Map(entries.map((listed) => [listed.path, listed]));
    return (path: string): WorkspaceTreeEntry | undefined => byPath.get(path);
};

it(`opens a zip or tar like a folder, never a single compressed file or a folder named like one`, () => {
    expect([`photos.zip`, `site.tar.gz`, `server.log.gz`, `bundle.7z`, `a.ts`].map((name) => opensAsFolder(entry(name)))).toEqual([true, true, false, false, false]);
    expect(opensAsFolder(entry(`photos.zip`, `dir`))).toBe(false);
});

const ZIP = `drop/photos.zip`;
const zipped = treeOf(entry(ZIP), entry(`${ZIP}/holiday`, `dir`), entry(`${ZIP}/holiday/a.jpg`), entry(`src`, `dir`), entry(`src/a.ts`));
it.each([
    [`everything under an archive, at any depth`, `${ZIP}/holiday/a.jpg`, zipped, true],
    // Renaming, moving or deleting the zip is ordinary file management.
    [`not the archive file itself`, ZIP, zipped, false],
    [`not the workspace proper`, `src/a.ts`, zipped, false],
    [`not a folder the tree says is one, whatever its name`, `${ZIP}/a.jpg`, treeOf(entry(ZIP, `dir`), entry(`${ZIP}/a.jpg`)), false],
    [`a path under an unlisted archive, erring towards read-only`, `${ZIP}/a.jpg`, treeOf(), true],
])(`counts as an archive's contents: %s`, (_, path, tree, content) => {
    expect(isArchiveContent(path, tree)).toBe(content);
});

it(`names the archive a folder is inside, or is`, () => {
    expect([`${ZIP}/holiday`, ZIP, `src`].map((dir) => archiveAbove(dir, zipped))).toEqual([ZIP, ZIP, undefined]);
});
