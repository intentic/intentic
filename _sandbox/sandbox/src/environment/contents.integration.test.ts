import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { repoRoot } from "@intentic/constants/node";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { DEFAULT_PRIVACY_SHIELD } from "@intentic/sandbox-contract/schemas/privacy";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { environmentSourcesOf } from "../environment-composers.js";
import { readWorkspaceFile, removeWorkspacePath, writeWorkspaceFile } from "../workspace/files/workspace-files.js";
import { readEnvironmentContents } from "./contents.js";
import { proposalPath } from "./environment.js";
import { composeEnvironment, customPath } from "./overlay.js";
import { fileRuntimeInstallsStore } from "./runtime-installs.js";
import { clearVersionCache } from "./version-probe.js";
import { PROVIDER_MODULES } from "../runtimes/runtime-table.js";

// End-to-end with real files, capabilities, and probes; asserts versions only on `node` (guaranteed present here),
// everything else by name and grouping, never a version number.

const EXTENSIONS_DIR = join(repoRoot(import.meta.url), "_extensions");

// A Nix profile root that holds none, so the card lists no profile row from the /nix of whatever machine runs the suite
// (environment.integration.test.ts has the test with a profile).
process.env["INTENTIC_NIX_ROOT"] = mkdtempSync(join(tmpdir(), "contents-no-nix-"));

const execFileAsync = promisify(execFile);

// The expected version is whatever the `node` on PATH answers, which is the binary the probe reads, not the runner's own.
const nodeVersion = async (): Promise<string> => (await execFileAsync("node", ["--version"])).stdout.trim().slice(1);

const stubServices = (capabilities: Capability[] = [], environmentHash = ""): Services => {
    const services: Services = unstubbed<Services>("services", {
        // The real fragment sources over these very services, as composition.ts fills the port.
        environmentSources: environmentSourcesOf(() => services),
        // The real module list: which packs a connected provider wants is each module's own answer.
        providerModules: PROVIDER_MODULES,
        config: unstubbed<Services["config"]>("config", {
            sandbox: {
                profile: "container",
                port: 8787,
                host: "0.0.0.0",
                publicUrl: "",
                vm: false,
                grant: "",
                allowUnauthenticated: false,
                environmentHash,
                name: "intentic-sandbox-demo",
                image: "",
                baseImage: "",
                baseDigest: "",
                channel: "",
                previousImage: "",
                definitionSeed: "",
                devRoot: undefined,
                manager: undefined,
                composeCredentials: undefined,
                prewarm: false,
                projectDir: "",
            },
            extensionsDir: EXTENSIONS_DIR,
            openaiApiKey: "",
        }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: mkdtempSync(join(tmpdir(), "contents-")) }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile, write: writeWorkspaceFile, remove: removeWorkspacePath }),
        // Composing keeps a record of each overlay, which is how a block is known to be in the running build.
        runtimeInstalls: fileRuntimeInstallsStore(join(mkdtempSync(join(tmpdir(), "contents-ledger-")), "runtime-installs.json")),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => capabilities }),
        authRoot: mkdtempSync(join(tmpdir(), "contents-auth-")),
        // Composing reads the shield's policy for its readers' pack (privacy-pack.ts): the default, off, so none rides along.
        privacyShield: unstubbed<Services["privacyShield"]>("privacyShield", { policy: async () => ({ ...DEFAULT_PRIVACY_SHIELD }) }),
        openCode: unstubbed<Services["openCode"]>("openCode", { connected: async () => false }),
    });
    return services;
};

// A block whose command is guaranteed present (node) and one whose command cannot be.
const CUSTOM = `# ---- node-tools ----
# Reads the workspace's package manifests. Needed because the release script parses them before it tags.
RUN echo pretend-install && node --version

# ---- absent-tool ----
# A tool nothing has installed yet.
RUN apt-get install -y definitely-not-a-real-command-9z
`;

