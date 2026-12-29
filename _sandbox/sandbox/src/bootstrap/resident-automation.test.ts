import { DisposableStore } from "@intentic/base/lifecycle";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import type { Services } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { profileTraits } from "../system/boot/profile.js";
import { startResidentAutomation } from "./resident-automation.js";
import { startWorkspaceApps } from "./workspace-apps.js";

const logger = pino({ level: "silent" });

const phaseOf = (runner: boolean, services: Partial<Services>) => ({
    config: testConfig,
    traits: profileTraits(testConfig, runner),
    role: { container: true, roots: true },
    services: unstubbed<Services>("services", services),
    logger,
    shutdown: new DisposableStore(),
    stop: () => undefined,
});

// The automations a runner's copy of the workspace holds are its parent's, which runs them: nothing here is read at all.
test("a runner starts none of what a sandbox does by itself for its person, where a sandbox does", () => {
    expect(() => startResidentAutomation(phaseOf(true, { logger }))).not.toThrow();
    expect(() => startResidentAutomation(phaseOf(false, { logger }))).toThrow(/^services\./);
});

test("a runner brings back what its turns had running, and starts none of the apps its parent starts with", async () => {
    const restored: string[] = [];
    const processes = unstubbed<Services["processes"]>("processes", { restore: async () => void restored.push("restore") });
    // The list of apps is read from the workspace, which this phase would throw on touching.
    await startWorkspaceApps(phaseOf(true, { processes, config: testConfig, panelToken: "token" }));
    expect(restored).toEqual(["restore"]);
});

test("a runner skips extension host, extension processes, local models and translator at boot", async () => {
    const start = jest.fn(async () => undefined);
    const { startBootRestores } = await import("./boot-restores.js");
    // Only services touched by non-extension/non-resident restores are stubbed; touching extensionBackend,
    // local models or translator would throw or call `start`.
    const services = unstubbed<Services>("services", {
        config: { ...testConfig, translator: { url: "http://127.0.0.1:8317", apiKey: "" } },
        workspace: unstubbed<Services["workspace"]>("workspace", { root: "/nowhere" }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        sshKeys: unstubbed<Services["sshKeys"]>("sshKeys", {}),
        pcDownloads: unstubbed<Services["pcDownloads"]>("pcDownloads", { start: async () => () => undefined }),
        deviceTunnels: unstubbed<Services["deviceTunnels"]>("deviceTunnels", {}),
        boot: unstubbed<Services["boot"]>("boot", { converged: new Promise(() => undefined) }),
        extensionBackend: unstubbed<Services["extensionBackend"]>("extensionBackend", { start }),
        logger,
    });
    startBootRestores(phaseOf(true, services));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(start).not.toHaveBeenCalled();
});
