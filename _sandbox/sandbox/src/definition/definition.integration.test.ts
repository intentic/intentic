import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { defaultGit, gitClone } from "@intentic/base/git";
import { automationsDocument, fileAutomationsStore } from "../automations/automations-store.js";
import type { Services } from "../composition.js";
import { fakeFiles } from "../workspace/workspace-slice.testing.js";
import { services } from "../harness/route-services.testing.js";
import { memorySettingsStore } from "../harness/route-stores.testing.js";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import { testConfig } from "../env.config.testing.js";
import { workspacePaths } from "../workspace/workspace.js";
import { createArrivals } from "../portability/arrival.js";
import { NO_NIX_PACKAGES, withNixPackages } from "../environment/nix/nix-profile.js";
import { createDefinitions, definitionActions } from "./apply-definition.js";
import { deriveDefinition, emitDefinitionToml } from "./definition.js";
import { rootExcludes } from "../workspace/layout/git-layout.js";
import { ROOT_BASELINE_CONFIG, ROOT_FRESH_CONFIG } from "../git/remote/root-repo.js";
import { WorkspaceRemoteError } from "../forge/projects.js";
import { publishWorkspace, workspaceRemoteUrl } from "./workspace-repo.js";

// Round-trips sandbox.toml through real git and disk: derive, apply to an empty workspace, check the two refusals
// (remoteless repo, occupied id). Pure-format cases live in definition.test.ts.

// Definitions arrive as an upload; this turns a toml string into that stream shape for tests.
const LIMIT = 64 * 1024 * 1024;
const streamOf = (toml: string): ReadableStream<Uint8Array> => new Blob([toml]).stream();

const roots: string[] = [];
const makeRoots = async (): Promise<{ work: string; history: string }> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-definition-"));
    roots.push(dir);
    const work = join(dir, "work");
    const history = join(dir, "history");
    await mkdir(work, { recursive: true });
    await mkdir(history, { recursive: true });
    return { work, history };
};

