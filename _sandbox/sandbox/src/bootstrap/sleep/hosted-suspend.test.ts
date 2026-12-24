import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { pino } from "pino";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import * as processesOriginal from "../../extensions/extension-processes.js";
import { sleepBootFacts } from "../../extensions/runtime/extension-sleep.js";
import { onMachineWoke } from "../../seams/sleep/machine-woke.js";
import * as markerOriginal from "../../system/boot/restarts/boot-marker.js";

// What a sleep by suspend does around itself, in order, with the sleep and the disks' flush handed in.

const order: string[] = [];
const did = (what: string) => async (): Promise<void> => void order.push(what);
jest.doMock("../../extensions/extension-processes.js", () => ({ ...processesOriginal, restartListenerProcesses: did("listeners") }));
jest.doMock("../../system/boot/restarts/boot-marker.js", () => ({
    ...markerOriginal,
    markAsleep: () => {
        order.push("marked asleep");
        return () => void order.push("marked awake");
    },
}));
const { CARRIED_FOR_MS, hostedSuspend } = await import("./hosted-suspend.js");

const suspendOf = (sleep: () => Promise<boolean>) => {
    const services = unstubbed<Services>("services", {
        announcer: unstubbed<Services["announcer"]>("announcer", { nudge: () => void order.push("announce") }),
        orgPolicy: unstubbed<Services["orgPolicy"]>("orgPolicy", { refresh: did("policy") }),
        extensionBackend: unstubbed<Services["extensionBackend"]>("extensionBackend", { respawn: did("backends") }),
    });
    return hostedSuspend({
        phase: { config: { ...testConfig, connectToken: "tok", platform: { ...testConfig.platform, url: "https://api.test" } }, logger: pino({ level: "silent" }), services },
        tunnel: { drop: () => void order.push("drop"), dial: () => void order.push("dial") },
        alarm: {
            resumed: async () => {
                order.push("alarm");
                return true;
            },
            afterSleep: () => true,
            bootFacts: async () => ({ afterSleep: true, requestWake: true }),
        },
        flush: did("flush"),
        sleep: () => {
            order.push("sleep");
            return sleep();
        },
    });
};

beforeEach(() => { order.length = 0; });
afterEach(() => { jest.useRealTimers(); });

test("the tunnel goes before the sleep and is dialled first after it; then everything that lived through it looks again", async () => {
    const unhear = onMachineWoke(() => void order.push("clocks"));
    try {
        expect(await suspendOf(async () => true)()).toBe(true);
    } finally {
        unhear();
    }
    await waitFor(() => expect(order).toContain("listeners"));
    expect(order.slice(0, 5)).toEqual(["marked asleep", "drop", "flush", "sleep", "dial"]);
    expect(order.slice(5).toSorted()).toEqual(["alarm", "announce", "backends", "clocks", "listeners", "marked awake", "policy"]);
    // What an extension asking on its start is told, as after a boot.
    expect(await sleepBootFacts()).toEqual({ afterSleep: true, requestWake: true });
});

test("a machine that is to stop after all starts nothing over", async () => {
    expect(await suspendOf(async () => false)()).toBe(false);
    expect(order).toEqual(["marked asleep", "drop", "flush", "sleep", "marked awake"]);
});

test("a week after its boot it sleeps by a plain stop, so its next start is a fresh one", async () => {
    jest.useFakeTimers();
    const suspend = suspendOf(async () => true);
    jest.setSystemTime(Date.now() + CARRIED_FOR_MS - 1);
    expect(await suspend()).toBe(true);
    order.length = 0;
    jest.setSystemTime(Date.now() + 1);
    expect(await suspend()).toBe(false);
    expect(order).toEqual([]);
});
