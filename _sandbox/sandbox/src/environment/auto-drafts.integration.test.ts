import { mkdtempSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EnvironmentDrift, RuntimeInstall } from "@intentic/sandbox-contract/schemas/environment";
import { readWorkspaceFile, writeWorkspaceFile } from "../workspace/files/workspace-files.js";
import { AUTO_MARKER, customPathOf, draftFileName, draftsDirOf, named, synthesizeAutoDrafts } from "./auto-drafts.js";

// No Nix profile provides a tool here, whatever /nix the machine running the suite holds (nix/nix-profile.ts).
process.env["INTENTIC_NIX_ROOT"] = mkdtempSync(join(tmpdir(), "auto-drafts-no-nix-"));

const workspace = () => {
    const root = mkdtempSync(join(tmpdir(), "auto-drafts-"));
    return { workspace: { root }, files: { read: readWorkspaceFile, write: writeWorkspaceFile } };
};

const entry = (over: Partial<RuntimeInstall> = {}): RuntimeInstall => ({
    tool: "p7zip-full",
    kind: "apt",
    sessions: ["s1", "s2"],
    commands: ["apt-get install -y p7zip-full"],
    firstAt: Date.parse("2026-08-15T00:00:00Z"),
    lastAt: Date.parse("2026-08-25T00:00:00Z"),
    count: 3,
    ...over,
});

const DRIFT: EnvironmentDrift = { bornAt: 0, at: 0, apt: ["p7zip-full"], paths: [] };
const draftPath = (root: string) => join(draftsDirOf(root), "p7zip-full.Dockerfile");

// Frozen: the hash the owner reviews must not move under them, whoever wrote the draft.
test("a recurring install the container has earns a draft, and one already there is never rewritten", async () => {
    const deps = workspace();
    const { root } = deps.workspace;
    expect(await synthesizeAutoDrafts(deps, { installs: [entry()] }, DRIFT)).toEqual(["p7zip-full"]);
    const content = await readWorkspaceFile(draftPath(root));
    expect(content).toStartWith(`${AUTO_MARKER} p7zip-full\n`);
    expect(content).toContain("apt-get install -y --no-install-recommends p7zip-full");
    expect(await synthesizeAutoDrafts(deps, { installs: [entry({ sessions: ["s1", "s2", "s3"] })] }, DRIFT)).toEqual([]);
    expect(await readWorkspaceFile(draftPath(root))).toBe(content);
    await writeWorkspaceFile(draftPath(root), "RUN apt-get install -y p7zip-full p7zip-rar\n");
    expect(await synthesizeAutoDrafts(deps, { installs: [entry()] }, DRIFT)).toEqual([]);
    expect(await readWorkspaceFile(draftPath(root))).toContain("p7zip-rar");
});

test.each<[string, RuntimeInstall, EnvironmentDrift, string]>([
    ["one session is an experiment, not a habit", entry({ sessions: ["s1"] }), DRIFT, ""],
    ["the ledger says installed, the container disagrees", entry(), { ...DRIFT, apt: [] }, ""],
    ["the owner declined it", entry({ declinedAt: 1 }), DRIFT, ""],
    // `environment install` proposed its own step when it was asked for: a second, frozen one would shadow it.
    ["it was asked for by name", entry({ explicitAt: 1 }), DRIFT, ""],
    ["its kind has no mechanical step", entry({ kind: "pip", tool: "pillow" }), { ...DRIFT, paths: ["/usr/local/lib/python3/pillow"] }, ""],
    ["the custom section already bakes it", entry(), DRIFT, "# ---- p7zip ----\nRUN apt-get install -y p7zip-full\n"],
])("no draft when %s", async (_reason, install, drift, custom) => {
    const deps = workspace();
    await writeWorkspaceFile(customPathOf(deps.workspace.root), custom);
    expect(await synthesizeAutoDrafts(deps, { installs: [install] }, drift)).toEqual([]);
    expect(await readdir(draftsDirOf(deps.workspace.root)).catch(() => [])).toEqual([]);
});

test("a step names a package pinned or not, never inside a longer name, and regex syntax in a name is literal", () => {
    expect(named("RUN npm install -g @opencode/cli@2.1.4", "@opencode/cli")).toBe(true);
    expect(named("RUN npm install -g @opencode/cli-linux-x64@2.1.4", "@opencode/cli")).toBe(false);
    for (const tool of ["g++", "tool[", "tool(foo)", "tool.*", String.raw`tool\name`]) {
        expect(named(`RUN install ${tool}`, tool)).toBe(true);
        expect(named(`RUN install prefix-${tool}-suffix toolZZ toolname`, tool)).toBe(false);
    }
});

test("a draft's file name is deterministic and stays in its folder", () => {
    expect(draftFileName("x86_64-pc-windows-msvc")).toBe("x86_64-pc-windows-msvc.Dockerfile");
    expect(draftFileName("@openai/codex")).toBe("openai-codex.Dockerfile");
    expect(draftFileName("../../etc/passwd")).toBe("etc-passwd.Dockerfile");
    expect(draftFileName("///")).toBeUndefined();
});
