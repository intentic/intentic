import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxConfiguration } from "@intentic/api-contract/ingress";
import { type ConfigurationReportDeps, reportConfiguration } from "./configuration-report.js";
import type { Delivery } from "./usage-report.js";
import { type ConfigurationSent, markTallyThrough, readUsageTally } from "./usage-tally.js";

// When a sandbox's setup goes: once it is registered, then only when it reads differently, and never while the owner has
// `productAnalytics` off.

const setup = (over: { version?: string; mode?: string; pcMemoryGb?: number } = {}): SandboxConfiguration => ({
    version: over.version ?? "1.470.0",
    machine: { os: "windows", engine: "intentic", cores: 8, memoryGb: 16, kernelMemoryGb: 16, gpu: false, ...(over.pcMemoryGb === undefined ? {} : { pcMemoryGb: over.pcMemoryGb }) },
    guardrails: { posture: "comfort", useCases: {}, items: 0 },
    privacyShield: "on",
    settings: { mode: over.mode ?? "hands-on" },
    changed: [],
});

const harness = () => {
    const historyRoot = mkdtempSync(join(tmpdir(), "product-configuration-"));
    const sent: SandboxConfiguration[] = [];
    const state = { allowed: true, registered: true, delivery: "sent" as Delivery, now: setup() as SandboxConfiguration | undefined, last: undefined as ConfigurationSent | undefined };
    const deps: ConfigurationReportDeps = {
        historyRoot,
        allowed: async () => state.allowed,
        registered: () => state.registered,
        take: async (last) => {
            state.last = last;
            return state.now;
        },
        deliver: async (configuration) => {
            if (state.delivery === "sent") {
                sent.push(configuration);
            }
            return state.delivery;
        },
    };
    return { historyRoot, sent, state, look: () => reportConfiguration(deps) };
};

test("it goes at the first look, and again only when it reads differently: a new version alone does not", async () => {
    const box = harness();
    expect(await box.look()).toBe(true);
    expect(await box.look()).toBe(false);
    box.state.now = setup({ version: "1.471.0" });
    expect(await box.look()).toBe(false);
    box.state.now = setup({ version: "1.471.0", mode: "hands-off" });
    expect(await box.look()).toBe(true);
    expect(box.sent.map((each) => each.settings["mode"])).toEqual(["hands-on", "hands-off"]);
});

test("the PC's memory it last said is handed back, so a PC that disconnects is no change", async () => {
    const box = harness();
    box.state.now = setup({ pcMemoryGb: 32 });
    await box.look();
    await box.look();
    expect(box.state.last?.pcMemoryGb).toBe(32);
    expect(box.sent).toHaveLength(1);
});

test("with productAnalytics off nothing goes and what went is forgotten, so switching it back on says it again", async () => {
    const box = harness();
    await markTallyThrough(box.historyRoot, "2026-12-14", Date.parse("2026-12-15T09:00:00Z"));
    await box.look();
    box.state.allowed = false;
    box.state.now = setup({ mode: "hands-off" });
    expect(await box.look()).toBe(false);
    expect(box.sent).toHaveLength(1);
    // The days already dealt with are the summary's own, and stay.
    expect(await readUsageTally(box.historyRoot)).toEqual({ through: "2026-12-14", days: {} });
    box.state.allowed = true;
    expect(await box.look()).toBe(true);
    expect(box.sent).toHaveLength(2);
});

test("unregistered, unreadable or untaken, it waits for the next look", async () => {
    const box = harness();
    box.state.registered = false;
    expect(await box.look()).toBe(false);
    box.state.registered = true;
    box.state.now = undefined;
    expect(await box.look()).toBe(false);
    box.state.now = setup();
    for (const delivery of ["retry", "dropped"] as const) {
        box.state.delivery = delivery;
        expect(await box.look()).toBe(false);
    }
    box.state.delivery = "sent";
    expect(await box.look()).toBe(true);
    expect(box.sent).toHaveLength(1);
});
