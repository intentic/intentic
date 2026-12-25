import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { DEFAULT_PRIVACY_SHIELD } from "@intentic/sandbox-contract/schemas/privacy";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { environmentSourcesOf } from "../environment-composers.js";
import { PROVIDER_MODULES } from "../runtimes/runtime-table.js";
import { readWorkspaceFile, removeWorkspacePath, writeWorkspaceFile } from "../workspace/files/workspace-files.js";
import { fileRuntimeInstallsStore, runtimeInstallsDocument } from "./runtime-installs.js";

// No base image bakes a pack and no Nix profile provides a tool in a suite that composes, whatever /opt/packs and /nix the
// machine running it holds.
process.env["INTENTIC_PACK_STAMPS_DIR"] = mkdtempSync(join(tmpdir(), "environment-stamps-"));
process.env["INTENTIC_NIX_ROOT"] = mkdtempSync(join(tmpdir(), "environment-no-nix-"));

/**
 * What the environment reads of a sandbox, over real files in a workspace of its own: the real fragment sources, ledger
 * and composer, no provider signed in, the privacy shield at its default. `sandbox` is what the runner stamped.
 */
export const environmentServices = (sandbox: Partial<Services["config"]["sandbox"]> = {}, capabilities: readonly Capability[] = []): Services => {
    const root = mkdtempSync(join(tmpdir(), "environment-"));
    const services: Services = unstubbed<Services>("services", {
        environmentSources: environmentSourcesOf(() => services),
        providerModules: PROVIDER_MODULES,
        config: { ...testConfig, sandbox: { ...testConfig.sandbox, name: "intentic-sandbox-demo", ...sandbox } },
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile, write: writeWorkspaceFile, remove: removeWorkspacePath }),
        runtimeInstalls: fileRuntimeInstallsStore(join(root, runtimeInstallsDocument.path)),
        logger: unstubbed<Services["logger"]>("logger", { info: () => undefined, warn: () => undefined }),
        // Titles the card names installing sessions by; s1 is known, every other id is not.
        agents: unstubbed<Services["agents"]>("agents", {
            get: (id: string) =>
                id === "s1" ? unstubbed<NonNullable<ReturnType<Services["agents"]["get"]>>>("summary", { title: "Cross-build the ic binaries" }) : undefined,
        }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [...capabilities] }),
        authRoot: mkdtempSync(join(tmpdir(), "environment-auth-")),
        privacyShield: unstubbed<Services["privacyShield"]>("privacyShield", { policy: async () => ({ ...DEFAULT_PRIVACY_SHIELD }) }),
        openCode: unstubbed<Services["openCode"]>("openCode", { connected: async () => false }),
    });
    return services;
};
