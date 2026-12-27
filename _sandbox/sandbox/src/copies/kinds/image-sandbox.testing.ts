import { join } from "node:path";
import type { Services } from "../../composition.js";
import { environmentServices } from "../../environment/environment-services.testing.js";
import { fileRuntimeInstallsStore, runtimeInstallsDocument } from "../../environment/runtime-installs.js";
import { environmentSourcesOf } from "../../environment-composers.js";
import type { ServiceOverrides } from "../../harness/route-services.testing.js";
import { sandboxAt, type TestSandbox } from "./kinds.testing.js";

/** A sandbox that composes its image for real: its approved steps, and what its connections and extensions add to them. */
export const imageSandboxAt = async (overrides: ServiceOverrides = {}): Promise<TestSandbox> => {
    const held: { services?: Services } = {};
    const whole = (): Services => {
        if (held.services === undefined) {
            throw new Error("the sandbox is not made yet");
        }
        return held.services;
    };
    const { providerModules, privacyShield, openCode } = environmentServices();
    const made = await sandboxAt({ environmentSources: environmentSourcesOf(whole), providerModules, privacyShield, openCode, ...overrides });
    held.services = Object.assign(made.services, {
        authRoot: join(made.dir, "auth"),
        runtimeInstalls: fileRuntimeInstallsStore(join(made.work, runtimeInstallsDocument.path)),
    });
    return made;
};
