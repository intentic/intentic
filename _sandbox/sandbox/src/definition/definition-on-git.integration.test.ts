import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import type { Services } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { commitOnly } from "../git/changes/changes-index.js";
import type { RefListener } from "../git/remote/ref-watch.js";
import { services } from "../harness/route-services.testing.js";
import { workspacePaths } from "../workspace/workspace.js";
import { parseDefinitionToml } from "./definition.js";
import { definitionOnGit, startDefinitionOnGit } from "./definition-on-git.js";

/* When the workspace's repository is given the sandbox's own definition, on real repositories. */

const HELD = ".intentic/config/sandbox.toml";
const roots: string[] = [];
afterAll(() => {
    for (const root of roots) {
        rmSync(root, { recursive: true, force: true });
    }
});

const git = (dir: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" }).trim();
const repoAt = (dir: string, remote?: string): void => {
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "commit", "-q", "--allow-empty", "-m", "first");
    if (remote !== undefined) {
        git(dir, "remote", "add", "origin", remote);
    }
};

// A workspace with one repository beside it, which its own git ignores as a sandbox's does.
const sandbox = (remote?: string) => {
    const root = mkdtempSync(join(tmpdir(), "definition-on-git-"));
    roots.push(root);
    repoAt(root, remote);
    writeFileSync(join(root, ".git/info/exclude"), "/app/\n/.intentic/config/nix/\n");
    repoAt(join(root, "app"), "https://github.com/example/app.git");
    const warned: unknown[] = [];
    const held = services({
        workspace: workspacePaths(root),
        config: { ...testConfig, workspaceRoot: root },
        capabilities: memoryCapabilitiesStore(),
        vaultManifestSecrets: async () => [],
        vaultExtensionSettingSecrets: async () => [],
        secretRegistry: async () => [],
        git: { commitOnly },
        boot: unstubbed<Services["boot"]>("boot", { opened: async () => undefined }),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { mainDir: () => root, withRepoLock: async (_repo, run) => run() }),
        logger: unstubbed<Services["logger"]>("logger", { warn: (facts: unknown) => void warned.push(facts), debug: () => undefined }),
    } as Parameters<typeof services>[0]);
    const nix = (text: string): void => {
        mkdirSync(join(root, ".intentic/config/nix"), { recursive: true });
        writeFileSync(join(root, ".intentic/config/nix/packages.nix"), text);
    };
    return { root, warned, nix, services: held, keep: definitionOnGit(held), read: () => readFileSync(join(root, HELD), "utf8"), commits: () => git(root, "log", "--format=%s", "--", HELD).split("\n").filter(Boolean) };
};
const REMOTE = "https://github.com/example/workspace.git";

test("git is given what it cannot see of the sandbox: the repositories beside it and the Nix packages", async () => {
    const { root, keep, nix, read, commits } = sandbox(REMOTE);
    nix("{ pkgs }: [ pkgs.jq ]\n");
    expect(await keep()).toBe(true);
    expect(parseDefinitionToml(read())).toMatchObject({
        workspace: { remote: REMOTE, ref: "main" },
        repositories: [{ id: "app", remote: "https://github.com/example/app.git", ref: "main" }],
        environment: { nix: { "packages.nix": "{ pkgs }: [ pkgs.jq ]\n" } },
    });
    expect(commits()).toEqual(["Settings: sandbox.toml"]);
    expect(git(root, "status", "--porcelain")).toBe("");

    expect(await keep()).toBe(false);
    nix("{ pkgs }: [ pkgs.ripgrep ]\n");
    expect(await keep()).toBe(true);
    expect(commits()).toHaveLength(2);
});

test("a workspace with no remote is left as it is, and has it as soon as it is published", async () => {
    const { root, keep, commits } = sandbox();
    expect(await keep()).toBe(false);
    expect(git(root, "status", "--porcelain")).toBe("");
    git(root, "remote", "add", "origin", REMOTE);
    expect(await keep()).toBe(true);
    expect(commits()).toHaveLength(1);
});

test("what another sandbox of the same repository wrote stays until this one changes", async () => {
    const { root, keep, nix, read } = sandbox(REMOTE);
    await keep();
    writeFileSync(join(root, HELD), "schemaVersion = 1\nname = \"the other\"\n");
    git(root, "commit", "-q", "-am", "theirs");
    expect(await keep()).toBe(false);
    expect(read()).toContain("the other");
    nix("{ pkgs }: [ pkgs.jq ]\n");
    expect(await keep()).toBe(true);
    expect(read()).toContain("pkgs.jq");
});

test("a credential typed into the packages never reaches git, and is said once", async () => {
    const { keep, nix, read, warned, commits } = sandbox(REMOTE);
    await keep();
    const before = read();
    nix(`{ pkgs }: [ (pkgs.fetchurl { url = "x"; token = "${["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_")}"; }) ]\n`);
    expect([await keep(), await keep()]).toEqual([false, false]);
    expect(read()).toBe(before);
    expect(commits()).toHaveLength(1);
    expect(warned).toHaveLength(1);
});

test("it is looked at once the boot is through, and when a main line or a remote moved, until it is stopped", async () => {
    const { services: held, nix, commits } = sandbox(REMOTE);
    let heard: RefListener = () => undefined;
    const stop = startDefinitionOnGit(
        held,
        (listener) => {
            heard = listener;
            return () => void (heard = () => undefined);
        },
        1,
    );
    await waitFor(() => expect(commits()).toHaveLength(1));
    nix("{ pkgs }: [ pkgs.jq ]\n");
    heard(["app"]);
    await waitFor(() => expect(commits()).toHaveLength(2));
    stop();
    nix("{ pkgs }: [ pkgs.ripgrep ]\n");
    heard(["app"]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(commits()).toHaveLength(2);
});
