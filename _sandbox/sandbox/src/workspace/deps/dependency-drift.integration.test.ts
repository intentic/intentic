import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modulesNear, outdatedDependencies, unresolvedDependencies, unresolvedSummary } from "./dependency-drift.js";

const project = async (): Promise<string> => mkdtemp(join(tmpdir(), "drift-"));

const write = async (root: string, path: string, content = "{}"): Promise<void> => {
    const full = join(root, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content);
};

// An installed package is a directory with a manifest, produced by either node_modules layout (pnpm symlinks it in, npm
// copies it).
const installed = (root: string, dir: string, name: string): Promise<void> => write(root, join(dir, "node_modules", name, "package.json"));

const MONOREPO = { "package.json": `{"name":"root"}`, "pnpm-workspace.yaml": `packages:\n  - "packages/*"\n` };

// [what, the manifests, what is installed as [dir, name], what is missing]
test.each<[string, Record<string, string>, [string, string][], Awaited<ReturnType<typeof unresolvedDependencies>>]>([
    [
        "a declared name nothing installed, a dev one like any other",
        { "package.json": `{"dependencies":{"left-pad":"1","right-pad":"1"},"devDependencies":{"vitest":"4"}}` },
        [["", "left-pad"]],
        [{ dir: "", names: ["right-pad", "vitest"] }],
    ],
    ["never an optional or a peer one", { "package.json": `{"optionalDependencies":{"fsevents":"*"},"peerDependencies":{"vue":"3"}}` }, [], []],
    [
        "a member's, resolved from its own tree or hoisted to the install root, and one with no tree at all",
        {
            ...MONOREPO,
            "packages/web/package.json": `{"name":"web","dependencies":{"vue":"3","zod":"4"}}`,
            "packages/fresh/package.json": `{"name":"fresh","dependencies":{"hono":"4","zod":"4"}}`,
        },
        [["packages/web", "vue"], ["", "zod"]],
        [{ dir: "packages/fresh", names: ["hono"] }],
    ],
    [
        "nothing resolved by a tree in between, which is not this project's install",
        { ...MONOREPO, "packages/web/package.json": `{"name":"web","dependencies":{"vue":"3"}}` },
        [["packages", "vue"]],
        [{ dir: "packages/web", names: ["vue"] }],
    ],
    ["nothing for a manifest that does not parse", { "package.json": "not json" }, [], []],
])("the unresolved dependencies are %s", async (_what, manifests, trees, missing) => {
    const root = await project();
    for (const [path, content] of Object.entries(manifests)) {
        await write(root, path, content);
    }
    for (const [dir, name] of trees) {
        await installed(root, dir, name);
    }
    expect(await unresolvedDependencies(root)).toEqual(missing);
});

// An empty node_modules on the path is a turn's isolation overlay, not an install: read as one, it made a fully
// installed package look like it was missing everything.
test("modulesNear separates a tree that was never installed, an empty mount point included, from one that is merely behind", async () => {
    const root = await project();
    await write(root, "package.json", `{"name":"app","dependencies":{"vue":"^3"}}`);
    await write(root, "src/main.ts", "");
    expect(await modulesNear(join(root, "src/main.ts"))).toEqual({ kind: "absent" });
    await mkdir(join(root, "node_modules"), { recursive: true });
    expect(await modulesNear(join(root, "src/main.ts"))).toEqual({ kind: "absent" });
    await installed(root, "", "vue");
    expect(await modulesNear(join(root, "src/main.ts"))).toEqual({ kind: "installed", missing: [] });
});

test("modulesNear answers for the package that OWNS the file, not the install root above it", async () => {
    const root = await project();
    await write(root, "package.json", `{"name":"root","dependencies":{"turbo":"^2"}}`);
    await installed(root, "", "turbo");
    await write(root, "packages/web/package.json", `{"name":"web","dependencies":{"vue":"^3"}}`);
    await write(root, "packages/web/src/main.ts", "");
    expect(await modulesNear(join(root, "packages/web/src/main.ts"))).toEqual({ kind: "installed", missing: ["vue"] });
    await installed(root, "packages/web", "vue");
    expect(await modulesNear(join(root, "packages/web/src/main.ts"))).toEqual({ kind: "installed", missing: [] });
});

