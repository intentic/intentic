import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { memorySecretVault } from "../capabilities/capabilities-slice.testing.js";
import type { ExtensionsSlice } from "./extensions-slice.js";

// The extensions slice as route suites stand it up (harness/route-services.testing.ts). Not part of the build.

export const extensionsSliceFake = () =>
    ({
        // Host simply not running, the honest default: extensions read `statusOf` per row, `/x` answers 503, no token
        // verifies. Real behaviour is covered by its own integration suite.
        extensionBackend: {
            start: async () => {},
            restart: () => {},
            respawn: async () => {},
            stop: () => {},
            status: () => ({ state: "stopped", extensions: [] }),
            onStateChange: () => () => {},
            statusOf: () => undefined,
            proxyTarget: () => undefined,
            isToolPath: () => false,
            verifyExtensionToken: () => undefined,
            grantFor: (extension) => `extension-token-${extension.id}`,
            startAgain: async () => false,
        },
        // Read while composing every turn's environment, not just by settings routes, so it's a fake, not unstubbed.
        extensionSecretVault: memorySecretVault(),
    }) satisfies Partial<ExtensionsSlice>;

// One extension on disk at `dir`: its manifest over the least one needs, and what files its suite names beside it.
export const writeExtension = (dir: string, manifest: object, files: Readonly<Record<string, string>> = {}): void => {
    const written = { publisher: "acme", version: "1.0.0", engines: { intentic: "^2.0.0" }, ...manifest };
    for (const [path, body] of Object.entries({ ...files, "intentic-extension.json": JSON.stringify(written) })) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), body);
    }
};

// A folder of extensions as the image bakes one (`config.extensionsDir`), each in a directory of its name.
export const bakedExtensions = (manifests: Readonly<Record<string, object>>): string => {
    const root = mkdtempSync(join(tmpdir(), "baked-extensions-"));
    for (const [name, manifest] of Object.entries(manifests)) {
        writeExtension(join(root, name), { name, ...manifest });
    }
    return root;
};
