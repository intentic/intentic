import { WORKSPACE_ROOT } from "@intentic/constants";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";

import { treeCache, treeCacheModule } from "../../testing/treeCache";

// A real query cache, the tree seeded under the explorer's own key (testing/treeCache.ts), so a reader that drifts from
// that key fails here rather than in every chat.
jest.doMock("../queryPersistence", treeCacheModule);

const { resolveInTree, toWorkspacePath } = await import("./fileRefs");
const { workspaceTreeKeyFor } = await import("./workspaceTreeCache");
const { workspaceTreeKey } = await import("../../models/workspace/tree/workspaceTreeKey");
const { workspaceAgent } = await import("../../app/workspaceScope");

// The explorer's fetch landing for one scope, the shared tree when none is named.
const seed = (tree: { root: string; tree: unknown[] }, agent?: string): void => {
    treeCache.setQueryData(workspaceTreeKeyFor({ agent }), tree);
};

// A tree response holding exactly these files, nested the way the daemon returns them.
const treeOf = (root: string, ...files: string[]): { root: string; tree: unknown[]; hidden: number } => {
    const tree: unknown[] = [];
    for (const file of files) {
        const segments = file.split(`/`);
        let level = tree;
        segments.forEach((name, depth) => {
            const path = segments.slice(0, depth + 1).join(`/`);
            if (depth === segments.length - 1) {
                level.push({ name, path, type: `file` });
                return;
            }
            const dir = (level as { name: string; children: unknown[] }[]).find((entry) => entry.name === name) ?? {
                name,
                path,
                type: `dir`,
                children: [],
            };
            if (!level.includes(dir)) {
                level.push(dir);
            }
            level = dir.children;
        });
    }
    return { root, tree, hidden: 0 };
};

beforeEach(() => {
    treeCache.clear();
    workspaceAgent.value = undefined;
});

it.each([
    // Git's side prefixes: a/b by default, i/w/c/o mnemonicPrefix, 1/2 --no-index.
    ...[`a`, `b`, `i`, `w`, `c`, `o`, `1`, `2`].map((side) => [`${side}/src/foo.ts`, `src/foo.ts`] as const),
    [`src/foo.ts`, `src/foo.ts`],
    // A real one-letter folder, and `./a/`, which is a tool's relative path rather than a diff side.
    [`x/foo.ts`, `x/foo.ts`],
    [`./a/foo.ts`, `a/foo.ts`],
    // Under the root every sandbox has, held or not; outside it, a sibling whose name starts with it included, nothing.
    [`/work/src/foo.ts`, `src/foo.ts`],
    [`/usr/lib/node.js`, undefined],
    [`/workspace/src/foo.ts`, undefined],
] as const)(`toWorkspacePath reads %s as %s, with a tree held or before any loaded`, (written, path) => {
    expect(toWorkspacePath(written)).toBe(path);
    expect(toWorkspacePath(written, { agent: `c-1` })).toBe(path);
    seed(treeOf(WORKSPACE_ROOT));
    expect(toWorkspacePath(written)).toBe(path);
});

it(`maps an isolated turn's worktree path onto the file it mirrors`, () => {
    seed(treeOf(WORKSPACE_ROOT, `_editor/web/src/foo.ts`));
    expect(toWorkspacePath(`/history/worktrees/agent-7/_editor/web/src/foo.ts`)).toBe(`_editor/web/src/foo.ts`);
});

it(`maps a path into the artifacts folder from any copy's root, never onto a file of the code`, () => {
    seed(treeOf(WORKSPACE_ROOT, `repro/a.ts`));
    const path = `${ARTIFACTS_DIR}repro/a.ts`;
    for (const written of [path, `/work/${path}`, `/history/worktrees/agent-7/${path}`]) {
        expect([toWorkspacePath(written), resolveInTree(written)]).toEqual([path, undefined]);
    }
});

// Models name a file by the tail of its path once an area's established; read literally, that opens nothing.
it(`resolves an abbreviated path to the shallowest file it names, a real path always to itself`, () => {
    expect(resolveInTree(`src/foo.ts`)).toBeUndefined();
    // Under the key the explorer itself stores its tree by.
    treeCache.setQueryData(
        workspaceTreeKey(),
        treeOf(
            WORKSPACE_ROOT,
            `src/foo.ts`,
            `_editor/web/src/foo.ts`,
            `_editor/web/test/fixtures/deep/pages/Foo.vue`,
            `_editor/web/src/pages/Foo.vue`,
        ),
    );
    expect(resolveInTree(`src/foo.ts`)).toBe(`src/foo.ts`);
    expect(resolveInTree(`pages/Foo.vue`)).toBe(`_editor/web/src/pages/Foo.vue`);
    expect(resolveInTree(`src/bar.ts`)).toBeUndefined();
});

it(`resolves in the copy it is asked about, the Workspace's own by default, never in another that happens to be held`, () => {
    // The conversation's checkout has a file the shared tree has never had, and the shared tree a same-named one.
    seed(treeOf(WORKSPACE_ROOT, `other/installer/config.toml`));
    seed(treeOf(WORKSPACE_ROOT, `intentic/_hosts/installer/config.toml`), `c-1`);
    const written = `installer/config.toml`;
    expect(resolveInTree(written, { agent: `c-1` })).toBe(`intentic/_hosts/installer/config.toml`);
    expect(resolveInTree(written)).toBe(`other/installer/config.toml`);
    // A copy whose tree was never fetched answers nothing, leaving the daemon to look in the right place.
    expect(resolveInTree(written, { agent: `c-2` })).toBeUndefined();
    workspaceAgent.value = `c-1`;
    expect(resolveInTree(written)).toBe(`intentic/_hosts/installer/config.toml`);
});
