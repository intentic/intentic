import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describeMissingDep, missingDepsFromImage, parsePnpmLock, readCheckoutFreshness } from "./checkout-freshness.js";

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), "checkout-freshness-"));
    roots.push(root);
    return root;
};
afterEach(() => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

const write = async (path: string, content: string, mtimeMs?: number): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, "utf8");
    if (mtimeMs !== undefined) {
        const at = new Date(mtimeMs);
        await utimes(path, at, at);
    }
};

const CHECKOUT_LOCK = `lockfileVersion: '9.0'
importers:
  _sandbox/sandbox:
    dependencies:
      '@intentic/base':
        specifier: workspace:*
        version: link:../../_tools/base
      zod:
        specifier: 4.6.7
        version: 4.6.7
  _tools/base:
    dependencies:
      yaml:
        specifier: 2.9.1
        version: 2.9.1
`;

const IMAGE_LOCK = `lockfileVersion: '9.0'
importers:
  '.':
    dependencies:
      '@intentic/base':
        specifier: workspace:*
        version: '@intentic/base@file:../../_tools/base'
      zod:
        specifier: 4.6.7
        version: 4.6.7
snapshots:
  '@intentic/base@file:../../_tools/base':
    dependencies:
      yaml: 2.9.1
`;

// Builds a matched container + checkout tree where everything is current as of `bootedAt`.
const fixture = async (bootedAt: number) => {
    const root = await tempRoot();
    const sandboxRoot = join(root, "opt-sandbox");
    const checkoutDir = join(root, "dev-checkout");
    const localBinDir = join(root, "usr-local-bin");
    const before = bootedAt - 60_000;
    const distTime = bootedAt - 30_000;

    // Baked image files beside the checkout copies.
    for (const [rel, body] of [
        ["Dockerfile", "FROM node:24\n"],
        ["docker-entrypoint.sh", "#!/bin/sh\n"],
        ["image-packs/pi.Dockerfile", "RUN npm i -g pi\n"],
        ["bin/agents", "#!/bin/sh\n"],
        ["bin/heavy-shims/pnpm", "#!/bin/sh\n"],
        ["seed-skills/intentic/SKILL.md", "# intentic\n"],
        ["claude-policy/managed-settings.json", "{}\n"],
    ] as const) {
        await write(join(sandboxRoot, rel), body, before);
        await write(join(checkoutDir, "_sandbox/sandbox", rel), body, before);
    }
    // Mirrors the symlinks baked under bin/heavy-shims/ (bun -> pnpm).
    await symlink("pnpm", join(sandboxRoot, "bin/heavy-shims/bun"));
    await symlink("pnpm", join(checkoutDir, "_sandbox/sandbox/bin/heavy-shims/bun"));
    await write(join(localBinDir, "agent-output-filter"), "#!/usr/bin/env node\n", before);
    await write(join(checkoutDir, "_sandbox/output-cleaners/src/agent-output-filter.mjs"), "#!/usr/bin/env node\n", before);

    // Lockfiles and workspace manifests.
    await write(join(sandboxRoot, "pnpm-lock.yaml"), IMAGE_LOCK, before);
    await write(join(checkoutDir, "pnpm-lock.yaml"), CHECKOUT_LOCK, before);
    await write(
        join(checkoutDir, "_sandbox/sandbox/package.json"),
        JSON.stringify({ name: "@intentic/sandbox", dependencies: { "@intentic/base": "workspace:*", zod: "4.6.7" } }),
        before,
    );
    await write(
        join(checkoutDir, "_tools/base/package.json"),
        JSON.stringify({ name: "@intentic/base", dependencies: { yaml: "2.9.1" } }),
        before,
    );

    // Sources and compiled dists (dist slightly newer than source, both older than boot).
    await write(join(checkoutDir, "_sandbox/sandbox/src/main.ts"), "export const x = 1;\n", before);
    await write(join(sandboxRoot, "dist/main.js"), "export const x = 1;\n", distTime);
    await write(join(checkoutDir, "_tools/base/src/index.ts"), "export const y = 1;\n", before);
    await write(join(sandboxRoot, "node_modules/@intentic/base/dist/index.js"), "export const y = 1;\n", distTime);

    // netd source and binary.
    await write(join(checkoutDir, "_sandbox/netd/crates/netd/src/main.blood"), "fn main() {}\n", before);
    await write(join(sandboxRoot, "netd/intentic-netd"), "ELF", distTime);

    // Git HEAD.
    await write(join(checkoutDir, ".git/HEAD"), "ref: refs/heads/main\n");
    await write(join(checkoutDir, ".git/refs/heads/main"), "05ed31dacfb8a90c1234567890abcdef12345678\n");

    const check = (devMounts = true) => readCheckoutFreshness({ sandboxRoot, checkoutDir, localBinDir, bootedAtMs: bootedAt, devMounts });

    return { sandboxRoot, checkoutDir, check };
};

test("reports nothing when no checkout is mounted", async () => {
    const root = await tempRoot();
    expect(await readCheckoutFreshness({ sandboxRoot: root, checkoutDir: join(root, "missing") })).toBeUndefined();
});

test("a checkout matching the daemon and image is current, and stays so when only its tests are edited", async () => {
    const boot = Date.now() - 10_000;
    const { checkoutDir, check } = await fixture(boot);
    const current = { state: "current" as const, changes: [], devMounts: true, head: "05ed31da" };
    expect(await check()).toEqual(current);
    await write(join(checkoutDir, "_sandbox/sandbox/src/main.test.ts"), "test('ok', () => {});\n", boot + 5_000);
    await write(join(checkoutDir, "_sandbox/netd/crates/netd/src/main_tests.blood"), "fn t() {}\n", boot + 5_000);
    expect(await check()).toEqual(current);
});