test("groups what the owner approved, names it, and reads its version off the tool itself", async () => {
    clearVersionCache();
    const services = stubServices();
    await writeWorkspaceFile(customPath(services), CUSTOM);

    const { items } = await readEnvironmentContents(services);
    const custom = items.filter((item) => item.origin === "custom");
    expect(custom.map((item) => item.name)).toEqual(["Node tools", "Absent tool"]);

    const present = custom[0];
    expect(present?.state).toBe("active");
    expect(present?.tools.map((tool) => tool.name)).toContain("node");
    expect(present?.tools.find((tool) => tool.name === "node")?.version).toBe(await nodeVersion());
    expect(present?.purpose?.length).toBeGreaterThan(0);
    // `detail` carries the whole comment, not comment-minus-purpose, avoiding a doubled opening sentence.
    expect(present?.detail?.startsWith(present?.purpose ?? "")).toBe(true);
    expect(present?.detail?.length ?? 0).toBeGreaterThan(present?.purpose?.length ?? 0);
    expect(present?.commands).toBe("RUN echo pretend-install && node --version");

    // A stock container wanting this overlay waits for a rebuild, and the block whose command nothing answers is what waits.
    expect(custom[1]?.state).toBe("after-rebuild");
    expect(custom[1]?.tools).toEqual([]);
});

// The same container after the rebuild that carried both blocks. A block counted as waiting whenever its command did not
// answer, a tool off PATH waited forever under a card that said nothing was pending, and the card drew a sentence for
// that impossible state (2026-10). Waiting now needs a rebuild to be pending, and the running build not to carry it.
test("a block the running build carries is active, however its command answers, and only a pending block waits", async () => {
    clearVersionCache();
    const before = stubServices();
    await writeWorkspaceFile(customPath(before), CUSTOM);
    const built = (await composeEnvironment(before))!;
    const rebuilt = { ...stubServices([], built.hash), workspace: before.workspace, runtimeInstalls: before.runtimeInstalls };

    const states = async (): Promise<Record<string, string>> =>
        Object.fromEntries((await readEnvironmentContents(rebuilt)).items.filter((item) => item.origin === "custom").map((item) => [item.name, item.state]));
    expect(await states()).toEqual({ "Node tools": "active", "Absent tool": "active" });

    // Another block approved since: only it waits, while what the build carries stays active.
    await writeWorkspaceFile(customPath(rebuilt), `${CUSTOM}\n# ---- later-tool ----\nRUN apt-get install -y another-missing-command-7q\n`);
    expect(await states()).toEqual({ "Node tools": "active", "Absent tool": "active", "Later tool": "after-rebuild" });
});

test("a proposal's new blocks are marked as the decision the owner has not made yet", async () => {
    clearVersionCache();
    const services = stubServices();
    await writeWorkspaceFile(customPath(services), CUSTOM);
    // A proposal carries the approved section forward and appends what the agent is asking for.
    await writeWorkspaceFile(proposalPath(services), `${CUSTOM}\n# ---- asked-for ----\n# Something new.\nRUN true\n`);

    const { items } = await readEnvironmentContents(services);
    const awaiting = items.filter((item) => item.state === "awaiting-approval");
    expect(awaiting.map((item) => item.name)).toEqual(["Asked for"]);
    // Every agent-asked row, approved or waiting, names the block the owner can take out; a staple names none.
    expect(items.filter((item) => item.origin === "custom").map((item) => item.block)).toEqual(["node-tools", "absent-tool", "asked-for"]);
    expect(items.filter((item) => item.origin !== "custom" && "block" in item)).toEqual([]);
    // Carried-forward blocks are not re-offered for approval; only the new ones are.
    expect(items.filter((item) => item.name === "Node tools").map((item) => item.state)).toEqual(["active"]);
});

test("a replacement is one pending row, even when an older file repeated its tool", async () => {
    const services = stubServices();
    await writeWorkspaceFile(customPath(services), "# ---- zcode ----\nRUN echo old\n\n# ---- zcode ----\nRUN echo old\n");
    await writeWorkspaceFile(proposalPath(services), "# ---- zcode ----\nRUN echo new\n");
    const { items } = await readEnvironmentContents(services);
    expect(items.filter((item) => item.name === "Zcode").map((item) => item.state)).toEqual(["awaiting-approval"]);
});

