import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OVERLAY_RUNTIME_ENV } from "@intentic/sandbox-run";
import { stubEnv, unstubAllEnvs, waitFor } from "@intentic/testing/bun";
import type { Services } from "../composition.js";
import { environmentServices } from "../environment/environment-services.testing.js";
import { composeEnvironment, customPath } from "../environment/overlay.js";
import { sharedRebuildWaiter } from "../environment/rebuild-waiter.js";
import type { RebuildWhenIdle } from "../hosts/idle/rebuild-when-idle.js";
import { onRuntimeChange, publishRuntimeChange } from "../seams/runtime-feed.js";

const world = { host: undefined as string | undefined };
jest.doMock("../hosts/self-host.js", () => ({ hostRunningSelf: async () => world.host, ownSlug: () => "demo" }));
const { applyWithoutRestart } = await import("./rebuild-unasked.js");

const roots: string[] = [];
// The privileges of the container a suite happens to run in are not this sandbox's.
beforeEach(() => stubEnv(OVERLAY_RUNTIME_ENV, undefined));
afterEach(async () => {
    unstubAllEnvs();
    await Promise.all(roots.splice(0).map(async (dir) => await rm(dir, { recursive: true, force: true })));
});

// What was asked of the device, which is at it until `end`.
const sandbox = async (features: readonly string[], custom: string) => {
    const services = environmentServices();
    const historyRoot = await mkdtemp(join(tmpdir(), "rebuild-unasked-"));
    roots.push(historyRoot, services.workspace.root);
    Object.assign(services, {
        config: { ...services.config, historyRoot },
        hostHub: { state: () => ({ facts: { features } }) } as unknown as Services["hostHub"],
    });
    await services.files.write(customPath(services), custom);
    const asked: Parameters<RebuildWhenIdle["ask"]>[0][] = [];
    let building = false;
    sharedRebuildWaiter(services, () => ({
        state: () => (building ? { host: "desk", hash: "", requestedAt: 0, phase: "rebuilding", waitingOn: [] } : undefined),
        ask: async (request) => {
            asked.push(request);
            building = true;
            return undefined;
        },
        cancel: () => undefined,
        stop: () => undefined,
    }));
    const hash = (await composeEnvironment(services))?.hash ?? "";
    const end = (): void => {
        building = false;
        publishRuntimeChange("environment");
    };
    return { services, asked, hash, end };
};
const JQ = "# ---- jq ----\nRUN apt-get install -y jq\n";
const { signal } = new AbortController();

test("steps that only add go in live, and the wait lasts until the device is through", async () => {
    world.host = "desk";
    const { services, asked, hash, end } = await sandbox(["live-apply"], JQ);
    let through = false;
    const applying = applyWithoutRestart(services, hash, signal).then(() => (through = true));
    await waitFor(() => expect(asked).toEqual([{ host: "desk", hash, live: true }]));
    // A move that is not its end leaves it waiting.
    const heard = Promise.withResolvers<void>();
    const unhear = onRuntimeChange(() => heard.resolve());
    publishRuntimeChange("environment");
    await heard.promise;
    unhear();
    expect(through).toBe(false);
    end();
    expect(await applying).toBe(true);
});

test("a copy given up stops waiting and leaves the device to it", async () => {
    world.host = "desk";
    const { services, asked, hash } = await sandbox(["live-apply"], JQ);
    const given = new AbortController();
    const applying = applyWithoutRestart(services, hash, given.signal);
    await waitFor(() => expect(asked).toHaveLength(1));
    given.abort();
    await applying;
    expect(asked).toHaveLength(1);
});

test("nothing is asked, and nothing restarts, where the device cannot apply live or none runs this sandbox", async () => {
    world.host = "desk";
    const older = await sandbox([], JQ);
    await applyWithoutRestart(older.services, older.hash, signal);
    world.host = undefined;
    const alone = await sandbox(["live-apply"], JQ);
    await applyWithoutRestart(alone.services, alone.hash, signal);
    expect([older.asked, alone.asked]).toEqual([[], []]);
});