test("the summary counts distinct names, and shows only the first few", () => {
    expect(unresolvedSummary([{ dir: "x", names: ["a", "b", "c"] }, { dir: "y", names: ["c", "d", "e", "f"] }])).toBe("a, b, c, d and 2 more");
});

const installedAt = (root: string, dir: string, name: string, version: string): Promise<void> =>
    write(root, join(dir, "node_modules", name, "package.json"), JSON.stringify({ name, version }));

// Two documents, as pnpm writes them: its own config document first, the project's importers after the separator.
const LOCKFILE = `lockfileVersion: '9.0'

importers:

  .:
    configDependencies: {}

---
lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      bun:
        specifier: 1.4.0-canary.20260903.1
        version: 1.4.0-canary.20260903.1

  packages/api:
    dependencies:
      '@openai/codex-sdk':
        specifier: 'catalog:'
        version: 0.156.1
      shared:
        specifier: workspace:*
        version: link:../shared
      zod-client:
        specifier: 'catalog:'
        version: 1.3.0(zod@4.5.4)

packages:

  '@openai/codex-sdk@0.156.1':
    resolution: {integrity: sha512-x}
`;

// The bump this exists for: a catalog moves a version, every name still resolves, and the tree keeps the old one.
test("a direct dependency installed at another version than the lockfile resolves is outdated", async () => {
    const root = await project();
    await write(root, "pnpm-lock.yaml", LOCKFILE);
    await installedAt(root, "", "bun", "1.4.0-canary.20260903.1");
    await installedAt(root, "packages/api", "@openai/codex-sdk", "0.155.1");
    await installedAt(root, "packages/api", "zod-client", "1.3.0");
    expect(await outdatedDependencies(root)).toEqual([{ dir: "packages/api", name: "@openai/codex-sdk", installed: "0.155.1", locked: "0.156.1" }]);
});

// A peer suffix, a build stamp only the installed manifest carries, and a workspace link are all agreement.
test("peer suffixes, build metadata and workspace links are not read as a version mismatch", async () => {
    const root = await project();
    await write(root, "pnpm-lock.yaml", LOCKFILE);
    await installedAt(root, "", "bun", "1.4.0-canary.20260903.1+e0a2b82");
    await installedAt(root, "packages/api", "@openai/codex-sdk", "0.156.1");
    await installedAt(root, "packages/api", "zod-client", "1.3.0");
    await installedAt(root, "packages/api", "shared", "0.0.0");
    expect(await outdatedDependencies(root)).toEqual([]);
});

test("no lockfile, one mid-merge, or one naming what is not installed makes no version claim", async () => {
    const bare = await project();
    await write(bare, "pnpm-lock.yaml", LOCKFILE);
    expect(await outdatedDependencies(bare)).toEqual([]);
    const root = await project();
    await installedAt(root, "", "bun", "0.0.1");
    expect(await outdatedDependencies(root)).toEqual([]);
    await write(root, "pnpm-lock.yaml", "importers:\n<<<<<<< HEAD\n  .: [\n");
    expect(await outdatedDependencies(root)).toEqual([]);
});

// A same-size rewrite with the same timestamp still invalidates the parsed lockfile cache.
test("a lockfile rewritten after a read is read again", async () => {
    const root = await project();
    const timestamp = new Date("2026-01-01T00:00:00Z");
    await write(root, "pnpm-lock.yaml", LOCKFILE);
    await utimes(join(root, "pnpm-lock.yaml"), timestamp, timestamp);
    await installedAt(root, "packages/api", "@openai/codex-sdk", "0.156.1");
    expect(await outdatedDependencies(root)).toEqual([]);
    await write(root, "pnpm-lock.yaml", LOCKFILE.replaceAll("0.156.1", "0.157.0"));
    await utimes(join(root, "pnpm-lock.yaml"), timestamp, timestamp);
    expect(await outdatedDependencies(root)).toEqual([{ dir: "packages/api", name: "@openai/codex-sdk", installed: "0.156.1", locked: "0.157.0" }]);
});
