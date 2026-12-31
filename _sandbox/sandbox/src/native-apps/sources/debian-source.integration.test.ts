// The Apps view's Install and Remove, as far as the environment goes, over real files in a throwaway workspace: the
// steps `environment install` files, approved at once, the ledger's explicit mark, and taking them out again. The workspace
// is a real repository: both run in a job after their request was answered, and leave nothing for the owner to commit.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { DEFAULT_PRIVACY_SHIELD } from "@intentic/sandbox-contract/schemas/privacy";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import type { Services } from "../../composition.js";
import { appDeclaration, appSteps, declaredAppNames } from "../../environment/apps/apps.js";
import { environmentSourcesOf } from "../../environment-composers.js";
import { proposeDraft } from "../../environment/environment.js";
import { customPath } from "../../environment/overlay.js";
import { fileRuntimeInstallsStore } from "../../environment/runtime-installs.js";
import { commitOnly } from "../../git/changes/changes-index.js";
import { PROVIDER_MODULES } from "../../runtimes/runtime-table.js";
import { createBootTracker } from "../../system/boot/boot.js";
import { readWorkspaceFile, removeWorkspacePath, writeWorkspaceFile } from "../../workspace/files/workspace-files.js";
import { declareInEnvironment, undeclareFromEnvironment } from "./debian-source.js";

process.env["INTENTIC_PACK_STAMPS_DIR"] = mkdtempSync(join(tmpdir(), "apps-stamps-"));
process.env["INTENTIC_NIX_ROOT"] = mkdtempSync(join(tmpdir(), "apps-no-nix-"));

const git = (root: string, ...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

const repository = (): string => {
    const root = mkdtempSync(join(tmpdir(), "apps-"));
    git(root, "init", "-q");
    // As a workspace excludes it (workspace/layout/git-layout.ts): of the sandbox's own files, only its config is tracked.
    writeFileSync(join(root, ".git", "info", "exclude"), "/.intentic/*\n!/.intentic/config/\n");
    git(root, "-c", "user.name=owner", "-c", "user.email=owner@example.com", "commit", "-q", "--allow-empty", "-m", "Initialize workspace");
    return root;
};

const world = () => {
    const root = repository();
    const audited: { action: string; target?: string }[] = [];
    const ledger = fileRuntimeInstallsStore(join(mkdtempSync(join(tmpdir(), "apps-ledger-")), "runtime-installs.json"));
    const sandbox = unstubbed<Services["config"]["sandbox"]>("sandbox", { environmentHash: "", baseImage: "", image: "", devRoot: undefined, profile: "container" });
    const services: Services = unstubbed<Services>("services", {
        environmentSources: environmentSourcesOf(() => services),
        providerModules: PROVIDER_MODULES,
        config: unstubbed<Services["config"]>("config", { sandbox, extensionsDir: join(repoRoot(import.meta.url), "_extensions"), openaiApiKey: "" }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        boot: createBootTracker(pino({ level: "silent" })),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { mainDir: () => root, withRepoLock: (_repo, run) => run() }),
        git: unstubbed<Services["git"]>("git", { commitOnly }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile, write: writeWorkspaceFile, remove: removeWorkspacePath }),
        runtimeInstalls: ledger,
        logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined, info: () => undefined }),
        agents: unstubbed<Services["agents"]>("agents", { get: () => undefined }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        authRoot: mkdtempSync(join(tmpdir(), "apps-auth-")),
        privacyShield: unstubbed<Services["privacyShield"]>("privacyShield", { policy: async () => ({ ...DEFAULT_PRIVACY_SHIELD }) }),
        openCode: unstubbed<Services["openCode"]>("openCode", { connected: async () => false }),
        audit: unstubbed<Services["audit"]>("audit", {
            record: (entry) => {
                audited.push({ action: entry.action, ...(entry.target === undefined ? {} : { target: entry.target }) });
            },
        }),
    });
    return { services, audited, root };
};

describe("the Apps view's declarations", () => {
    test("an Install files and approves the steps `environment install` would, so a rebuild brings the app back", async () => {
        const { services, audited } = world();
        expect(await declareInEnvironment(services, "gimp")).toBeUndefined();
        expect(await appDeclaration(services, "gimp")).toMatchObject({ standing: "approved", app: true });
        expect(await services.files.read(customPath(services))).toContain(appSteps("apt", "gimp").trim());
        expect([...(await declaredAppNames(services))]).toEqual(["gimp"]);
        expect(audited).toEqual([{ action: "environment.approve", target: "gimp" }]);
        // Pressed again: nothing more is filed or audited.
        expect(await declareInEnvironment(services, "gimp")).toBeUndefined();
        expect(audited).toHaveLength(1);
    });

    test("a Remove takes the app's steps out again", async () => {
        const { services } = world();
        await declareInEnvironment(services, "inkscape");
        await undeclareFromEnvironment(services, "inkscape");
        expect(await appDeclaration(services, "inkscape")).toBeUndefined();
        expect([...(await declaredAppNames(services))]).toEqual([]);
    });

    test("an Install and a Remove are each a commit of their own, and leave no change behind", async () => {
        const { services, root } = world();
        await declareInEnvironment(services, "gimp");
        expect(git(root, "status", "--porcelain")).toBe("");
        // Filed by an agent earlier, and committed with its card: the press that approves it takes the draft away too.
        await proposeDraft(services, "inkscape", appSteps("apt", "inkscape"));
        git(root, "add", "-A");
        git(root, "-c", "user.name=owner", "-c", "user.email=owner@example.com", "commit", "-q", "-m", "Settings: environment proposal");
        await declareInEnvironment(services, "inkscape");
        await undeclareFromEnvironment(services, "gimp");
        expect(git(root, "status", "--porcelain")).toBe("");
        expect(git(root, "log", "--format=%s").split("\n")).toEqual([
            "Settings: gimp removed from the environment",
            "Settings: inkscape added to the environment",
            "Settings: environment proposal",
            "Settings: gimp added to the environment",
            "Initialize workspace",
        ]);
    });

    test("an Install over the owner's own uncommitted edit of the steps leaves both for them to commit", async () => {
        const { services, root } = world();
        await services.files.write(customPath(services), "# ---- jq ----\nRUN install jq\n");
        await declareInEnvironment(services, "gimp");
        expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("?? .intentic/config/environment.custom.Dockerfile");
        expect([...(await declaredAppNames(services))]).toEqual(["gimp"]);
    });

    test("leaves steps someone wrote by hand under the app's name to the Environment card", async () => {
        const { services } = world();
        // The apt step `environment install` writes, without its marker line: someone's own block.
        const byHand = appSteps("apt", "vlc").split("\n").slice(1).join("\n").replace("installed by name", "wanted by hand");
        expect("problem" in (await proposeDraft(services, "vlc", byHand))).toBe(false);
        expect(await declareInEnvironment(services, "vlc")).toBe("steps for vlc someone wrote by hand wait on the Environment card");
        await undeclareFromEnvironment(services, "vlc");
        expect(await appDeclaration(services, "vlc")).toMatchObject({ standing: "proposed", app: false });
    });

    test("counts a draft `environment install` filed and nobody approved yet as declared", async () => {
        const { services } = world();
        await proposeDraft(services, "audacity", appSteps("apt", "audacity"));
        expect([...(await declaredAppNames(services))]).toEqual(["audacity"]);
    });
});