afterEach(async () => {
    for (const dir of roots.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const AUTHOR = ["-c", "user.email=test@example.com", "-c", "user.name=test"];

// Real git repo with one commit; branches and remotes behave as they do live.
const makeRepo = async (parent: string, name: string, remote?: string): Promise<string> => {
    const dir = join(parent, name);
    await mkdir(dir, { recursive: true });
    await defaultGit(dir, ["init", "-b", "main"]);
    await writeFile(join(dir, "README.md"), `# ${name}\n`);
    await defaultGit(dir, ["add", "."]);
    await defaultGit(dir, [...AUTHOR, "commit", "-m", "first"]);
    if (remote !== undefined) {
        await defaultGit(dir, ["remote", "add", "origin", remote]);
    }
    return dir;
};

const filesOnDisk = (): Services["files"] =>
    fakeFiles({
        read: async (absPath) => readFile(absPath, "utf8").catch(() => undefined),
        write: async (absPath, content) => {
            await mkdir(dirname(absPath), { recursive: true });
            await writeFile(absPath, content);
        },
        remove: async (absPath) => {
            await rm(absPath, { recursive: true, force: true });
        },
    });

// A workspace repo shaped like real /work: the daemon's baseline commit, marked as such.
const makeWorkspaceRepo = async (work: string): Promise<void> => {
    await defaultGit(work, ["init", "-b", "main"]);
    await writeFile(join(work, ".git/info/exclude"), `${rootExcludes([]).join("\n")}\n`);
    await defaultGit(work, ["add", "-A"]);
    await defaultGit(work, [...AUTHOR, "commit", "-q", "--allow-empty", "-m", "Initialize workspace"]);
    await defaultGit(work, ["config", ROOT_BASELINE_CONFIG, (await defaultGit(work, ["rev-parse", "HEAD"])).stdout.trim()]);
};

// A bare repo standing in for the host, carrying content that acts by itself (an automation, a workspace extension, an
// overlay) that arrival must switch off, plus plain content (a note, a skill).
const publishedWorkspace = async (mutate?: (work: string) => Promise<void>): Promise<string> => {
    const dirs = await makeRoots();
    const bare = join(dirs.history, "workspace.git");
    await defaultGit(dirs.history, ["init", "--bare", "-q", "-b", "main", bare]);
    const work = dirs.work;
    await defaultGit(work, ["init", "-b", "main"]);
    await writeFile(join(work, "notes.md"), "workspace notes\n");
    await mkdir(join(work, ".intentic/config/skills/mine"), { recursive: true });
    await writeFile(join(work, ".intentic/config/skills/mine/SKILL.md"), "# mine\n");
    await writeFile(
        join(work, ".intentic/config/automations.json"),
        JSON.stringify(
            [
                {
                    id: "nightly",
                    trigger: { kind: "schedule", cron: "0 9 * * *" },
                    prompt: "sweep the inbox",
                    // An automation always names the models it may spend.
                    models: [{ provider: "claude", model: "claude-sonnet-4-6" }],
                    enabled: true,
                },
            ],
            null,
            2,
        ),
    );
    await writeFile(join(work, ".intentic/config/settings.json"), JSON.stringify({ workspaceMap: true }, null, 2));
    await writeFile(
        join(work, ".intentic/config/capabilities.json"),
        JSON.stringify([{ id: "remote-only", kind: "mcp", config: { url: "https://example.com/mcp" } }], null, 2),
    );
    await mkdir(join(work, ".intentic/config/workspace-extensions/hello"), { recursive: true });
    await writeFile(
        join(work, ".intentic/config/workspace-extensions/hello/intentic-extension.json"),
        JSON.stringify({ publisher: "acme", name: "hello", version: "1.0.0", engines: { intentic: "^0.2.0" } }),
    );
    await writeFile(join(work, ".intentic/config/environment.custom.Dockerfile"), "RUN apt-get install -y ffmpeg\n");
    await mutate?.(work);
    await defaultGit(work, ["add", "-A"]);
    await defaultGit(work, [...AUTHOR, "commit", "-q", "-m", "workspace"]);
    await defaultGit(work, ["remote", "add", "origin", bare]);
    await defaultGit(work, ["push", "-q", "-u", "origin", "main"]);
    return bare;
};

const servicesFor = (dirs: { work: string; history: string }, overrides: Record<string, unknown> = {}): Services =>
    services({
        workspace: workspacePaths(dirs.work),
        config: { ...testConfig, workspaceRoot: dirs.work, historyRoot: dirs.history },
        files: filesOnDisk(),
        capabilities: memoryCapabilitiesStore(),
        vaultManifestSecrets: async () => [],
        vaultExtensionSettingSecrets: async () => [],
        sandboxSettings: { get: async () => SandboxSettingsSchema.parse({}) },
        secretRegistry: async () => [],
        ...overrides,
    } as Parameters<typeof services>[0]);

test("derive reads the live stores: remotes become references, a credential never, and what has no remote is omitted with its reason", async () => {
    const source = await makeRoots();
    await makeRepo(source.work, "app", "https://github.com/example/app.git");
    await makeRepo(source.work, "scratch");
    await mkdir(join(source.work, ".intentic/config"), { recursive: true });
    await writeFile(join(source.work, ".intentic/config/environment.custom.Dockerfile"), "RUN apt-get install -y ffmpeg\n");
    await writeFile(join(source.work, ".intentic/config/environment.hardware.json"), JSON.stringify({ gpu: true }));
    await mkdir(join(source.work, ".intentic/config/nix"), { recursive: true });
    await writeFile(join(source.work, ".intentic/config/nix/packages.nix"), withNixPackages(NO_NIX_PACKAGES, ["jq", "ripgrep"]) ?? "");

    const { definition, omitted } = await deriveDefinition(
        servicesFor(source, {
            capabilities: memoryCapabilitiesStore([
                { id: "tools", kind: "plugin", config: { url: "https://github.com/example/tools.git", token: "ghp_live_0011223344556677" } } as Capability,
                { id: "linear", kind: "mcp", config: { url: "https://mcp.linear.app/sse" } } as Capability,
            ]),
            sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ workspaceMap: false }) },
            secretRegistry: async () => [{ name: "OPENAI_API_KEY", value: "held-value", source: "sandbox" as const }],
        }),
    );

    expect(definition).toMatchObject({
        repositories: [{ id: "app", remote: "https://github.com/example/app.git", ref: "main" }],
        capabilities: [
            { id: "linear", kind: "mcp", config: { url: "https://mcp.linear.app/sse" } },
            { id: "tools", kind: "plugin", config: { url: "https://github.com/example/tools.git" } },
        ],
        secrets: ["OPENAI_API_KEY"],
        // Only the settings that differ from their defaults.
        settings: { workspaceMap: false },
        environment: { dockerfile: "RUN apt-get install -y ffmpeg\n", hardware: { gpu: true }, nix: { "packages.nix": expect.stringContaining("ripgrep") } },
    });
    // Another sandbox is told what to install, and by name alone.
    const install = definitionActions(definition, {}).find(({ subject }) => subject === "Install its Nix packages");
    expect(install?.detail).toContain("`environment nix add jq ripgrep`");
    expect(emitDefinitionToml(definition, omitted)).not.toMatch(/ghp_live_0011223344556677|held-value/);
    // The unpublished workspace leads: it decides whether the sandbox's own content travels at all.
    expect(omitted.map((entry) => entry.subject)).toEqual(["The workspace itself", "Repository scratch"]);
});

