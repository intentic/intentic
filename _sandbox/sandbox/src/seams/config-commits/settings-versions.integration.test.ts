import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { fileSafetyPolicyStore } from "../../safety/safety-policy-store.js";
import { createSafetyRoutes } from "../../safety/safety.routes.js";
import { createSettingsRoutes } from "../../settings/settings.routes.js";
import { fileSandboxSettingsStore, settingsDocument } from "../../settings/settings-store.js";
import { versionedRepoWrite, versionedSettingsWrite, versionSettingsWrite } from "./settings-versions.js";
import { commitOnly } from "../../git/changes/changes-index.js";

// A real repository: what matters is what git holds afterwards, a commit of exactly the settings page's write, with the
// owner's own work around it left dirty and staged just as it was.

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) {
        rmSync(root, { recursive: true, force: true });
    }
});

const git = (root: string, ...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" });

const ROLES = `${STATE_DIR}/config/roles.json`;

const workspace = (): string => {
    const root = mkdtempSync(join(tmpdir(), "settings-versions-"));
    roots.push(root);
    git(root, "init", "-q");
    mkdirSync(join(root, STATE_DIR, "config"), { recursive: true });
    writeFileSync(join(root, ROLES), "[]\n");
    writeFileSync(join(root, "notes.md"), "mine\n");
    git(root, "add", "-A");
    git(root, "-c", "user.name=owner", "-c", "user.email=owner@example.com", "commit", "-q", "-m", "Initialize workspace");
    return root;
};

const hostOn = (root: string, locked: string[] = []) =>
    unstubbed<Pick<Services, "agentWorktrees" | "git" | "logger">>("services", {
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", {
            mainDir: () => root,
            withRepoLock: async (repo, run) => {
                locked.push(repo);
                return run();
            },
        }),
        git: unstubbed<Services["git"]>("git", { commitOnly }),
        logger: unstubbed<Services["logger"]>("logger", { debug: () => undefined }),
    });

const status = (root: string): string => git(root, "status", "--porcelain").trim();

test("a settings write is committed on its own, and the owner's edits stay theirs, dirty and staged as they were", async () => {
    const root = workspace();
    writeFileSync(join(root, ROLES), `[{"id":"studio","label":"Studio","capabilities":[]}]\n`);
    writeFileSync(join(root, "notes.md"), "mine, edited\n");
    writeFileSync(join(root, "draft.md"), "staged\n");
    git(root, "add", "draft.md");
    const locked: string[] = [];

    expect(await versionSettingsWrite(hostOn(root, locked), [ROLES], "Settings: role Studio")).toBe(true);

    expect(git(root, "log", "-1", "--format=%s|%an", "--name-only").trim().split("\n")).toEqual(["Settings: role Studio|intentic", "", ROLES]);
    expect(status(root)).toBe("A  draft.md\n M notes.md");
    // Under the root repo's lock, so a land touching the same file queues behind it rather than racing it.
    expect(locked).toEqual(["root"]);
});

test("a removed role's kit is committed as gone, and a kit that never existed is left out rather than failing it", async () => {
    const root = workspace();
    const kit = `${STATE_DIR}/config/roles/studio`;
    mkdirSync(join(root, kit), { recursive: true });
    writeFileSync(join(root, kit, "PROMPT.md"), "You write release notes.\n");
    await versionSettingsWrite(hostOn(root), [kit], "Settings: role Studio prompt");
    rmSync(join(root, kit), { recursive: true });
    writeFileSync(join(root, ROLES), "[]\n\n");

    expect(await versionSettingsWrite(hostOn(root), [ROLES, kit, ".intentic/config/roles/ghost"], "Settings: removed role Studio")).toBe(true);

    expect(status(root)).toBe("");
    expect(git(root, "ls-files", kit).trim()).toBe("");
});

test("nothing changed is nothing committed", async () => {
    const root = workspace();
    const head = git(root, "rev-parse", "HEAD");

    expect(await versionSettingsWrite(hostOn(root), [ROLES], "Settings: role Studio")).toBe(false);
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
});

// A workspace that brought its own `.git` excludes `.intentic` altogether: the write stays a plain file, and the page's
// save still succeeds.
test("a workspace that ignores its settings folder keeps the write uncommitted, without failing it", async () => {
    const root = workspace();
    writeFileSync(join(root, ".git", "info", "exclude"), "/.intentic/\n");
    git(root, "rm", "-r", "-q", "--cached", STATE_DIR);
    git(root, "-c", "user.name=owner", "-c", "user.email=owner@example.com", "commit", "-q", "-m", "untrack settings");
    writeFileSync(join(root, ROLES), `[{"id":"studio","capabilities":[]}]\n`);
    const head = git(root, "rev-parse", "HEAD");

    expect(await versionSettingsWrite(hostOn(root), [ROLES], "Settings: role studio")).toBe(false);
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
});