test("a capability's fragment is attributed to the capability that pulled it in", async () => {
    clearVersionCache();
    const services = stubServices([{ id: "postgres", kind: "cli", config: { provider: "postgres", host: "db", user: "u", database: "d" } }]);

    const { items } = await readEnvironmentContents(services);
    const fromCapability = items.filter((item) => item.origin === "capability");
    expect(fromCapability.length).toBeGreaterThan(0);
    expect(fromCapability.every((item) => item.originLabel === "postgres capability")).toBe(true);
    // And which kind of thing it was, so the editor sends the reader to the place that turns it off.
    expect(fromCapability.every((item) => item.source === "capability")).toBe(true);
    // A capability's cost goes with the capability, never through Remove.
    expect(fromCapability.some((item) => "block" in item)).toBe(false);
});

// The compiler cache rides with Rust (rust-cache-pack.ts): nobody's decision, so no Remove and nothing to turn off.
test("a recipe that installs Rust lists the Rust compiler cache as coming with it", async () => {
    clearVersionCache();
    const services = stubServices();
    await writeWorkspaceFile(customPath(services), "# ---- rust ----\n# The desktop app's toolchain.\nRUN curl -fsSL https://sh.rustup.rs | sh -s -- -y\n");

    const cache = (await readEnvironmentContents(services)).items.filter((item) => item.id === "base:rust-cache");
    expect(cache).toMatchObject([{ name: "Rust cache", origin: "base", originLabel: "comes with the Rust toolchain" }]);
    expect(cache[0]?.purpose).toContain("compiler cache");
    expect(cache[0]).not.toHaveProperty("block");
});

test("the staples every sandbox ships with are listed, and only where the command answers", async () => {
    clearVersionCache();
    const { items } = await readEnvironmentContents(stubServices());
    const base = items.filter((item) => item.origin === "base");
    expect(base.map((item) => item.name)).toContain("Node.js");
    expect(base.every((item) => item.tools.length === 1 && item.state === "active")).toBe(true);
});

// Playwright's browser is never on PATH; it has to be found where the daemon's own playwright launches it.
test("Chromium is listed where playwright installed it, not only where PATH has one", async () => {
    const { chromium } = await import("playwright").catch(() => ({ chromium: undefined }));
    const path = chromium?.executablePath();
    if (path === undefined || !existsSync(path)) {
        return;
    }
    clearVersionCache();
    const { items } = await readEnvironmentContents(stubServices());
    const browser = items.find((item) => item.id === "base:chromium");
    expect(browser?.tools[0]?.name).toBe("chromium");
    expect(browser?.tools[0]?.version).toMatch(/^\d+\.\d+/);
});

test("a prefix-installed npm module is active when its manifest is on disk", async () => {
    clearVersionCache();
    const prefix = mkdtempSync(join(tmpdir(), "cursor-sdk-"));
    const manifestDir = join(prefix, "node_modules", "@cursor", "sdk");
    mkdirSync(manifestDir, { recursive: true });
    writeFileSync(join(manifestDir, "package.json"), JSON.stringify({ version: "1.0.31" }));
    const services = stubServices();
    await writeWorkspaceFile(
        customPath(services),
        `# ---- cursor ----
# Cursor's agent runtime, loaded in process.
RUN npm install --prefix ${prefix} --no-save @cursor/sdk@1.0.31 && node -e "require('${manifestDir}/package.json')"
`,
    );

    const { items } = await readEnvironmentContents(services);
    const cursor = items.find((item) => item.name === "Cursor");
    expect(cursor?.state).toBe("active");
    expect(cursor?.tools).toEqual([{ name: "@cursor/sdk", version: "1.0.31" }]);
});

test("a staple the recipe already explains is not listed twice", async () => {
    clearVersionCache();
    const services = stubServices();
    await writeWorkspaceFile(customPath(services), CUSTOM);

    const { items } = await readEnvironmentContents(services);
    expect(items.filter((item) => item.tools.some((tool) => tool.name === "node")).map((item) => item.origin)).toEqual(["custom"]);
});

test("an apt package named for no command it ships is active when dpkg has it installed", async () => {
    clearVersionCache();
    const services = stubServices();
    // ca-certificates is in every sandbox image and puts no command of that name on PATH, like imagemagick or sysstat.
    await writeWorkspaceFile(
        customPath(services),
        `# ---- certs ----
# Trusted roots.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates
`,
    );

    const { items } = await readEnvironmentContents(services);
    const certs = items.find((item) => item.id === "custom:certs");
    expect(certs?.state).toBe("active");
    expect(certs?.tools.map((tool) => tool.name)).toEqual(["ca-certificates"]);
});