// Invented tokens, one for each place an owner can have put one outside the vault.
const LEAKS = /leak/i;

const sandboxHoldingTokens = async (): Promise<Services> => {
    const source = await makeRoots();
    await makeRepo(source.work, "app", "https://deploy:leak-remote@git.example.com:8443/acme/app.git");
    await makeRepo(source.work, "named", "https://leak-as-user@github.com/acme/named.git");
    await makeRepo(source.work, "over-ssh", "git@github.com:acme/over-ssh.git");
    await makeRepo(source.work, "ssh-url", "ssh://git@github.com/acme/ssh-url.git");
    await makeWorkspaceRepo(source.work);
    await defaultGit(source.work, ["remote", "add", "origin", "https://x-access-token:leak-workspace@github.com/acme/workspace.git"]);
    return servicesFor(source, {
        capabilities: memoryCapabilitiesStore([
            {
                id: "gateway",
                kind: "endpoint",
                config: {
                    baseUrl: "https://me:leak-endpoint@llm.example.com/v1",
                    protocol: "openai",
                    apiKey: "leak-key",
                    headers: "anthropic-beta: tools-2026\nX-Portkey-Auth: leak-header\n# X-Old: leak-comment\nleak-loose-line",
                },
            } as Capability,
            { id: "plain", kind: "endpoint", config: { baseUrl: "http://10.0.0.5:11434", protocol: "openai", headers: "User-Agent: acme" } } as Capability,
            { id: "search", kind: "mcp", config: { url: "https://mcp.example.com/mcp?searchApiKey=leak-query&features=docs,web" } } as Capability,
        ]),
    });
};

test("a token in a remote, an address or an extra header stays out of the definition, and what went is listed with the host to sign in to", async () => {
    const { definition, omitted } = await deriveDefinition(await sandboxHoldingTokens());
    const toml = emitDefinitionToml(definition, omitted);
    expect(toml).not.toMatch(LEAKS);
    expect(definition.workspace).toEqual({ remote: "https://github.com/acme/workspace.git", ref: "main" });
    expect(definition.repositories.map(({ id, remote }) => [id, remote])).toEqual([
        ["app", "https://git.example.com:8443/acme/app.git"],
        ["named", "https://github.com/acme/named.git"],
        ["over-ssh", "git@github.com:acme/over-ssh.git"],
        ["ssh-url", "ssh://git@github.com/acme/ssh-url.git"],
    ]);
    expect(definition.capabilities).toEqual([
        { id: "gateway", kind: "endpoint", config: { baseUrl: "https://llm.example.com/v1", protocol: "openai", headers: "anthropic-beta: tools-2026" } },
        { id: "plain", kind: "endpoint", config: { baseUrl: "http://10.0.0.5:11434", protocol: "openai", headers: "User-Agent: acme" } },
        { id: "search", kind: "mcp", config: { url: "https://mcp.example.com/mcp?features=docs,web" } },
    ]);
    expect(omitted).toEqual([
        { subject: "The workspace itself", detail: expect.stringContaining("Sign in to github.com") },
        { subject: "Repository app", detail: expect.stringContaining("Sign in to git.example.com:8443") },
        { subject: "Repository named", detail: expect.stringContaining("Sign in to github.com") },
        { subject: "Connection gateway", detail: expect.stringMatching(/X-Portkey-Auth.*baseUrl/) },
        { subject: "Connection search", detail: expect.stringContaining("url") },
    ]);
});

