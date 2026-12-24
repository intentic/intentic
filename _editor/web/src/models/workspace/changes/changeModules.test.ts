import type { WorkspaceModule } from "@intentic/sandbox-contract/schemas/git/git";
import { moduleOf, moduleView } from "./changeModules";

const MODULES: readonly WorkspaceModule[] = [
    { dir: `_editor/web`, name: `@shop/web` },
    { dir: `_editor/web/operator`, name: `@shop/web-operator` },
    { dir: `_editor/ui`, name: `@shop/ui` },
];
const WHOLE: readonly WorkspaceModule[] = [{ dir: ``, name: `@shop/cli` }];

it.each([
    [`_editor/web/src/main.ts`, MODULES, `@shop/web`],
    [`_editor/web/operator/index.html`, MODULES, `@shop/web-operator`],
    [`_editor/webhooks/send.ts`, MODULES, undefined],
    [`ARCHITECTURE.md`, MODULES, undefined],
    [`src/index.ts`, WHOLE, `@shop/cli`],
])(`%s belongs to the longest module dir over whole segments`, (path, modules, name) => {
    expect(moduleOf(path, modules)?.name).toBe(name);
});

// The rule both review lists share. A lone bucket of unclaimed files would repeat the repo's name, so it has no heading.
it.each<[string, string[], readonly WorkspaceModule[], boolean, boolean, [string, string[]][]]>([
    [
        `groups by module in first-appearance order, unclaimed paths under the repo`,
        [`_editor/web/a.ts`, `ARCHITECTURE.md`, `_editor/web/package.json`, `_editor/ui/Row.vue`, `tsconfig.json`],
        MODULES,
        true,
        true,
        [
            [`@shop/web`, [`_editor/web/a.ts`, `_editor/web/package.json`]],
            [`shop`, [`ARCHITECTURE.md`, `tsconfig.json`]],
            [`@shop/ui`, [`_editor/ui/Row.vue`]],
        ],
    ],
    [`heads a lone bucket that is a real package`, [`src/index.ts`], WHOLE, true, true, [[`@shop/cli`, [`src/index.ts`]]]],
    [`leaves a repo with no manifest one unnamed list`, [`src/main.rs`, `docs/design.md`], [], true, false, [[`shop`, [`src/main.rs`, `docs/design.md`]]]],
    [`is the plain path list with grouping off`, [`_editor/web/a.ts`, `b.md`], MODULES, false, false, [[``, [`_editor/web/a.ts`, `b.md`]]]],
])(`%s`, (_, paths, modules, grouped, named, buckets) => {
    const view = moduleView(paths, (path) => path, modules, `shop`, grouped);
    expect(view.named).toBe(named);
    expect(view.buckets.map((bucket) => [bucket.name, bucket.rows])).toEqual(buckets);
});
