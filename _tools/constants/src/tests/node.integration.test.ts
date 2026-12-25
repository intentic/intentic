import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
// @ts-expect-error -- hand-written .mjs with a .d.mts beside it; see node.mjs for why it isn't compiled.
import { packageRoot, repoRoot } from "../node.mjs";

let root: string;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "constants-node-"));
});
afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

test("the roots are found from a URL, a file, a directory or a file not written yet, the nearest manifest being the package's", () => {
    const pkg = join(root, "_group", "thing");
    const file = join(pkg, "src", "mod.js");
    mkdirSync(join(pkg, "src"), { recursive: true });
    for (const path of [join(root, "pnpm-workspace.yaml"), join(root, "package.json"), join(pkg, "package.json"), file]) {
        writeFileSync(path, "{}");
    }
    const inside = [pathToFileURL(file).href, file, join(pkg, "src"), join(pkg, "src", "not-written-yet.ts"), pkg];
    expect(inside.map(repoRoot)).toEqual(inside.map(() => root));
    expect(inside.map(packageRoot)).toEqual(inside.map(() => pkg));
    expect([repoRoot(root), packageRoot(root)]).toEqual([root, root]);
});

test("no marker anywhere above throws rather than guessing", () => {
    expect(() => repoRoot(root)).toThrow("pnpm-workspace.yaml");
});
