import { mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pollUntil } from "@intentic/base/async";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { readWorkspaceFile } from "../../workspace/files/workspace-files.js";
import { workspaceExtensionsRoot } from "../extension-dirs.js";
import { approveExtension } from "./extension-approvals.js";
import { writeExtensionEnablement } from "./extension-enablement.js";
import { startTerminalPathSync, terminalPathBody } from "./terminal-path-sync.js";

const manifest = (name: string, bin: string) => ({
    publisher: "acme",
    name,
    version: "1.0.0",
    engines: { intentic: "^0.2.0" },
    contributes: { bin },
});

const writeManifest = async (dir: string, body: object): Promise<void> => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "intentic-extension.json"), JSON.stringify(body));
};

const silent = { warn: (): void => undefined };

test("the body puts each dir before its separator, so an empty one leaves PATH as it was", () => {
    expect(terminalPathBody(["/opt/extensions/discord/bin", "/srv/workspace-extensions/windows-apps/bin"])).toBe(
        "/opt/extensions/discord/bin:/srv/workspace-extensions/windows-apps/bin:",
    );
    expect(terminalPathBody([])).toBe("");
    // PATH cannot hold these, and a relative one would resolve against wherever the shell stands.
    expect(terminalPathBody(["/a:b/bin", "/c\n/bin", "bin", ""])).toBe("");
});

// What a person's next terminal puts in front of PATH follows the same inventory a turn's PATH is read from: an
// extension switched off, or one in the workspace the owner has not approved, is on neither.
test("the file holds the enabled extensions' bin dirs, and follows a switch and an approval as they are written", async () => {
    const root = mkdtempSync(join(tmpdir(), "terminal-path-work-"));
    const baked = mkdtempSync(join(tmpdir(), "terminal-path-baked-"));
    const historyRoot = `${root}-history`;
    const file = join(mkdtempSync(join(tmpdir(), "terminal-path-run-")), "terminal", "extension-path");
    await writeManifest(join(baked, "acme.voice"), manifest("voice", "bin"));
    await writeManifest(join(workspaceExtensionsRoot(root), "apps"), manifest("apps", "tools"));
    const host = unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        config: { ...testConfig, extensionsDir: baked, historyRoot },
    });
    const holds = async (body: string): Promise<boolean> =>
        pollUntil(async () => (await readFile(file, "utf8").catch(() => undefined)) === body, { intervalMs: 10, timeoutMs: 5_000 });

    const stop = startTerminalPathSync(host, silent, { file, debounceMs: 0 });
    try {
        // The workspace one waits for its approval.
        expect(await holds(`${join(baked, "acme.voice", "bin")}:`)).toBe(true);

        await approveExtension(historyRoot, "acme.apps", ExtensionManifestSchema.parse(manifest("apps", "tools")));
        expect(await holds(`${join(baked, "acme.voice", "bin")}:${join(workspaceExtensionsRoot(root), "apps", "tools")}:`)).toBe(true);

        await writeExtensionEnablement(root, "acme.voice", false);
        expect(await holds(`${join(workspaceExtensionsRoot(root), "apps", "tools")}:`)).toBe(true);
    } finally {
        stop();
    }
});