test("a definition made without its tokens still arrives, and compares clean with one exported before they were left out", async () => {
    const source = await sandboxHoldingTokens();
    const { toml } = await createDefinitions(source).derive();
    const target = servicesFor(await makeRoots());
    const arrivals = createArrivals(target);
    const plan = await arrivals.plan(streamOf(toml), LIMIT);
    const connections = plan.items.filter((item) => item.group === "capability").map((item) => item.id);
    const report = await arrivals.apply({ token: plan.token, items: connections, includeSecrets: false });
    expect(report.failed).toEqual([]);
    expect(report.applied.map((entry) => entry.id)).toEqual(["capability:gateway", "capability:plain", "capability:search"]);
    expect((await target.capabilities.get("search"))?.config).toEqual({ url: "https://mcp.example.com/mcp?features=docs,web" });

    const before = toml
        .replace("https://git.example.com:8443", "https://deploy:leak-remote@git.example.com:8443")
        .replace("mcp?features", "mcp?searchApiKey=leak-query&features");
    expect(before).toMatch(LEAKS);
    expect((await createDefinitions(source).diff(before)).differences).toEqual([]);
});

test("the base is named exactly when the runner read its digest, and by its tag alone when it could not", async () => {
    const source = await makeRoots();
    const digest = `sha256:${"ab".repeat(32)}`;
    const sandbox = { ...testConfig.sandbox, baseImage: "ghcr.io/intentic/sandbox:stable", image: "intentic-sandbox-env-demo:abc" };
    const pinned = await deriveDefinition(servicesFor(source, { config: { ...testConfig, workspaceRoot: source.work, historyRoot: source.history, sandbox: { ...sandbox, baseDigest: digest } } }));
    expect(pinned.definition.environment.baseImage).toBe(`ghcr.io/intentic/sandbox:stable@${digest}`);
    const tagged = await deriveDefinition(servicesFor(source, { config: { ...testConfig, workspaceRoot: source.work, historyRoot: source.history, sandbox } }));
    expect(tagged.definition.environment.baseImage).toBe("ghcr.io/intentic/sandbox:stable");
});

test("plan → apply lands every piece through the native paths, and a re-plan marks them inapplicable", async () => {
    // Local repo standing in for the remote a definition would name.
    const upstream = await makeRoots();
    const upstreamDir = await makeRepo(upstream.work, "app");

    const target = await makeRoots();
    const sandboxSettings = memorySettingsStore();
    const targetServices = servicesFor(target, {
        git: { clone: gitClone },
        sandboxSettings,
    });
    const arrivals = createArrivals(targetServices);

    const toml = [
        "schemaVersion = 1",
        'secrets = ["OPENAI_API_KEY"]',
        "",
        "[environment]",
        "dockerfile = '''",
        "RUN apt-get install -y ffmpeg",
        "'''",
        "",
        "[environment.hardware]",
        "memoryMb = 1",
        "",
        "[settings]",
        "workspaceMap = true",
        "",
        "[[repositories]]",
        'id = "app"',
        `remote = ${JSON.stringify(upstreamDir)}`,
        'ref = "main"',
        "",
        "[[capabilities]]",
        'id = "linear"',
        'kind = "mcp"',
        'config = { url = "https://mcp.linear.app/sse" }',
        "",
    ].join("\n");

    const plan = await arrivals.plan(streamOf(toml), LIMIT);
    expect(plan.items.map((item) => [item.id, item.applicable])).toEqual([
        ["repo:app", true],
        ["environment", true],
        ["hardware", true],
        ["capability:linear", true],
        ["settings", true],
    ]);
    expect(plan.needsAction.map((action) => action.subject)).toEqual([
        "Approve and rebuild the environment",
        "Reconnect capabilities",
        "Enter secret values",
    ]);

    const report = await arrivals.apply({ token: plan.token, items: plan.items.map((item) => item.id), includeSecrets: false });
    expect(report.failed).toEqual([]);
    expect(report.applied.map((entry) => entry.id)).toEqual(["repo:app", "environment", "hardware", "capability:linear", "settings"]);

    // Checkout uses the daemon's shape: its real git dir lives under history, not work.
    expect(await readFile(join(target.work, "app/README.md"), "utf8")).toBe("# app\n");
    expect((await readFile(join(target.work, "app/.git"), "utf8")).trim().startsWith("gitdir:")).toBe(true);
    expect(existsSync(join(target.history, "gits/app"))).toBe(true);
    // The overlay lands as a draft for the approval gate, not as an approved custom section.
    expect(await readFile(join(target.work, ".intentic/config/environment.d/definition.Dockerfile"), "utf8")).toBe("RUN apt-get install -y ffmpeg\n");
    expect(existsSync(join(target.work, ".intentic/config/environment.custom.Dockerfile"))).toBe(false);
    expect(JSON.parse(await readFile(join(target.work, ".intentic/config/environment.hardware.json"), "utf8"))).toEqual({ memoryMb: 1 });
    // A landed capability is the manifest entry only, unauthenticated; settings merge over the defaults.
    expect((await targetServices.capabilities.get("linear"))?.kind).toBe("mcp");
    expect((await sandboxSettings.get()).workspaceMap).toBe(true);

    // A token is consumed on apply; using it again takes a new plan.
    await expect(arrivals.apply({ token: plan.token, items: [], includeSecrets: false })).rejects.toThrow(/no held arrival/);

    // Re-planning the same document marks already-landed items inapplicable; it never lands over them.
    const replan = await arrivals.plan(streamOf(toml), LIMIT);
    expect(replan.items.find((item) => item.id === "repo:app")?.applicable).toBe(false);
    expect(replan.items.find((item) => item.id === "capability:linear")?.applicable).toBe(false);
});

