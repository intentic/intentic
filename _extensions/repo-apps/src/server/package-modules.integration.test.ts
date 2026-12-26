import { placer, readPackageModules } from "./package-modules.js";
import { pkg, scaffold, workspaceYaml } from "./scaffold.testing.js";
import { readWorkspaceManifests } from "./workspace-packages.js";

const LAYERS = {
    shelves: ["features"],
    surface: ["*.routes.ts"],
    layers: [
        { name: "base", about: "what all stand on", units: ["lib"] },
        { name: "features", units: ["features", "lib/late"] },
    ],
};

test.each([
    ["lib/a.ts", "lib", 0],
    ["lib/late/b.ts", "lib/late", 1],
    ["features/chat/x.ts", "features/chat", 1],
    ["features/index.ts", "features", 1],
    ["features/chat/chat.routes.ts", "(surface)", undefined],
    ["main.ts", "(root)", undefined],
    ["other/y.ts", "other", undefined],
])("%s is placed in unit %s", (path, unit, layer) => {
    expect(placer(LAYERS)(path)).toEqual({ unit, layer, surface: unit === "(surface)" });
});

test("readPackageModules counts value imports between units, with their sites, and leaves out types, tests and its own unit", async () => {
    const dir = await scaffold({
        "pnpm-workspace.yaml": workspaceYaml("apps/*"),
        "apps/web/package.json": pkg("@s/web"),
        "apps/web/layers.json": JSON.stringify(LAYERS),
        "apps/web/src/main.ts": `import { a } from "./lib/a.js";\nimport { c } from "./features/chat/c.js";\n`,
        "apps/web/src/lib/a.ts": `import { b } from "./b.js";\nimport { c } from "../features/chat/c.js";\nimport type { D } from "../features/docs/d.js";\n`,
        "apps/web/src/lib/b.ts": `export const b = 1;\n`,
        "apps/web/src/lib/a.test.ts": `import { c } from "../features/docs/d.js";\n`,
        "apps/web/src/features/chat/c.ts": `import { a } from "../../lib/a";\nimport { d } from "../docs";\n`,
        "apps/web/src/features/docs/index.ts": `export const d = 1;\n`,
        "apps/web/src/features/docs/d.ts": `export type D = 1;\n`,
    });
    expect(await readPackageModules(dir, await readWorkspaceManifests(dir), "@s/web")).toEqual({
        package: "@s/web",
        root: "apps/web/src",
        layers: [{ name: "base", about: "what all stand on" }, { name: "features" }],
        units: [
            { id: "(root)", modules: 1 },
            { id: "features/chat", modules: 1, layer: 1 },
            { id: "features/docs", modules: 2, layer: 1 },
            { id: "lib", modules: 2, layer: 0 },
        ],
        edges: [
            { from: "(root)", to: "features/chat", imports: 1, sites: ["main.ts:2"] },
            { from: "(root)", to: "lib", imports: 1, sites: ["main.ts:1"] },
            { from: "features/chat", to: "features/docs", imports: 1, sites: ["features/chat/c.ts:2"] },
            { from: "features/chat", to: "lib", imports: 1, sites: ["features/chat/c.ts:1"] },
            { from: "lib", to: "features/chat", imports: 1, sites: ["lib/a.ts:2"] },
        ],
    });
});

test("a layers.json that does not match its shape is reported, and the units are still read", async () => {
    const dir = await scaffold({
        "pnpm-workspace.yaml": workspaceYaml("apps/*"),
        "apps/web/package.json": pkg("@s/web"),
        "apps/web/layers.json": JSON.stringify({ layers: [{ units: ["lib"] }] }),
        "apps/web/src/lib/a.ts": `export const a = 1;\n`,
    });
    const modules = await readPackageModules(dir, await readWorkspaceManifests(dir), "@s/web");
    expect(modules?.invalid).toContain("layers.0.name");
    expect(modules?.units).toEqual([{ id: "lib", modules: 1 }]);
});
