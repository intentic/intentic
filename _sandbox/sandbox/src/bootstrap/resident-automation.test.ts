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
