import { utimes } from "node:fs/promises";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { diskTree } from "../disk-tree.testing.js";
import { listWorkspaceChildren, walkWorkspaceTree } from "./workspace-tree.js";

const flat = (entries: readonly WorkspaceTreeEntry[]): WorkspaceTreeEntry[] =>
    entries.flatMap((entry) => [entry, ...flat(entry.children ?? [])]);
const paths = (entries: readonly WorkspaceTreeEntry[]): string[] => flat(entries).map((entry) => entry.path).toSorted();
const ignoredIn = (entries: readonly WorkspaceTreeEntry[]): string[] =>
    flat(entries).filter((entry) => entry.ignored === true).map((entry) => entry.path).toSorted();
const files = (dir: string, count: number): Record<string, string> =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`${dir}file-${index}.txt`, "x"]));

test("the walk lists everything, and shows what is ignored without opening it", async () => {
    const root = await diskTree({
        "repo/.gitignore": "out/\n*.log\n",
        "repo/src/app.ts": "ok",
        "repo/out/bundle.js": "gen",
        "repo/debug.log": "noise",
        "repo/.env": "SECRET=1",
        "repo/.git/config": "[core]",
        "repo/node_modules/dep/index.js": "x",
        // An agent's worktrees are a second copy of the repo; the config beside them is ordinary.
        "repo/.claude/worktrees/fix/api.ts": "x",
        "repo/.claude/skills/SKILL.md": "# skill",
    });
    const { tree, hidden } = await walkWorkspaceTree(root);
    expect(hidden).toBe(0);
    const ignored = ["repo/.claude/worktrees", "repo/.git", "repo/debug.log", "repo/node_modules", "repo/out"];
    expect(ignoredIn(tree)).toEqual(ignored);
    expect(paths(tree)).toEqual(
        [...ignored, "repo", "repo/.claude", "repo/.claude/skills", "repo/.claude/skills/SKILL.md", "repo/.env", "repo/.gitignore", "repo/src", "repo/src/app.ts"].toSorted(),
    );
});

test("the walk lists the daemon's own state entries but never what is inside them", async () => {
    // isControlPlanePath refuses every path under these; the explorer draws one locked row and stops.
    const root = await diskTree({
        [`${STATE_DIR}/local/browser/Default/Cookies`]: "sqlite",
        [`${STATE_DIR}/secrets/auth/codex/auth.json`]: "{}",
        [`${STATE_DIR}/config/capabilities.json`]: "{}",
        [`${STATE_DIR}/config/approvals/post-1.json`]: "{}",
    });
    const state = (await walkWorkspaceTree(root)).tree;
    expect(paths(state)).toEqual(
        ["", "/config", "/config/approvals", "/config/approvals/post-1.json", "/config/capabilities.json", "/local", "/local/browser", "/secrets", "/secrets/auth"].map((path) => `${STATE_DIR}${path}`),
    );
    expect(await listWorkspaceChildren(root, `${STATE_DIR}/secrets/auth`)).toEqual({ entries: [], hidden: 0 });
});

test("one folder's listing grades what the walk never reached, and everything under an ignored folder is ignored", async () => {
    const root = await diskTree({ "repo/.gitignore": "out/\n", "repo/src/": "", "repo/node_modules/": "", "repo/out/lib/deep.js": "gen", "repo/out/bundle.js": "gen" });
    expect(ignoredIn((await listWorkspaceChildren(root, "repo")).entries)).toEqual(["repo/node_modules", "repo/out"]);
    const { entries } = await listWorkspaceChildren(root, "repo/out");
    expect(entries.map(({ path, ignored, children }) => [path, ignored, children])).toEqual([
        ["repo/out/lib", true, undefined],
        ["repo/out/bundle.js", true, undefined],
    ]);
    expect((await listWorkspaceChildren(root, "../etc")).entries).toEqual([]);
    // Several levels come back as one flat listing.
    expect((await listWorkspaceChildren(root, "repo", { depth: 2 })).entries.map((entry) => entry.path)).toContain("repo/out/bundle.js");
});

