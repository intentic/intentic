import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Services } from "../composition.js";
import { unstubbed } from "@intentic/testing";
import { testConfig } from "../env.config.testing.js";
import { extensionDir } from "../capabilities/extension-dirs.js";
import { extensionSecretsDocument, fileSecretVault, type SecretVault } from "../capabilities/credentials/secret-vault.js";
import { readWorkspaceFile } from "../workspace/files/workspace-files.js";
import { extensionEnvOf } from "./extension-env.js";
import { writeExtension } from "./extensions-slice.testing.js";
import { writeExtensionSettings } from "./extension-settings.js";

// Vault sits off the workspace root under AGENT_AUTH_DIR, matching production.
// Tests assert the round trip a secret setting takes: split out, rehydrated, then handed to the shell as env.
const newVault = (): SecretVault => fileSecretVault(extensionSecretsDocument, join(mkdtempSync(join(tmpdir(), "ext-vault-")), "extension-secrets.json"));

// Services stub exposing only what extensionEnvOf touches: capabilities, files.read, workspace.root, the settings
// vault, a no-op logger.
const stubServices = (root: string, vault: SecretVault, capabilities: Capability[]): Services =>
    unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => capabilities }),
        config: { ...testConfig, extensionsDir: "" },
        extensionSecretVault: vault,
        logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }),
    });

test("the shell gets an env var for each setting that names one and holds a value, a secret kept in the vault and an emptied one gone", async () => {
    const root = mkdtempSync(join(tmpdir(), "ext-env-"));
    writeExtension(extensionDir(root, "acme.tap"), {
        name: "tap",
        contributes: {
            settings: [
                { key: "token", type: "string", title: "Token", secret: true, env: "ACME_TOKEN" },
                { key: "region", type: "string", title: "Region", env: "ACME_REGION" },
                { key: "zone", type: "string", title: "Zone", env: "ACME_ZONE" },
                { key: "verbose", type: "boolean", title: "Verbose" },
            ],
        },
    });
    const vault = newVault();
    const services = stubServices(root, vault, [{ id: "acme.tap", kind: "extension", config: { url: "https://x/y.git", ref: "a".repeat(40) } }]);
    await writeExtensionSettings(root, vault, "acme.tap", { token: "s3cr3t", region: "eu", verbose: true }, new Set(["token"]));
    expect(await vault.get("acme.tap")).toEqual({ token: "s3cr3t" });
    expect(JSON.parse(await readFile(join(root, ".intentic/config/extension-settings.json"), "utf8"))).toEqual({ "acme.tap": { region: "eu", verbose: true } });
    expect(await extensionEnvOf(services)).toEqual({ ACME_TOKEN: "s3cr3t", ACME_REGION: "eu" });

    await writeExtensionSettings(root, vault, "acme.tap", { token: "" }, new Set(["token"]));
    expect(await extensionEnvOf(services)).toEqual({});
});
