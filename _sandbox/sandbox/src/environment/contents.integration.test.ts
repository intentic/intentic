import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { writeWorkspaceFile } from "../workspace/files/workspace-files.js";
import { readEnvironmentContents } from "./contents.js";
import { environmentServices } from "./environment-services.testing.js";
import { proposalPath } from "./environment.js";
import { composeEnvironment, customPath } from "./overlay.js";

// Real files, capabilities and probes: a version is asserted on `node` alone, which is guaranteed here.

// A block whose command is guaranteed present (node) and one whose command cannot be.
const CUSTOM = `# ---- node-tools ----
# Reads the workspace's package manifests. Needed because the release script parses them before it tags.
RUN echo pretend-install && node --version

# ---- absent-tool ----
# A tool nothing has installed yet.
RUN apt-get install -y definitely-not-a-real-command-9z
`;

test("groups what the owner approved, names it, and reads its version off the tool itself", async () => {
    const services = environmentServices();
    await writeWorkspaceFile(customPath(services), CUSTOM);

    const { items } = await readEnvironmentContents(services);
    const custom = items.filter((item) => item.origin === "custom");
    expect(custom.map((item) => item.name)).toEqual(["Node tools", "Absent tool"]);

    const present = custom[0];
    expect(present?.state).toBe("active");
    expect(present?.tools.map((tool) => tool.name)).toContain("node");
    // Whatever the `node` on PATH answers, which is the binary the probe reads.
    const { stdout } = await promisify(execFile)("node", ["--version"]);
    expect(present?.tools.find((tool) => tool.name === "node")?.version).toBe(stdout.trim().slice(1));
    expect(present?.purpose).toBe("Reads the workspace's package manifests.");
    // The whole comment, not comment-minus-purpose, so the opening sentence is never drawn twice.
    expect(present?.detail).toStartWith("Reads the workspace's package manifests. Needed because");
    // The recipe explains node, so the image's own row for it is left out.
    expect(items.filter((item) => item.tools.some((tool) => tool.name === "node"))).toHaveLength(1);
    expect(present?.commands).toBe("RUN echo pretend-install && node --version");

    // A stock container wanting this overlay waits for a rebuild, and the block whose command nothing answers is what waits.
    expect(custom[1]?.state).toBe("after-rebuild");
    expect(custom[1]?.tools).toEqual([]);
});

// The same container after the rebuild that carried both blocks. A block counted as waiting whenever its command did not
// answer, a tool off PATH waited forever under a card that said nothing was pending, and the card drew a sentence for
// that impossible state (2026-10). Waiting now needs a rebuild to be pending, and the running build not to carry it.
test("a block the running build carries is active, however its command answers, and only a pending block waits", async () => {
    const before = environmentServices();
    await writeWorkspaceFile(customPath(before), CUSTOM);
    const built = (await composeEnvironment(before))!;
    const rebuilt = { ...environmentServices({ environmentHash: built.hash }), workspace: before.workspace, runtimeInstalls: before.runtimeInstalls };

    const states = async (): Promise<Record<string, string>> =>
        Object.fromEntries((await readEnvironmentContents(rebuilt)).items.filter((item) => item.origin === "custom").map((item) => [item.name, item.state]));
    expect(await states()).toEqual({ "Node tools": "active", "Absent tool": "active" });

    // Another block approved since: only it waits, while what the build carries stays active.
    await writeWorkspaceFile(customPath(rebuilt), `${CUSTOM}\n# ---- later-tool ----\nRUN apt-get install -y another-missing-command-7q\n`);
    expect(await states()).toEqual({ "Node tools": "active", "Absent tool": "active", "Later tool": "after-rebuild" });
});

test("a proposal's new blocks are marked as the decision the owner has not made yet", async () => {
    const services = environmentServices();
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
    const services = environmentServices();
    await writeWorkspaceFile(customPath(services), "# ---- zcode ----\nRUN echo old\n\n# ---- zcode ----\nRUN echo old\n");
    await writeWorkspaceFile(proposalPath(services), "# ---- zcode ----\nRUN echo new\n");
    const { items } = await readEnvironmentContents(services);
    expect(items.filter((item) => item.name === "Zcode").map((item) => item.state)).toEqual(["awaiting-approval"]);
    // The staples every sandbox ships with stay listed beside it, each only because its command answers.
    const base = items.filter((item) => item.origin === "base");
    expect(base.map((item) => item.name)).toContain("Node.js");
    expect(base.every((item) => item.tools.length === 1 && item.state === "active")).toBe(true);
});

test("a capability's fragment is attributed to the capability that pulled it in", async () => {
    const services = environmentServices({}, [{ id: "postgres", kind: "cli", config: { provider: "postgres", host: "db", user: "u", database: "d" } }]);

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
    const services = environmentServices();
    await writeWorkspaceFile(customPath(services), "# ---- rust ----\n# The desktop app's toolchain.\nRUN curl -fsSL https://sh.rustup.rs | sh -s -- -y\n");

    const cache = (await readEnvironmentContents(services)).items.filter((item) => item.id === "base:rust-cache");
    expect(cache).toMatchObject([{ name: "Rust cache", origin: "base", originLabel: "comes with the Rust toolchain" }]);
    expect(cache[0]?.purpose).toContain("compiler cache");
    expect(cache[0]).not.toHaveProperty("block");
});

test("a prefix-installed npm module is active when its manifest is on disk", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "cursor-sdk-"));
    const manifestDir = join(prefix, "node_modules", "@cursor", "sdk");
    mkdirSync(manifestDir, { recursive: true });
    writeFileSync(join(manifestDir, "package.json"), JSON.stringify({ version: "1.0.31" }));
    const services = environmentServices();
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

test("an apt package named for no command it ships is active when dpkg has it installed", async () => {
    const services = environmentServices();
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
