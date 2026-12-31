import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { environmentServices } from "../../environment/environment-services.testing.js";
import { fileRuntimeInstallsStore, runtimeInstallsDocument } from "../../environment/runtime-installs.js";
import { environmentSourcesOf } from "../../environment-composers.js";
import { commitOnly } from "../../git/changes/changes-index.js";
import type { ServiceOverrides } from "../../harness/route-services.testing.js";
import { sandboxAt, type TestSandbox } from "./kinds.testing.js";

/** A sandbox that composes its image for real: its approved steps, and what its connections and extensions add to them. Its
 *  workspace is a repository, since approved steps are committed as they are written. */
export const imageSandboxAt = async (overrides: ServiceOverrides = {}): Promise<TestSandbox> => {
    const held: { services?: Services } = {};
    const whole = (): Services => {
        if (held.services === undefined) {
            throw new Error("the sandbox is not made yet");
        }
        return held.services;
    };
    const { providerModules, privacyShield, openCode } = environmentServices();
    const made = await sandboxAt({
        environmentSources: environmentSourcesOf(whole),
        providerModules,
        privacyShield,
        openCode,
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", {
            mainDir: () => whole().workspace.root,
            withRepoLock: (_repo, run) => run(),
        }),
        git: unstubbed<Services["git"]>("git", { commitOnly }),
        ...overrides,
    });
    execFileSync("git", ["init", "-q"], { cwd: made.work });
    held.services = Object.assign(made.services, {
        authRoot: join(made.dir, "auth"),
        runtimeInstalls: fileRuntimeInstallsStore(join(made.work, runtimeInstallsDocument.path)),
    });
    return made;
};
