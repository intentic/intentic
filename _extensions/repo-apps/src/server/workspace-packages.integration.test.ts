import { pkg, scaffold, workspaceYaml } from "./scaffold.testing.js";
import { readPackageGraph, readWorkspaceManifests } from "./workspace-packages.js";

const graphOf = async (files: Record<string, string>): ReturnType<typeof readPackageGraph> => {
    const dir = await scaffold(files);
    return readPackageGraph(dir, await readWorkspaceManifests(dir));
};

const LIBS = {
    "pnpm-workspace.yaml": workspaceYaml("_libs/*"),
    "_libs/ui/package.json": pkg("@shop/ui"),
    "_libs/api/package.json": pkg("@shop/api"),
    "_libs/kit/package.json": pkg("@shop/kit"),
};
const mapped = async (map: string): Promise<{ components: unknown; placed: unknown }> => {
    const { packages, components } = await graphOf({ ...LIBS, "docs/architecture/repo.json": map });
    return { components, placed: Object.fromEntries(packages.map(({ name, component }) => [name.replace("@shop/", ""), component])) };
};

test("a repo without pnpm-workspace.yaml has no packages and no edges", async () => {
    expect(await graphOf({})).toEqual({ packages: [], edges: [] });
});

test("packages come from the globs and edges are typed by dependency block", async () => {
    const graph = await graphOf({
        "pnpm-workspace.yaml": workspaceYaml("_apps/*", "_libs/*", "docs"),
        "_apps/web/package.json": pkg("@shop/web", {
            dependencies: { "@shop/ui": "workspace:*", vue: "catalog:" },
            devDependencies: { "@shop/tsconfig": "workspace:*" },
        }),
        "_libs/ui/package.json": pkg("@shop/ui", { peerDependencies: { "@shop/tsconfig": "workspace:*" } }),
        "_libs/tsconfig/package.json": pkg("@shop/tsconfig"),
        // Matched by name, so a pinned version is an edge too.
        "docs/package.json": pkg("@shop/docs", { dependencies: { "@shop/ui": "1.2.3" } }),
    });
    expect(graph).toEqual({
        packages: [
            { name: "@shop/web", dir: "_apps/web", group: "_apps" },
            { name: "@shop/tsconfig", dir: "_libs/tsconfig", group: "_libs" },
            { name: "@shop/ui", dir: "_libs/ui", group: "_libs" },
            { name: "@shop/docs", dir: "docs", group: "docs" },
        ],
        edges: [
            { from: "@shop/web", to: "@shop/ui", type: "prod" },
            { from: "@shop/web", to: "@shop/tsconfig", type: "dev" },
            { from: "@shop/ui", to: "@shop/tsconfig", type: "peer" },
            { from: "@shop/docs", to: "@shop/ui", type: "prod" },
        ],
    });
});

test("negations, ** globs, unparseable and unnamed manifests and a missing parent are skipped, and a name two dirs claim stays with the first", async () => {
    const { packages } = await graphOf({
        "pnpm-workspace.yaml": workspaceYaml("_libs/*", "!_libs/private", "nested/**", "docs", "_apps/*", "missing/*"),
        "_libs/ui/package.json": pkg("@shop/ui"),
        "_libs/broken/package.json": "{ not json",
        "_libs/nameless/package.json": JSON.stringify({ version: "1.0.0" }),
        "_libs/private/package.json": pkg("@shop/private"),
        "_libs/scratch/notes.md": "",
        "nested/deep/pkg/package.json": pkg("@shop/deep"),
        "docs/package.json": pkg("@shop/docs"),
        "_apps/web/package.json": pkg("@shop/ui"),
        "_apps/site/package.json": pkg("@shop/site"),
    });
    expect(packages.map(({ dir }) => dir)).toEqual(["_libs/ui", "docs", "_apps/site"]);
});

test("each package is placed in the first component listing it; a component without a full name, or an accent that is no string, is dropped alone", async () => {
    const components = [
        { id: "front", name: "Storefront", oneLiner: "x", packages: ["_libs/ui/", 7], accent: "2" },
        { id: "loose", packages: ["_libs/api"] },
        { id: "tools", name: "Tools", accent: 3, packages: ["_libs/kit", "_libs/ui"] },
    ];
    expect(await mapped(JSON.stringify({ components }))).toEqual({
        components: [
            { id: "front", name: "Storefront", accent: "2" },
            { id: "tools", name: "Tools" },
        ],
        placed: { ui: "front", api: undefined, kit: "tools" },
    });
});

test("a map with groups places each package in its part's group, and a part in no listed group stands on its own", async () => {
    const groups = [{ id: "screens", name: "Screens", accent: "1" }, { id: "nameless" }];
    const components = [
        { id: "front", name: "Storefront", group: "screens", packages: ["_libs/ui"] },
        { id: "back", name: "Backend", group: "nameless", packages: ["_libs/api"] },
        { id: "tools", name: "Tools", packages: ["_libs/kit"] },
    ];
    expect(await mapped(JSON.stringify({ groups, components }))).toEqual({
        components: [
            { id: "screens", name: "Screens", accent: "1" },
            { id: "back", name: "Backend" },
            { id: "tools", name: "Tools" },
        ],
        placed: { ui: "screens", api: "back", kit: "tools" },
    });
});

test("a map caught mid-write draws the graph by folder", async () => {
    expect((await mapped(`{ "components": [ { "id": "front"`)).components).toBeUndefined();
});
