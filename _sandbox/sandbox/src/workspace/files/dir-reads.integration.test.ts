import { join } from "node:path";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { diskTree } from "../disk-tree.testing.js";
import { makePipe, unlessWaitingOn } from "../named-pipe.testing.js";
import { type DirReads, freshDirReads, heldDirReads } from "./dir-reads.js";
import { walkWorkspaceTree } from "./workspace-tree.js";

// Reads held between walks against real folders: the walk answers from what it read until the watcher names a change.

const flat = (entries: readonly WorkspaceTreeEntry[]): WorkspaceTreeEntry[] =>
    entries.flatMap((entry) => [entry, ...flat(entry.children ?? [])]);
const listed = async (root: string, reads: DirReads, path: string): Promise<WorkspaceTreeEntry | undefined> =>
    flat((await walkWorkspaceTree(root, { reads })).tree).find((entry) => entry.path === path);

test("a walk answers from held reads until the watcher names a path in that folder", async () => {
    const root = await diskTree({ "app/src/a.ts": "a", "debris/": "" });
    const reads = heldDirReads(root);
    expect((await walkWorkspaceTree(root, { reads })).barren).toEqual(["debris"]);

    await diskTree({ "app/src/a.ts": "aaaa", "app/src/b.ts": "b", "app/lib/c.ts": "c", "debris/kept.ts": "k" }, root);
    expect(await listed(root, reads, "app/src/b.ts")).toBeUndefined();
    reads.changed(["app/src/a.ts", "app/src/b.ts", "app/lib", "app/lib/c.ts", "debris/kept.ts"]);
    expect(await listed(root, reads, "app/src/b.ts")).toMatchObject({ type: "file" });
    expect((await listed(root, reads, "app/src/a.ts"))?.size).toBe(4);
    expect(await listed(root, reads, "app/lib/c.ts")).toMatchObject({ type: "file" });
    expect((await walkWorkspaceTree(root, { reads })).barren).toEqual([]);

    await diskTree({ "app/.gitignore": "src/\n" }, root);
    reads.changed(["app/.gitignore"]);
    expect(await listed(root, reads, "app/src")).toMatchObject({ ignored: true });
});

test("an unnamed change drops everything held, compiled ignore files too, and nothing is held past its time", async () => {
    const root = await diskTree({ "app/a.ts": "a" });
    let now = 1_000;
    const reads = heldDirReads(root, () => now);
    await walkWorkspaceTree(root, { reads });
    const compiled = reads.matchers("dist/\n");
    expect(reads.matchers("dist/\n")).toBe(compiled);

    await diskTree({ "app/b.ts": "b" }, root);
    reads.changed([]);
    expect(await listed(root, reads, "app/b.ts")).toMatchObject({ type: "file" });
    expect(reads.matchers("dist/\n")).not.toBe(compiled);

    await diskTree({ "app/c.ts": "c" }, root);
    expect(await listed(root, reads, "app/c.ts")).toBeUndefined();
    now += 10_001;
    expect(await listed(root, reads, "app/c.ts")).toMatchObject({ type: "file" });
});

// Listed without its rules, what the folder ignores would show as tracked and be offered for deletion.
test("a folder whose .gitignore is there but cannot be read reads as unknown, not as one with no rules", async () => {
    // A link to itself: listed as a file, and reading it fails with ELOOP rather than "not there".
    const root = await diskTree({ "app/.gitignore": { link: ".gitignore" }, "app/src/a.ts": "a" });
    const app = join(root, "app");
    const reads = freshDirReads();
    expect(await reads.listing(app, app, root)).toBeUndefined();
    expect(await reads.names(app)).toBeUndefined();
    expect(await reads.names(join(app, "src"))).toEqual({ dirs: [], others: 1, gitignore: undefined });
});

test("a named pipe called .gitignore holds no rules, and the folder is listed without waiting on it", async () => {
    const root = await diskTree({ "app/src/a.ts": "a" });
    const app = join(root, "app");
    const pipe = makePipe(join(app, ".gitignore"));
    const names = await unlessWaitingOn([pipe], freshDirReads().names(app));
    expect(names).toEqual({ dirs: ["src"], others: 1, gitignore: undefined });
});
