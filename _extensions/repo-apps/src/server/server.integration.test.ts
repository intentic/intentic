import { type FakeExtension, fakeExtensionApi } from "@intentic/extension-api/testing";
import { graphPath, layersPath } from "../backendRoutes.js";
import { manifest } from "../manifest.js";
import { pkg, plant, workspaceYaml } from "./scaffold.testing.js";
import * as server from "./server.js";

let extension: FakeExtension;
beforeEach(async () => {
    extension = await fakeExtensionApi({ manifest });
    await extension.activate(server);
    await plant(extension.api.workspaceRoot, {
        "shop/pnpm-workspace.yaml": workspaceYaml("apps/*", "libs/*"),
        "shop/apps/web/package.json": pkg("@s/web", { dependencies: { "@s/ui": "workspace:*" } }),
        "shop/apps/web/src/main.ts": `import { button } from "@s/ui";\nimport { a } from "./lib/a.js";\n`,
        "shop/apps/web/src/lib/a.ts": `export const a = 1;\n`,
        "shop/libs/ui/package.json": pkg("@s/ui"),
        "bank/pnpm-workspace.yaml": workspaceYaml("apps/*"),
        "bank/apps/vault/package.json": pkg("@b/vault"),
    });
});
afterEach(async () => {
    await extension.deactivate();
    await extension.dispose();
});

const statusOf = async (...asked: Parameters<FakeExtension["route"]>): Promise<number> => (await extension.route(...asked)).status;

test("it answers a repository's graph and one package's layers from the workspace", async () => {
    expect(await (await extension.route(graphPath("shop"))).json()).toEqual({
        packages: [
            { name: "@s/web", dir: "apps/web", group: "apps" },
            { name: "@s/ui", dir: "libs/ui", group: "libs" },
        ],
        edges: [{ from: "@s/web", to: "@s/ui", type: "prod", usage: "code" }],
    });
    expect(await (await extension.route(layersPath("shop", "@s/web"))).json()).toEqual({
        package: "@s/web",
        root: "apps/web/src",
        units: [
            { id: "(root)", modules: 1 },
            { id: "lib", modules: 1 },
        ],
        edges: [{ from: "(root)", to: "lib", imports: 1, sites: ["main.ts:2"] }],
    });
});

test.each([
    [graphPath("../etc"), 400],
    [graphPath(""), 400],
    [graphPath("ghost"), 404],
    [layersPath("shop", "@s/nope"), 404],
    [`layers?repo=shop`, 400],
    [`graphs?repo=shop`, 404],
])("%s is refused with %i", async (path, status) => {
    expect(await statusOf(path)).toBe(status);
});

// The daemon's area fence, held by the backend through the caller the daemon verified (`api.caller`).
test("a member fenced to areas reads the graph and layers of the repositories inside them, and no other", async () => {
    const fencedTo = (...folders: string[]) =>
        ({ caller: { kind: "person", email: "intern@example.com", tier: "viewer", areas: ["area"], folders } }) as const;
    const shop = fencedTo("shop");
    expect(await statusOf(graphPath("shop"), undefined, shop)).toBe(200);
    expect(await statusOf(layersPath("shop", "@s/web"), undefined, shop)).toBe(200);
    expect(await statusOf(graphPath("bank"), undefined, shop)).toBe(403);
    expect(await statusOf(layersPath("bank", "@b/vault"), undefined, shop)).toBe(403);
    // A repository that is not there answers the same as one outside the areas, so the fence tells nothing of the rest.
    expect(await statusOf(graphPath("ghost"), undefined, shop)).toBe(403);
    // A fence narrower than the repository does not open its whole graph, and areas that hold no folders hold nothing.
    expect(await statusOf(graphPath("shop"), undefined, fencedTo("shop/apps/web"))).toBe(403);
    expect(await statusOf(graphPath("shop"), undefined, fencedTo())).toBe(403);
});

test("a panel reads every repository; a request nobody vouched for reads none", async () => {
    expect(await statusOf(graphPath("bank"), undefined, { caller: { kind: "panel" } })).toBe(200);
    // Past its two-minute window the assertion is no caller at all, and the backend fails closed.
    expect(await statusOf(graphPath("bank"), undefined, { mintedAgoMs: 3 * 60_000 })).toBe(401);
});
