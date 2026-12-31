import type { TemplateManifest } from "@intentic/scaffold";
import { diskTree } from "../disk-tree.testing.js";
import { buildAppSpec, discoverApps } from "./app-previews.js";

// The two port conventions: web reads the daemon-injected PORT, api reads API_PORT via the {port} marker.
const API = { package: "api", dev: "pnpm --filter {pkg} dev", port: 6480, env: { API_PORT: "{port}", WEB_ORIGIN: "{previewUrl:web}" } };
const MANIFEST: TemplateManifest = {
    scope: "@app_/",
    shell: [],
    shared: [],
    templates: { api: { label: "API", description: "", instance: ["_apps/api"], previews: [API] } },
};

test("an app's spec names its real package, routes {port} to the variable it reads, and links its siblings' previews", async () => {
    const at = { repo: "shop", repoDir: "/work/shop", pkg: "@shop/admin-api", app: "admin-api", preview: API };
    const spec = await buildAppSpec({ ...at, zone: "z.dev", sandboxId: "abc123def456" });
    expect(spec.cwd).toBe("/work/shop");
    expect(spec.command).toContain("pnpm --filter @shop/admin-api dev");
    expect(spec.portEnv).toEqual(["API_PORT"]);
    expect(spec.env).toEqual({ WEB_ORIGIN: "https://preview-shop--web-abc123def456.z.dev" });
    // With no zone or sandbox id there is no address to give.
    expect((await buildAppSpec({ ...at, zone: undefined, sandboxId: undefined })).env["WEB_ORIGIN"]).toBe("");
});

// astro dev ignores the daemon-injected PORT and vite 403s an unrecognized preview Host, so a known framework is passed
// both; it is astro, not the vite it is built on. Any other server reads PORT from the env.
test("the apps of a repo are its scaffolded instances and whatever else under _apps/ has a dev script", async () => {
    const repo = await diskTree({
        "_apps/api/package.json": JSON.stringify({ name: "@shop/api" }),
        "_apps/cli/package.json": JSON.stringify({ name: "@shop/cli", scripts: { build: "tsc" } }),
        "_apps/daemon/package.json": JSON.stringify({ name: "@shop/daemon", scripts: { dev: "bun --watch ./src/main.ts" } }),
        "_apps/empty/": "",
        "_apps/site/package.json": JSON.stringify({ name: "@shop/site", scripts: { dev: "astro dev" }, dependencies: { astro: "^6" }, devDependencies: { vite: "^7" } }),
    });
    expect((await discoverApps(repo, MANIFEST)).toSorted((left, right) => left.app.localeCompare(right.app))).toEqual([
        { app: "api", kind: "api", pkg: "@shop/api", preview: API },
        { app: "daemon", kind: undefined, pkg: "@shop/daemon", preview: { dev: "pnpm --filter {pkg} dev" } },
        { app: "site", kind: "astro", pkg: "@shop/site", preview: { dev: `pnpm --filter {pkg} dev --port "$PORT" --host --allowed-hosts` } },
    ]);
});
