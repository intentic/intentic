import { join } from "node:path";
import type { TemplateManifest } from "@intentic/scaffold";
import { RUN_TARGETS_FILE } from "@intentic/sandbox-contract/schemas/run-targets";
import { diskTree } from "../disk-tree.testing.js";
import { buildAppSpec, repoApps } from "./app-previews.js";
import { readRunFile, runFileApps, sandboxTargetsAt } from "./run-file.js";

// One .intentic/run.json says what a repository runs and where: a `command` runs in the sandbox, served as one of the
// repository's apps; an `artifact` is carried to a computer; a target may have both.

const repo = (targets: unknown, files: Record<string, string> = {}): Promise<string> =>
    diskTree({ [RUN_TARGETS_FILE]: JSON.stringify({ targets }), ...files });
const MANIFEST: TemplateManifest = { scope: "@shop/", shell: [], shared: [], templates: {} };
const specOf = (dir: string, app: Awaited<ReturnType<typeof runFileApps>>[number]) =>
    buildAppSpec({ repo: "shop", repoDir: dir, pkg: "", app: app.app, preview: app.preview, zone: "z.dev", sandboxId: "abc" });

test("the targets with a command run in the sandbox, as apps run from the repository's root", async () => {
    const dir = await repo([
        { name: "demo", command: "pnpm -C site dev", env: { API_URL: "{previewUrl:api}" } },
        { name: "desktop", artifact: "out/app.exe", device: "rog" },
        { name: "game", command: "cargo run", artifact: "target/game.exe" },
        // A job: it does its work on that computer and ends, so there is nothing to serve.
        { name: "install", command: "python3 install.py", device: "rog" },
    ]);
    const [demo, ...others] = await runFileApps(dir);
    expect(others.map(({ app }) => app)).toEqual(["game"]);
    // No package.json: nothing for pnpm to install first.
    expect(await specOf(dir, demo!)).toMatchObject({ command: "pnpm -C site dev", cwd: dir, env: { API_URL: "https://preview-shop--api-abc.z.dev" } });
});

test("a Node repository installs before its sandbox target runs, and the run file wins a name _apps/ also uses", async () => {
    const dir = await repo([{ name: "web", command: "pnpm dev" }], {
        "package.json": "{}",
        "_apps/web/package.json": JSON.stringify({ name: "@shop/web", scripts: { dev: "vite" } }),
    });
    const declared = await runFileApps(dir);
    const apps = await repoApps(dir, MANIFEST, declared);
    expect(apps.map(({ app }) => app)).toEqual(["web"]);
    expect((await specOf(dir, declared[0]!)).command).toBe("test -d node_modules || pnpm install && pnpm dev");
    expect(apps[0]?.command).toBe("pnpm dev");
});

test("a run file that is broken says what is wrong with it and declares nothing runnable", async () => {
    const named = await repo([{ name: "Demo.v2", command: "pnpm dev" }]);
    expect((await readRunFile(named, "root"))?.error).toContain("lowercase letters, digits and dashes");
    expect((await readRunFile(await repo([{ name: "idle" }]), "root"))?.error).toContain("a target needs a");
    for (const dir of [named, join(named, RUN_TARGETS_FILE), join(named, "absent")]) {
        expect(await sandboxTargetsAt(dir)).toEqual([]);
    }
});