test("a budget cuts whole folders, shallowest kept, and counts only what it cut out of a listing it gave", async () => {
    const wide = await diskTree(files("", 5));
    expect(await walkWorkspaceTree(wide, { maxEntries: 2 })).toMatchObject({ hidden: 3, tree: { length: 2 } });
    const listed = await listWorkspaceChildren(await diskTree(files("wide/", 5)), "wide", { maxEntries: 2 });
    expect(listed).toMatchObject({ hidden: 3, entries: { length: 2 } });

    // `aaa` does not fit, so it is left unopened rather than half listed, and the small folder after it still opens.
    const root = await diskTree({ ...files("aaa/", 20), "zzz/kept.txt": "x" });
    const { tree, hidden } = await walkWorkspaceTree(root, { maxEntries: 6 });
    expect(hidden).toBe(0);
    expect(tree.map(({ name, children }) => [name, children?.map((entry) => entry.name)])).toEqual([["aaa", undefined], ["zzz", ["kept.txt"]]]);
    expect((await listWorkspaceChildren(root, "aaa")).entries).toHaveLength(20);
});

test("a link is listed as what it points at, with its own text, and never followed out of the workspace or round a loop", async () => {
    const elsewhere = await diskTree({ "token.json": "secret" });
    const root = await diskTree({
        "real/nested/b.ts": "b",
        "links/to-dir": { link: "../real" },
        "links/to-file": { link: "../real/nested/b.ts" },
        "links/broken": { link: "./gone" },
        "links/escape": { link: elsewhere },
        "real/nested/up": { link: "../.." },
        "node_modules/linked": { link: "../real" },
    });
    const { tree, hidden } = await walkWorkspaceTree(root);
    expect(hidden).toBe(0);
    const links = tree.find((entry) => entry.name === "links")?.children ?? [];
    // A link to a folder sorts with the folders.
    expect(links.slice(0, 2).map((entry) => entry.name).toSorted()).toEqual(["escape", "to-dir"]);
    expect(Object.fromEntries(links.map(({ name, type, link }) => [name, [type, link]]))).toEqual({
        "to-dir": ["dir", { to: "../real" }],
        "to-file": ["file", { to: "../real/nested/b.ts" }],
        broken: ["file", { to: "./gone", state: "broken" }],
        escape: ["dir", { to: elsewhere, state: "outside" }],
    });
    expect(paths(tree)).toContain("links/to-dir/nested/b.ts");
    expect(paths(tree)).not.toContain("links/escape/token.json");
    expect(paths(tree)).not.toContain("real/nested/up/real");
    expect(await listWorkspaceChildren(root, "links/escape")).toEqual({ entries: [], hidden: 0 });
    // Under a folder the walk does not open, the lazy listing follows them the same way.
    expect((await listWorkspaceChildren(root, "node_modules")).entries).toMatchObject([{ name: "linked", type: "dir", link: { to: "../real" } }]);
    expect((await listWorkspaceChildren(root, "node_modules/linked/nested")).entries.map((entry) => entry.name)).toContain("b.ts");
});

// The folder page's date grouping reads it (the web's homeOrder.ts); a plain folder is listed from its dirent alone.
test("a file carries when it last changed, in the walk and in one folder's listing alike", async () => {
    const root = await diskTree({ "docs/a.md": "a" });
    const changed = new Date("2026-03-04T05:06:07Z");
    await utimes(join(root, "docs/a.md"), changed, changed);
    const { tree } = await walkWorkspaceTree(root);
    expect(tree[0]?.mtime).toBeUndefined();
    expect(tree[0]?.children?.[0]?.mtime).toBe(changed.getTime());
    expect((await listWorkspaceChildren(root, "docs")).entries[0]?.mtime).toBe(changed.getTime());
});
