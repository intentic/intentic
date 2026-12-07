import { realYield } from "@intentic/testing/bun";
import { holdExtensionWork } from "../../extensions/runtime/extension-holds.js";
import { services } from "../../harness/route-services.testing.js";
import type { MountEntry } from "../../netdisk/mountinfo.js";
import { netdisksMoved } from "../../netdisk/network-mounts.js";
import { registerPresence } from "../../system/presence.js";
import { startDaemonActivity } from "./daemon-activity.js";

// What the daemon's own watches run for: work a restart would cut, or an editor connected; the sampler beside it for a
// conversation held for memory, the thread pool's probe for a network share mounted.

const SHARE: MountEntry = { fsType: "cifs", mountPoint: "/mnt/netdisk/nas", source: "//nas/share", mountOptions: [], superOptions: [] };
const OWNER = { email: "owner@example.com", tier: "owner" } as const;

const states = (activity: ReturnType<typeof startDaemonActivity>) => [activity.busy.active(), activity.sampling.active(), activity.pool.active()];

test("idle is no work and nobody connected; an editor connecting is busy at once, and leaving ends it", () => {
    const activity = startDaemonActivity(services(), { mounts: async () => [] });
    const heard = jest.fn();
    activity.busy.onChange(heard);
    expect(states(activity)).toEqual([false, false, false]);
    const leave = registerPresence("daemon-activity-suite", OWNER);
    expect([...states(activity), heard.mock.calls.length]).toEqual([true, true, true, 1]);
    leave();
    expect([...states(activity), heard.mock.calls.length]).toEqual([false, false, false, 2]);
    activity.stop();
});

test("work in flight is busy once its event has been handled, and idle again when it ends", async () => {
    const activity = startDaemonActivity(services(), { mounts: async () => [] });
    const release = holdExtensionWork("acme.deploys", "deploying web");
    expect(activity.busy.active()).toBe(false);
    await realYield();
    expect(states(activity)).toEqual([true, true, true]);
    release();
    await realYield();
    expect(states(activity)).toEqual([false, false, false]);
    activity.stop();
});

test("a network share mounted keeps the pool's probe running with nobody working, and only that", async () => {
    let table: readonly MountEntry[] = [];
    const activity = startDaemonActivity(services(), { mounts: async () => table });
    await realYield();
    expect(states(activity)).toEqual([false, false, false]);
    table = [SHARE];
    netdisksMoved();
    await realYield();
    expect(states(activity)).toEqual([false, false, true]);
    activity.stop();
});
