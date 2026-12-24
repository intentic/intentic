import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { contentMatches, nameMatches } from "./homeResults";

const file = (path: string): WorkspaceTreeEntry => ({ name: path.slice(path.lastIndexOf(`/`) + 1), path, type: `file` });
const dir = (path: string, children?: readonly WorkspaceTreeEntry[]): WorkspaceTreeEntry => ({
    ...file(path),
    type: `dir`,
    ...(children === undefined ? {} : { children }),
});
const places = (results: ReturnType<typeof nameMatches>) => results.map((result) => [result.entry.path, result.where]);

// A `web` repo whose `src` holds two files, and a `docs` the walk left unlisted.
const web = [dir(`web/src`, [file(`web/src/App.tsx`), file(`web/src/checkout.ts`)]), dir(`web/docs`), file(`web/README.md`)];
const docs = [file(`web/docs/checkout.md`)];
const search = (query: string, opened: boolean, shows = (_: WorkspaceTreeEntry): boolean => true) =>
    places(nameMatches(query, `web`, web, (folder) => folder.children ?? (opened && folder.path === `web/docs` ? docs : undefined), shows));

it(`finds names at any depth under the open folder, in a lazy listing only once it was opened, and never behind a hidden folder`, () => {
    expect(search(`CHECK`, true)).toEqual([
        [`web/src/checkout.ts`, `src`],
        [`web/docs/checkout.md`, `docs`],
    ]);
    expect(search(`check`, false)).toEqual([[`web/src/checkout.ts`, `src`]]);
    expect(search(`check`, true, (entry) => entry.path !== `web/src`)).toEqual([[`web/docs/checkout.md`, `docs`]]);
    expect([search(`src`, true), search(`   `, true)]).toEqual([[[`web/src`, ``]], []]);
});

it(`stops a query that matches everything well short of the folder`, () => {
    const many = Array.from({ length: 5000 }, (_, index) => file(`f${index}.ts`));
    expect(nameMatches(`f`, ``, many, () => undefined, () => true).length).toBeLessThan(1000);
});

it(`keeps the content matches under the open folder, drawing an unlisted one from its path`, () => {
    const app = { ...file(`web/src/App.tsx`), size: 3 };
    const paths = [`web/src/App.tsx`, `api/src/server.ts`, `website/a.ts`, `web/notes.txt`];
    const results = contentMatches(paths, `web`, (path) => (path === app.path ? app : undefined));
    expect(results).toEqual([
        { entry: app, where: `src` },
        { entry: file(`web/notes.txt`), where: `` },
    ]);
    expect(contentMatches(paths, ``, () => undefined)).toHaveLength(4);
});
