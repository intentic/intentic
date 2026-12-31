import { extensionIdOf } from "@intentic/extension-manifest";
import { OFFICIAL_REGISTRY_URL } from "@intentic/registry";
import { CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { capabilityCtx } from "../capabilities/capability.js";
import { invalidateContributions } from "../capabilities/contributions.js";
import { enabledExtensions } from "../capabilities/extension-inventory/installed-extensions.js";
import { browseMarketplace } from "../capabilities/marketplace.js";
import type { Services } from "../composition.js";
import { applyAndStore, convergeAfterConnectionChange } from "./connection-install.js";
import { opt } from "../opt.js";
import { startAutoStartProcesses } from "../extensions/extension-processes.js";

// AN EXTENSION THE SANDBOX INSTALLS ITSELF because somebody asked for what it brings (needs/app-installers/windows-support-here.ts):
// the official registry's row of it, at the commit that row names, as a press on Install there puts it in. One the
// registry blocks or has not passed is not installed.

/** Installs the extension `identity` (`publisher.name`) as `id` from the official registry, and brings its parts up. */
export const installFromRegistry = async (services: Services, identity: string, id: string): Promise<void> => {
    const { plugins } = await browseMarketplace(services, OFFICIAL_REGISTRY_URL);
    const row = plugins.find((entry) => entry.kind === "extension" && entry.name === identity);
    if (row?.install?.ref === undefined || !row.admitted) {
        throw new Error(`The extension registry does not offer ${identity} now.`);
    }
    const { url, ref, path } = row.install;
    const entry = CapabilitySchema.parse({ id, kind: "extension", config: { url, ref, ...opt("path", path) } });
    for await (const frame of applyAndStore(services, capabilityCtx(services), entry)) {
        if (frame.kind === "result" && frame["ok"] === false) {
            throw new Error(typeof frame["message"] === "string" ? frame["message"] : `${identity} could not be installed.`);
        }
    }
    invalidateContributions();
    const installed = (await enabledExtensions(services)).find(({ manifest }) => extensionIdOf(manifest) === identity);
    if (installed !== undefined) {
        await startAutoStartProcesses(services, installed);
    }
    services.extensionBackend.restart();
    await convergeAfterConnectionChange(services, "extension");
};
