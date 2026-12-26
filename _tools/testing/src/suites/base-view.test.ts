import { mountsInside, planView } from "./base-view.js";

const MOUNTS = ["_sandbox/daemon/node_modules", "_shared/contract/dist"];
const standing = (): boolean => true;

test("a changed file is laid in the highest folder that holds no mount, and one beside a package's mounts by itself", () => {
    const plan = planView(
        {
            modified: ["_sandbox/daemon/src/a/b.ts", "_sandbox/daemon/package.json", "docs/guide/x.md"],
            added: ["_sandbox/daemon/src/new.ts", "_sandbox/daemon/notes.md"],
            removed: ["_sandbox/daemon/bin/old.mjs"],
        },
        MOUNTS,
        standing,
    );
    expect([...plan.layers]).toEqual([
        ["_sandbox/daemon/src", { hidden: ["_sandbox/daemon/src/new.ts"] }],
        ["docs", { hidden: [] }],
        ["_sandbox/daemon/bin", { hidden: [] }],
    ]);
    expect(plan.files).toEqual(["_sandbox/daemon/package.json"]);
    expect(plan.missing).toEqual([]);
});

test("a checkout with nothing mounted in it takes one layer over the whole of it", () => {
    const plan = planView({ modified: ["a/x.ts", "package.json"], added: ["b/y.ts"], removed: ["c/z.ts"] }, [], standing);
    expect([...plan.layers]).toEqual([["", { hidden: ["b/y.ts"] }]]);
    expect({ files: plan.files, missing: plan.missing }).toEqual({ files: [], missing: [] });
});

test("a removed file with nowhere to be laid is named, so nobody reads the view as the base", () => {
    const gone = planView({ modified: [], added: [], removed: ["_sandbox/daemon/bunfig.toml", "_sandbox/daemon/old/a.ts"] }, MOUNTS, (path) => path !== "_sandbox/daemon/old");
    expect(gone.missing).toEqual(["_sandbox/daemon/bunfig.toml", "_sandbox/daemon/old/a.ts"]);
});

test("the mounts inside a folder are read off the table as paths in it, its own mount and its neighbours' aside", () => {
    const table = ["/work", "/work/repo", "/work/repo/pkg/node_modules", "/work/repo/with\\040space/dist", "/work/repository/dist"]
        .map((at, index) => `${String(index)} 1 0:1 / ${at} rw,relatime - overlay x rw`)
        .join("\n");
    expect(mountsInside("/work/repo", table)).toEqual(["pkg/node_modules", "with space/dist"]);
});