// Workspace repo: carries a sandbox's own way of working.

const workspaceToml = (remote: string): string => `schemaVersion = 1\n[workspace]\nremote = ${JSON.stringify(remote)}\nref = "main"\n`;

// A published workspace taken in by a target of its own, whose tree `prepare` fills before its baseline is marked.
const arriveWorkspace = async (publish?: (work: string) => Promise<void>, prepare?: (work: string) => Promise<void>) => {
    const remote = await publishedWorkspace(publish);
    const target = await makeRoots();
    await prepare?.(target.work);
    await makeWorkspaceRepo(target.work);
    const targetServices = servicesFor(target, {
        automations: fileAutomationsStore(join(target.work, automationsDocument.path), join(target.work, ".intentic/records/automation-runs.json")),
    });
    const arrivals = createArrivals(targetServices);
    const plan = await arrivals.plan(streamOf(workspaceToml(remote)), LIMIT);
    expect(plan.items.map((item) => [item.id, item.applicable])).toEqual([["workspace", true]]);
    const report = await arrivals.apply({ token: plan.token, items: ["workspace"], includeSecrets: false });
    return {
        remote,
        plan,
        report,
        services: targetServices,
        work: target.work,
        has: (path: string) => existsSync(join(target.work, path)),
        read: (path: string) => readFile(join(target.work, path), "utf8"),
    };
};

test("the workspace travels by reference: its content arrives, and everything in it that acts by itself arrives off", async () => {
    const { remote, plan, report, services: targetServices, has, read } = await arriveWorkspace();
    // Preview says only that things arrive switched off; it cannot know which things the tree carries yet.
    expect(plan.needsAction.map((action) => action.subject)).toEqual(["What the workspace brings arrives switched off"]);
    expect(report.failed).toEqual([]);

    expect(await read("notes.md")).toBe("workspace notes\n");
    expect(has(".intentic/config/skills/mine/SKILL.md")).toBe(true);
    // Settings and capabilities are their own checklist items; selecting workspace can't smuggle their copies in.
    expect(has(".intentic/config/settings.json")).toBe(false);
    expect(has(".intentic/config/capabilities.json")).toBe(false);

    // The automation the tree carried lands off; the scheduler fires enabled ones unattended.
    expect((await targetServices.automations.list()).map((automation) => [automation.id, automation.enabled])).toEqual([["nightly", false]]);
    // Workspace extension lands off: an absent enablement entry means enabled by default.
    expect(JSON.parse(await read(".intentic/config/extension-enablement.json"))).toEqual({ "acme.hello": false });
    // The overlay lands as a draft for the approval gate, not pre-approved.
    expect(has(".intentic/config/environment.custom.Dockerfile")).toBe(false);
    expect(await read(".intentic/config/environment.d/workspace.Dockerfile")).toBe("RUN apt-get install -y ffmpeg\n");
    expect(report.needsAction.map((action) => action.subject)).toEqual([
        "What the workspace brings arrives switched off",
        "Approve and rebuild the environment",
        "Turn on the automations you want",
        "Enable the workspace extensions you trust",
    ]);

    // A definition derived here now names the same remote.
    const { definition, omitted } = await deriveDefinition(targetServices);
    expect(definition.workspace).toEqual({ remote, ref: "main" });
    expect(omitted).toEqual([]);
});

