import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { GitRunner } from "@intentic/base/git";
import { capabilityRecommendations } from "./recommend.js";

// Pins that evidence is found where repos actually sit, the right entry is picked, a connected capability suppresses it,
// and a decline holds only while the same evidence stands.

const workspace = async (files: Readonly<Record<string, string>>): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), "recommend-"));
    for (const [file, content] of Object.entries(files)) {
        const path = join(root, file);
        await mkdir(join(path, ".."), { recursive: true });
        await writeFile(path, content);
    }
    return root;
};

// Answers `git remote -v` from a table keyed by the dir's basename; an unlisted dir returns empty, like git itself.
const gitWithRemotes =
    (remotes: Readonly<Record<string, readonly string[]>>): GitRunner =>
    async (dir) => {
        const urls = remotes[dir.split("/").pop() ?? ""] ?? [];
        return { stdout: urls.map((url) => `origin\t${url} (fetch)\norigin\t${url} (push)`).join("\n"), stderr: "" };
    };

const docker: Capability = { id: "docker", kind: "docker", config: { gpu: "off" } };
const github: Capability = { id: "github", kind: "cli", config: { provider: "github", token: "t" } };

const stack = (evidence: string) => ({ entry: "docker", evidence, reason: "your workspace has a compose stack to run", prefill: {} });
const ON_GITHUB = { api: ["git@github.com:acme/api.git"] };

test.each<[string, Readonly<Record<string, string>>, { remotes?: Readonly<Record<string, readonly string[]>>; active?: Capability[]; dismissed?: string }, unknown[]]>([
    ["a compose file at a repo's root", { "intentic/docker-compose.yml": "" }, {}, [stack("intentic/docker-compose.yml")]],
    ["docker already connected", { "intentic/docker-compose.yml": "" }, { active: [docker] }, []],
    ["a dependency's compose file, in node_modules or a dot-dir", { "intentic/node_modules/some-pkg/docker-compose.yml": "", ".cache/compose.yml": "" }, {}, []],
    ["the reference shelf, unlike a repository's own refs directory", { "refs/upstream/docker-compose.yml": "", "app/refs/docker-compose.yml": "" }, {}, [stack("app/refs/docker-compose.yml")]],
    ["declined on the same evidence", { "intentic/docker-compose.yml": "" }, { dismissed: "intentic/docker-compose.yml" }, []],
    ["declined on evidence that has changed since", { "intentic/docker-compose.yml": "" }, { dismissed: "old/compose.yml" }, [stack("intentic/docker-compose.yml")]],
    [
        "a remote on github.com",
        { "api/.git": "gitdir: elsewhere" },
        { remotes: ON_GITHUB },
        [{ entry: "github", evidence: "api → github.com/acme/api", reason: "your repositories are hosted on GitHub", prefill: {} }],
    ],
    ["a connected github account, which stops only its own", { "api/.git": "gitdir: elsewhere", "api/docker-compose.yml": "" }, { remotes: ON_GITHUB, active: [github] }, [stack("api/docker-compose.yml")]],
    [
        "a gitlab.com remote",
        { "api/.git": "gitdir: elsewhere" },
        { remotes: { api: ["https://gitlab.com/team/api.git"] } },
        [{ entry: "gitlab", evidence: "api → gitlab.com/team/api", reason: "your repositories are hosted on GitLab", prefill: { url: "https://gitlab.com" } }],
    ],
    [
        // git.acme.dev only reads as GitLab because a .gitlab-ci.yml sits beside the remote pointing at it.
        "a pipeline file beside a self-hosted remote whose hostname says nothing",
        { "api/.git": "gitdir: elsewhere", "api/.gitlab-ci.yml": "stages: [build]" },
        { remotes: { api: ["git@git.acme.dev:team/api.git"] } },
        [{ entry: "gitlab", evidence: "api/.gitlab-ci.yml → git.acme.dev", reason: "your repositories are hosted on your own GitLab", prefill: { url: "https://git.acme.dev" } }],
    ],
    [
        "a compose stack that runs Komodo, the connector before the rebuild",
        { "ops/compose.yml": "services:\n  core:\n    image: ghcr.io/moghtech/komodo-core:latest\n" },
        {},
        [expect.objectContaining({ entry: "komodo" }), stack("ops/compose.yml")],
    ],
])("%s", async (_what, files, { remotes = {}, active = [], dismissed }, offers) => {
    const declined = dismissed === undefined ? [] : [{ entry: "docker", evidence: dismissed }];
    expect<unknown>(await capabilityRecommendations(await workspace(files), active, declined, gitWithRemotes(remotes))).toEqual(offers);
});

// The memo bounds the workspace scan to a TTL; the owner's own connect/decline actions bypass the clock entirely, since
// both ride the key rather than time.

// Counts git invocations, since the scan reaches git once per repo.
const countingRemotes = (urls: readonly string[]): { git: GitRunner; scans: () => number } => {
    let calls = 0;
    return {
        git: async () => {
            calls += 1;
            return { stdout: urls.map((url) => `origin\t${url} (fetch)`).join("\n"), stderr: "" };
        },
        scans: () => calls,
    };
};

test("a repeat read with the same inputs does not walk the workspace again", async () => {
    const root = await workspace({ "api/.git": "gitdir: elsewhere" });
    const { git, scans } = countingRemotes(["git@github.com:acme/api.git"]);
    const first = await capabilityRecommendations(root, [], [], git);
    expect(first.map((entry) => entry.entry)).toEqual(["github"]);
    expect(await capabilityRecommendations(root, [], [], git)).toEqual(first);
    expect(await capabilityRecommendations(root, [], [], git)).toEqual(first);
    expect(scans()).toBe(1);
});
