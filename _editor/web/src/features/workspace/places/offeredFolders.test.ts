import { STATE_DIR } from "@intentic/constants";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { dir, file } from "../../../testing/treeSurface";
import { offeredFolders } from "./offeredFolders";

// Which folders a new tab of an Intentic OS PC's offers: the pinned, the ones gone to often, then all there are.

const TREE: readonly WorkspaceTreeEntry[] = [
    dir(`notes`, [dir(`notes/2026`, [file(`notes/2026/plan.md`)]), file(`notes/list.md`)]),
    dir(`shop`, [dir(`shop/src`, []), { ...dir(`shop/dist`, []), ignored: true }]),
    file(`readme.md`),
];
const offered = (pinned: readonly string[] = [], recent: readonly string[] = [], tree = TREE) => offeredFolders(tree, { pinned, recent });
const paths = (folders: ReturnType<typeof offered>): string[] => folders.map(({ path }) => path);

it(`lists every folder a person made, those at the root first, and none of the tools'`, () => {
    const tools = [`node_modules`, `.git`, `dist`, STATE_DIR].map((name) => dir(name, [dir(`${name}/deep`, [])]));
    const gone: WorkspaceTreeEntry = { ...dir(`gone`, []), link: { to: `../gone`, state: `broken` } };
    expect(offered([], [], [...TREE, ...tools, gone])).toEqual([`notes`, `shop`, `notes/2026`, `shop/src`].map((path) => ({ path })));
});

it(`has the pinned first, in the order they were pinned, then the ones files are opened out of again and again`, () => {
    const recent = [`shop/a.ts`, `notes/2026/a.md`, `notes/list.md`, `notes/2026/b.md`, `shop/b.ts`, `notes/2026/c.md`, `readme.md`, `other.md`];
    expect(offered([`shop/src`, `shop`], recent)).toEqual([
        { path: `shop/src`, pinned: true },
        { path: `shop`, pinned: true },
        // Three files of it; one of notes, and the root's are of no folder.
        { path: `notes/2026`, often: true },
        { path: `notes` },
    ]);
});

it(`leaves out a pinned one that is gone, and keeps one that may be there unlisted`, () => {
    const tree = [...TREE, { ...dir(`big`), children: undefined }];
    expect(paths(offered([`notes/2025`, `big/part`, `readme.md`], [`gone/a.md`, `gone/b.md`], tree))).toEqual([
        `big/part`,
        `notes`,
        `shop`,
        `big`,
        `notes/2026`,
        `shop/src`,
    ]);
});

it(`offers no more than the app keeps, nor more than four for being used`, () => {
    const many = Array.from({ length: 500 }, (_, nth) => dir(`f${nth}`, []));
    const recent = many.slice(0, 9).flatMap(({ path }) => [`${path}/a`, `${path}/b`]);
    const folders = offered([], recent, many);
    expect([folders.length, folders.filter(({ often }) => often).length]).toEqual([400, 4]);
});
