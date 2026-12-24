import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWorkspaceManifests } from "./workspace-manifests.js";

const scaffold = async (files: Record<string, string>): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "workspace-manifests-"));
    for (const [path, content] of Object.entries(files)) {
        await mkdir(join(dir, path, ".."), { recursive: true });
        await writeFile(join(dir, path), content);
    }
    return dir;
};
const pkg = (name: string): string => JSON.stringify({ name });

test("the packages a pnpm workspace file names, a name two dirs claim staying with the first", async () => {
    const dir = await scaffold({
        "pnpm-workspace.yaml": `packages:\n  - "_libs/*"\n  - "!_libs/private"\n  - "nested/**"\n  - "docs"\n  - "_apps/*"\n  - "missing/*"\n  - "gone"\n`,
        "_libs/ui/package.json": pkg("@shop/ui"),
        "_libs/broken/package.json": "{ not json",
        "_libs/private/package.json": pkg("@shop/private"),
        "_libs/scratch/notes.md": "",
        "nested/deep/pkg/package.json": pkg("@shop/deep"),
        "docs/package.json": pkg("@shop/docs"),
        "_apps/web/package.json": pkg("@shop/ui"),
        "_apps/site/package.json": pkg("@shop/site"),
    });
    expect((await readWorkspaceManifests(dir)).map((entry) => entry.dir)).toEqual(["_libs/ui", "docs", "_apps/site"]);
});

test("a workspace file that is missing, mid-merge or lists nothing names no packages, rather than failing the reader", async () => {
    expect(await readWorkspaceManifests(await scaffold({}))).toEqual([]);
    for (const file of ["packages:\n<<<<<<< HEAD\n  - [\n=======\n", "packages: apps\n", "# nothing\n"]) {
        expect(await readWorkspaceManifests(await scaffold({ "pnpm-workspace.yaml": file }))).toEqual([]);
    }
});
