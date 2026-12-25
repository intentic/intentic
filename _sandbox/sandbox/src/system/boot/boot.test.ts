import { pino } from "pino";
import { createBootTracker } from "./boot.js";

const tracker = () => {
    const boot = createBootTracker(pino({ level: "silent" }));
    boot.declare([
        { key: "links", label: "Linking state" },
        { key: "registry", label: "Loading conversations" },
    ]);
    return boot;
};

test("a tolerated step that fails is reported and lets the chain go on; one that stops the boot propagates and is named", async () => {
    const boot = tracker();
    const before = boot.progress();
    const reported: unknown[] = [];
    await boot.tolerate("registry", () => Promise.reject(new Error("no disk")), (error) => reported.push(error));
    expect(reported).toEqual([new Error("no disk")]);
    expect(boot.stoppedBy()).toBeUndefined();
    await expect(boot.step("links", () => Promise.reject(new Error("no link")))).rejects.toThrow("no link");
    expect(boot.stoppedBy()).toBe("Linking state");
    expect(boot.progress().steps.map((step) => step.state)).toEqual(["failed", "failed"]);
    // A snapshot already sent as a frame is never rewritten by a later transition.
    expect(before.steps.map((step) => step.state)).toEqual(["pending", "pending"]);
});

test("declaring closes the gate and finish opens it once, for whoever asks after each", async () => {
    const boot = createBootTracker(pino({ level: "silent" }));
    // The app reads `converged` per request, not once at build time: a chain declared after the listeners came up still
    // holds the routes that arrive next.
    await boot.converged;
    boot.declare([{ key: "links", label: "Linking state" }]);
    let opened = false;
    const ready: boolean[] = [];
    void boot.converged.then(() => (opened = true));
    boot.subscribe((progress) => ready.push(progress.ready));
    await Promise.resolve();
    expect(opened).toBe(false);
    boot.finish();
    boot.finish();
    await boot.converged;
    expect(opened).toBe(true);
    expect(ready).toEqual([true]);
});
