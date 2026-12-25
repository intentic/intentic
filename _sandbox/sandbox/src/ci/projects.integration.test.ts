import { mkdtempSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit } from "@intentic/base/git";
import { fileCapabilitiesStore } from "../capabilities/capabilities-store.js";
import { ciProjects } from "./projects.js";

const workspace = () => {
    const root = mkdtempSync(join(tmpdir(), "ci-projects-"));
    return { workspace: { root }, capabilities: fileCapabilitiesStore(join(root, "capabilities.json")) };
};

const initRepo = async (dir: string, remote?: string): Promise<void> => {
    await mkdir(dir, { recursive: true });
    await defaultGit(dir, ["init", "--quiet"]);
    if (remote !== undefined) {
        await defaultGit(dir, ["remote", "add", "origin", remote]);
    }
};

const mapped = async (services: ReturnType<typeof workspace>) =>
    (await ciProjects(services)).map((project) => [project.repo, project.account.apiBase, project.project]);

test("workspace repos and the root map onto connected accounts by remote hostname; a repo on no connected host maps to nothing", async () => {
    const services = workspace();
    const { root } = services.workspace;
    await initRepo(root, "https://github.com/acme/mono.git");
    await initRepo(join(root, "web"), "https://github.com/acme/web.git");
    await initRepo(join(root, "app"), "git@gitlab.example.com:group/app.git");
    await initRepo(join(root, "elsewhere"), "https://codeberg.org/acme/other.git");
    await initRepo(join(root, "local"));
    expect(await mapped(services)).toEqual([]);
    await services.capabilities.upsert({ id: "github", kind: "cli", config: { provider: "github", token: "t1" } });
    await services.capabilities.upsert({ id: "gitlab", kind: "cli", config: { provider: "gitlab", url: "https://gitlab.example.com", token: "t2" } });
    expect(await mapped(services)).toEqual([
        ["root", "https://api.github.com", "acme/mono"],
        ["app", "https://gitlab.example.com/api/v4", "group/app"],
        ["web", "https://api.github.com", "acme/web"],
    ]);
});

// What a gitlab → github move leaves behind: `git remote` sorts the abandoned remote ahead of origin.
test("a repo with several remotes maps by whichever is connected, origin first, and by the url it fetches from", async () => {
    const services = workspace();
    const dir = join(services.workspace.root, "web");
    await initRepo(dir, "https://github.com/acme/web.git");
    await defaultGit(dir, ["remote", "set-url", "--add", "--push", "origin", "git@gitlab.com:acme/pushed.git"]);
    await defaultGit(dir, ["remote", "add", "gitlab", "git@gitlab.com:acme/web.git"]);
    await services.capabilities.upsert({ id: "gitlab", kind: "cli", config: { provider: "gitlab", url: "https://gitlab.com", token: "t2" } });
    expect(await mapped(services)).toEqual([["web", "https://gitlab.com/api/v4", "acme/web"]]);
    await services.capabilities.upsert({ id: "github", kind: "cli", config: { provider: "github", token: "t1" } });
    expect(await mapped(services)).toEqual([["web", "https://api.github.com", "acme/web"]]);
});