// G4's leftover: the Agent tab's saves to settings.json were never committed, so a land touching the file was refused as
// the owner's edits just as a role save's once was.
test("an Agent tab save is committed on its own, as a settings page's write", async () => {
    const root = workspace();
    const host = hostOn(root);
    const services = unstubbed<Services>("services", {
        agentWorktrees: host.agentWorktrees,
        git: host.git,
        sandboxSettings: fileSandboxSettingsStore(join(root, settingsDocument.path)),
        // The baked skills it converges afterwards only warn when they cannot be written.
        logger: unstubbed<Services["logger"]>("logger", { debug: () => undefined, warn: () => undefined }),
        // A save tells the audit trail which audit settings are now in force; nothing here reads the trail.
        audit: unstubbed<Services["audit"]>("audit", { adoptSettings: async () => undefined, record: () => undefined }),
        // A save is checked against what the sandbox's organisation pinned (compliance/org-pins.ts); this one is bound to none.
        orgPolicy: unstubbed<Services["orgPolicy"]>("orgPolicy", { current: async () => undefined }),
    });
    const context: OrpcContext = { headers: new Headers(), method: "POST", url: "/settings/set" };

    await call(createSettingsRoutes(services).set, SandboxSettingsSchema.parse({ timezone: "Europe/Warsaw" }), { context });

    expect(git(root, "log", "-1", "--format=%s|%an", "--name-only").trim().split("\n")).toEqual([
        "Settings: agent settings|intentic",
        "",
        settingsDocument.path,
    ]);
    expect(status(root)).toBe("");
});

// settings.json is also the manifest an owner edits by hand: edits already sitting in it are theirs to commit, and a
// page's save on top of them is left beside them rather than sweeping them in under the page's subject.
test("a settings file already holding uncommitted edits is written but left uncommitted", async () => {
    const root = workspace();
    const head = git(root, "rev-parse", "HEAD");
    writeFileSync(join(root, ROLES), `[{"id":"mine","capabilities":[]}]\n`);

    const written = await versionedSettingsWrite(hostOn(root), [ROLES], "Settings: role Studio", async () => {
        writeFileSync(join(root, ROLES), `[{"id":"mine","capabilities":[]},{"id":"studio","capabilities":[]}]\n`);
        return "saved";
    });

    expect(written).toBe("saved");
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(status(root)).toBe(`M ${ROLES}`);
});

test("a Safety page save is committed on its own too", async () => {
    const root = workspace();
    const host = hostOn(root);
    const routes = createSafetyRoutes(
        unstubbed<Parameters<typeof createSafetyRoutes>[0]>("services", {
            ...host,
            safetyPolicy: fileSafetyPolicyStore(join(root, STATE_DIR, "config/safety.md")),
        }),
    );

    await call(routes.setPolicy, { text: "Never push to main.\n" }, { context: { headers: new Headers(), method: "POST", url: "/safety/policy" } });

    expect(git(root, "log", "-1", "--format=%s", "--name-only").trim().split("\n")).toEqual(["Settings: safety policy", "", ".intentic/config/safety.md"]);
});

// An AGENTS.md rule the owner approved goes into the repository the file belongs to: committed there on its own, unless
// the file already held their own unsaved edits (needs/kinds/instruction-need.ts).
test("a write in a nested repository is committed there, and one into a file the owner was editing is not", async () => {
    const root = workspace();
    const game = join(root, "game");
    mkdirSync(game);
    git(game, "init", "-q");
    writeFileSync(join(game, "AGENTS.md"), "- one\n");
    git(game, "add", "-A");
    git(game, "-c", "user.name=owner", "-c", "user.email=owner@example.com", "commit", "-q", "-m", "Initialize game");
    const host = hostOn(root);
    const inGame = { ...host, agentWorktrees: { ...host.agentWorktrees, mainDir: (repo: string) => (repo === "game" ? game : root) } };

    const kept = await versionedRepoWrite(inGame, "game", ["AGENTS.md"], "Instructions: remember in game/AGENTS.md: two", async () =>
        writeFileSync(join(game, "AGENTS.md"), "- one\n- two\n"),
    );
    expect(kept.committed).toBe(true);
    expect(git(game, "log", "-1", "--format=%s", "--name-only").trim().split("\n")).toEqual(["Instructions: remember in game/AGENTS.md: two", "", "AGENTS.md"]);

    writeFileSync(join(game, "AGENTS.md"), "- one\n- two\n- the owner's own, unsaved\n");
    const theirs = await versionedRepoWrite(inGame, "game", ["AGENTS.md"], "Instructions: three", async () =>
        writeFileSync(join(game, "AGENTS.md"), "- one\n- two\n- the owner's own, unsaved\n- three\n"),
    );
    expect(theirs.committed).toBe(false);
    expect(git(game, "status", "--porcelain").trim()).toBe("M AGENTS.md");
});