test("a definition lands only on a workspace nobody has worked in: the exact baseline the daemon marked, or an unborn one it marked fresh", async () => {
    const planOf = async (work: string) =>
        (await createArrivals(servicesFor({ work, history: join(work, "../history") })).plan(streamOf(workspaceToml("https://example.com/w.git")), LIMIT)).items[0];
    const { work } = await makeRoots();
    await defaultGit(work, ["init", "-b", "main"]);
    expect(await planOf(work)).toMatchObject({ applicable: false, reason: expect.stringContaining("history of its own") });
    await defaultGit(work, ["config", ROOT_FRESH_CONFIG, "true"]);
    expect(await planOf(work)).toMatchObject({ applicable: true });

    await makeWorkspaceRepo(work);
    expect(await planOf(work)).toMatchObject({ applicable: true });
    await writeFile(join(work, "notes.md"), "mine\n");
    expect(await planOf(work)).toMatchObject({ applicable: false });
    // One commit past the baseline, clean again: the count of commits proves nothing, the marked one does.
    await defaultGit(work, ["add", "-A"]);
    await defaultGit(work, [...AUTHOR, "commit", "-q", "-m", "later"]);
    expect(await planOf(work)).toMatchObject({ applicable: false });

    // Published already: a definition lands beside a clone, never over it.
    await defaultGit(work, ["remote", "add", "origin", "https://example.com/mine.git"]);
    expect(await planOf(work)).toMatchObject({ applicable: false, reason: expect.stringContaining("already published at https://example.com/mine.git") });
});

test("the target keeps its own settings, connections and approved overlay when only the workspace is ticked", async () => {
    const own = {
        ".intentic/config/settings.json": '{"workspaceMap":false}\n',
        ".intentic/config/capabilities.json": '[{"id":"mine","kind":"mcp","config":{"url":"https://mine.example/mcp"}}]\n',
        ".intentic/config/environment.custom.Dockerfile": "RUN echo target-approved\n",
    };
    const { report, read } = await arriveWorkspace(undefined, async (work) => {
        await mkdir(join(work, ".intentic/config"), { recursive: true });
        await Promise.all(Object.entries(own).map(([path, text]) => writeFile(join(work, path), text)));
    });
    expect(report.failed).toEqual([]);
    for (const [path, text] of Object.entries(own)) {
        expect(await read(path)).toBe(text);
    }
    // The overlay it carried is still only a proposal.
    expect(await read(".intentic/config/environment.d/workspace.Dockerfile")).toBe("RUN apt-get install -y ffmpeg\n");
});

// The automations a workspace carries are read as the scheduler's store reads them: a file an older build wrote arrives
// converted rather than refusing the whole workspace, and whatever this build does not know rides along. A webhook token
// an old build kept in the manifest is a credential: a step would move it into the target's door store on its next boot,
// so it is dropped on the way in, whether or not anything had to be switched off.
test.each([
    [
        "an older shape is converted and switched off",
        // Named its model with the fields a build before 2026-09-07 wrote, and carries a key a newer one added.
        { id: "nightly", trigger: { kind: "schedule", cron: "0 9 * * *" }, prompt: "sweep", model: "claude-sonnet-4-6", enabled: true, note: "kept" },
        {
            id: "nightly",
            trigger: { kind: "schedule", cron: "0 9 * * *" },
            prompt: "sweep",
            models: [{ provider: "claude", model: "claude-sonnet-4-6" }],
            enabled: false,
            note: "kept",
        },
    ],
    [
        "an old webhook token never arrives",
        { id: "hook", trigger: { kind: "event", token: "the-source-webhook-secret" }, prompt: "triage", model: "claude-sonnet-4-6", enabled: false, note: "kept" },
        { id: "hook", trigger: { kind: "event" }, prompt: "triage", model: "claude-sonnet-4-6", enabled: false, note: "kept" },
    ],
])("the automations a workspace carries: %s", async (_what, carried, arrived) => {
    const { report, read } = await arriveWorkspace(async (work) => {
        await writeFile(join(work, automationsDocument.path), JSON.stringify([carried]));
    });
    expect(report.failed).toEqual([]);
    expect(JSON.parse(await read(automationsDocument.path))).toEqual([arrived]);
});

