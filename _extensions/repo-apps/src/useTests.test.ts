import { type TreeEntry, testProjects } from "./useTests";

const file = (path: string): TreeEntry => ({ name: path.split(`/`).at(-1) ?? path, path, type: `file` });
const dir = (path: string, children: TreeEntry[]): TreeEntry => ({
    name: path.split(`/`).at(-1) ?? path,
    path,
    type: `dir`,
    children,
});

// Repos mirroring the real shapes: a vitest config package, a bun config package, a config-less package whose tests
// sit in src/, a package with neither, root-level evidence above any nested package.json, and a repo nested one level down
// (its id carries a slash).
const tree: TreeEntry[] = [
    dir(`mono`, [
        file(`mono/package.json`),
        dir(`mono/_libs`, [
            dir(`mono/_libs/engine`, [file(`mono/_libs/engine/package.json`), file(`mono/_libs/engine/vitest.config.ts`)]),
            dir(`mono/_libs/sandbox`, [
                file(`mono/_libs/sandbox/package.json`),
                dir(`mono/_libs/sandbox/src`, [file(`mono/_libs/sandbox/src/panels.test.ts`)]),
            ]),
            dir(`mono/_libs/ui`, [file(`mono/_libs/ui/package.json`)]),
            dir(`mono/_libs/runner`, [file(`mono/_libs/runner/package.json`), file(`mono/_libs/runner/bunfig.toml`)]),
        ]),
    ]),
    dir(`plain`, [file(`plain/package.json`), file(`plain/vitest.config.ts`)]),
    dir(`clients`, [dir(`clients/foo`, [file(`clients/foo/package.json`), file(`clients/foo/vitest.config.ts`)])]),
];

it.each([
    [`the nearest package.json dir of each test file or config`, `mono`, [`mono/_libs/engine`, `mono/_libs/runner`, `mono/_libs/sandbox`]],
    [`the root when its evidence is there`, `plain`, [`plain`]],
    [`a nested repository's own root`, `clients/foo`, [`clients/foo`]],
    [`nothing for a repository the tree does not hold`, `missing`, []],
])(`testProjects lists %s`, (_, repo, projects) => {
    expect(testProjects(tree, repo)).toEqual(projects);
});
