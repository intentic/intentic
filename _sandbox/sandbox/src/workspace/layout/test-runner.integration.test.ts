import { diskTree } from "../disk-tree.testing.js";
import { testCommandOf, testRunnerOf } from "./test-runner.js";

const SCRIPTED = JSON.stringify({ scripts: { test: "vitest run" } });

test.each([
    // A test script is the runner, ahead of any runner's config beside it; then bun's config, ahead of vitest's.
    [{ "package.json": SCRIPTED, "bunfig.toml": "", "vitest.config.ts": "" }, "script", "pnpm test"],
    [{ "package.json": "{}", "bunfig.toml": "", "vitest.config.ts": "" }, "bun", "bun test"],
    [{ "vitest.config.ts": "" }, "vitest", "pnpm vitest run"],
    [{ "pnpm-workspace.yaml": "catalog:\n  vitest: ^3.0.0\n" }, "vitest", "pnpm vitest run"],
    // Nothing to run tests: a run there is still handed to vitest.
    [{ "package.json": JSON.stringify({ scripts: { build: "tsc" } }) }, undefined, "pnpm vitest run"],
    [{ "pnpm-workspace.yaml": "packages:\n  - apps/*\n" }, undefined, "pnpm vitest run"],
    // A manifest that does not parse names no script, and the config files still decide.
    [{ "package.json": "{ not json" }, undefined, "pnpm vitest run"],
    [{ "package.json": "null", "bunfig.toml": "" }, "bun", "bun test"],
])("a repo holding %p runs its tests by %p", async (files, runner, command) => {
    const dir = await diskTree(files as Record<string, string>);
    expect([await testRunnerOf(dir), await testCommandOf(dir)]).toEqual([runner as Awaited<ReturnType<typeof testRunnerOf>>, command]);
});

test("a manifest that cannot be read is not taken for one without a script", async () => {
    // A directory where the manifest should be: EISDIR, not missing.
    const dir = await diskTree({ "package.json/": "" });
    await expect(testRunnerOf(dir)).rejects.toThrow("EISDIR");
});