test("reports restart when daemon source, compiled dist, workspace dep, or netd moved past boot", async () => {
    const boot = Date.now() - 10_000;
    const { sandboxRoot, checkoutDir, check } = await fixture(boot);

    // Source edited after compile -> restart ("source").
    await write(join(checkoutDir, "_sandbox/sandbox/src/main.ts"), "export const x = 2;\n", boot + 1_000);
    expect(await check()).toEqual({ state: "restart", changes: ["source"], devMounts: true, head: "05ed31da" });

    // Compiled into mounted dist after boot -> restart ("dist"), no longer uncompiled "source".
    await write(join(sandboxRoot, "dist/main.js"), "export const x = 2;\n", boot + 2_000);
    expect(await check()).toEqual({ state: "restart", changes: ["dist"], devMounts: true, head: "05ed31da" });

    // Workspace dependency source edited without recompiling its dist -> adds "source".
    await write(join(checkoutDir, "_tools/base/src/index.ts"), "export const y = 2;\n", boot + 3_000);
    expect(await check()).toEqual({ state: "restart", changes: ["source", "dist"], devMounts: true, head: "05ed31da" });

    // netd rebuilt after boot -> adds "netd".
    await write(join(sandboxRoot, "netd/intentic-netd"), "ELF2", boot + 4_000);
    expect(await check()).toEqual({ state: "restart", changes: ["source", "dist", "netd"], devMounts: true, head: "05ed31da" });
});

test("promotes a code change to rebuild with no-dev-mounts when dist is not bind-mounted", async () => {
    const boot = Date.now() - 10_000;
    const { checkoutDir, check } = await fixture(boot);
    await write(join(checkoutDir, "_sandbox/sandbox/src/main.ts"), "export const x = 2;\n", boot + 1_000);
    expect(await check(false)).toEqual({
        state: "rebuild",
        changes: ["no-dev-mounts", "source"],
        devMounts: false,
        head: "05ed31da",
    });
});

test("reports rebuild when image-only files or daemon third-party dependencies drift", async () => {
    const boot = Date.now() - 10_000;
    const { checkoutDir, check } = await fixture(boot);

    await write(join(checkoutDir, "_sandbox/sandbox/Dockerfile"), "FROM node:24\nRUN true\n");
    await write(join(checkoutDir, "_sandbox/output-cleaners/src/agent-output-filter.mjs"), "#!/usr/bin/env node\n// changed\n");
    await write(join(checkoutDir, "_sandbox/sandbox/seed-skills/intentic/SKILL.md"), "# intentic v2\n");
    await write(join(checkoutDir, "_sandbox/sandbox/claude-policy/managed-settings.json"), '{"x":1}\n');
    await write(
        join(checkoutDir, "pnpm-lock.yaml"),
        `${CHECKOUT_LOCK.replace("version: 4.6.7", "version: 4.6.8")}      mediaplex:\n        specifier: 1.0.0\n        version: 1.0.0\n`,
    );

    expect(await check()).toEqual({
        state: "rebuild",
        changes: ["dockerfile", "dependencies", "bins", "skills", "policy"],
        missingDeps: ["mediaplex 1.0.0", "zod 4.6.7 → 4.6.8"],
        devMounts: true,
        head: "05ed31da",
    });
});

test("missingDepsFromImage ignores unrelated packages outside the daemon closure and strips peer suffixes", () => {
    const checkout = parsePnpmLock(`
lockfileVersion: '9.0'
packageManagerDependencies:
  pnpm: 12.0.0
---
lockfileVersion: '9.0'
importers:
  _sandbox/sandbox:
    dependencies:
      zod:
        specifier: 4.6.7
        version: 4.6.7(typescript@6.0.0)
  _editor/web:
    dependencies:
      vue:
        specifier: 3.5.0
        version: 3.5.0
`);
    const image = parsePnpmLock(IMAGE_LOCK);
    expect(missingDepsFromImage(checkout, image).map(describeMissingDep)).toEqual([]);
});

test("missingDepsFromImage names a patched package beneath the daemon's own that the image holds unpatched or patched otherwise", () => {
    const lock = (importer: string, patch: string) =>
        parsePnpmLock(`
lockfileVersion: '9.0'
importers:
  ${importer}:
    dependencies:
      '@playwright/mcp':
        specifier: 1.0.0
        version: 1.0.0(zod@4.6.7)
snapshots:
  '@playwright/mcp@1.0.0(zod@4.6.7)':
    dependencies:
      playwright-core: 1.64.0${patch}
  playwright-core@1.64.0${patch}: {}
`);
    const missing = (inCheckout: string, inImage: string) =>
        missingDepsFromImage(lock("_sandbox/sandbox", inCheckout), lock("'.'", inImage)).map(describeMissingDep);
    expect(missing("(patch_hash=ab12)", "")).toEqual(["playwright-core 1.64.0 (patched)"]);
    expect(missing("(patch_hash=ab12)", "(patch_hash=cd34)")).toEqual(["playwright-core 1.64.0 (patched)"]);
    expect(missing("(patch_hash=ab12)", "(patch_hash=ab12)")).toEqual([]);
    expect(missing("", "")).toEqual([]);
});