const MINE = '{"token":"mine"}\n';
const TOKEN = ".intentic/secrets/auth/token.json";

test.each<[string, (work: string) => Promise<void>, string]>([
    [
        "private state the root excludes",
        async (work) => {
            await mkdir(join(work, ".intentic/secrets/auth"), { recursive: true });
            await writeFile(join(work, TOKEN), '{"token":"foreign"}\n');
        },
        TOKEN,
    ],
    [
        "a top-level public/, which would serve its files at once",
        async (work) => {
            await mkdir(join(work, "public"));
            await writeFile(join(work, "public/index.html"), "hi\n");
        },
        "public/index.html",
    ],
    ["a symlink", (work) => symlink("notes.md", join(work, "linked-notes.md")), "120000"],
    ["an automations file that is not one", (work) => writeFile(join(work, automationsDocument.path), "not json\n"), "automations.json"],
    // Written back as it stands, still enabled, it would be a later build's to fire.
    [
        "an automation this build cannot read",
        (work) =>
            writeFile(
                join(work, automationsDocument.path),
                JSON.stringify([{ id: "later", trigger: { kind: "a-later-build", every: "dawn" }, prompt: "sweep", enabled: true }]),
            ),
        "automations.json",
    ],
])("a workspace carrying %s is refused before anything of it lands", async (_what, publish, named) => {
    const { report, has, read, work } = await arriveWorkspace(publish, async (tree) => {
        await mkdir(join(tree, ".intentic/secrets/auth"), { recursive: true });
        await writeFile(join(tree, TOKEN), MINE);
    });
    expect(report.applied).toEqual([]);
    expect(report.failed[0]?.error).toContain(named);
    expect(has("notes.md")).toBe(false);
    expect(await read(TOKEN)).toBe(MINE);
    expect(await workspaceRemoteUrl(work)).toBeUndefined();
});

test("publishing pushes the workspace and names its remote; a push that fails leaves it unpublished", async () => {
    const { work, history } = await makeRoots();
    await makeWorkspaceRepo(work);
    const publisher = servicesFor({ work, history });
    await expect(publishWorkspace(publisher, { remote: join(history, "nowhere.git") })).rejects.toThrow(WorkspaceRemoteError);
    expect(await workspaceRemoteUrl(work)).toBeUndefined();

    const bare = join(history, "workspace.git");
    await defaultGit(history, ["init", "--bare", "-q", "-b", "main", bare]);
    expect(await publishWorkspace(publisher, { remote: bare })).toEqual({ remote: bare, branch: "main", created: false });
    expect((await defaultGit(bare, ["rev-parse", "main"])).stdout).toBe((await defaultGit(work, ["rev-parse", "HEAD"])).stdout);
    await expect(publishWorkspace(publisher, { remote: bare })).rejects.toThrow(/already published/);
});

test("hardware this sandbox does not have is said before anything lands, and what it already asks for is not replaced", async () => {
    const target = await makeRoots();
    const arrivals = createArrivals(servicesFor(target));
    const elsewhere = process.arch === "arm64" ? "x64" : "arm64";
    const toml = `schemaVersion = 1\n[environment.hardware]\nprocessor = "${elsewhere}"\n`;
    const plan = await arrivals.plan(streamOf(toml), LIMIT);
    expect(plan.needsAction).toEqual([{ subject: "Hardware this sandbox does not have", detail: expect.stringContaining(`(${elsewhere})`) }]);

    await mkdir(join(target.work, ".intentic/config"), { recursive: true });
    await writeFile(join(target.work, ".intentic/config/environment.hardware.json"), JSON.stringify({ gpu: true }));
    expect((await arrivals.plan(streamOf(toml), LIMIT)).items).toMatchObject([{ id: "hardware", applicable: false, reason: "this sandbox already asks a computer for a GPU" }]);
});
