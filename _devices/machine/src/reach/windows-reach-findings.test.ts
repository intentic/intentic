import { readFileSync } from "node:fs";
import { REACH_CHECK as CHECK, HostReachSchema } from "@intentic/sandbox-contract/schemas/host-reach";
import { WindowsAnswerSchema, windowsReadingFrom } from "../power/windows-reading.js";
import { virtualDisplayInstallScript } from "./virtual-display.js";
import { windowsReachFindings } from "./windows-reach-findings.js";

const at = Date.parse("2026-12-06T16:00:00Z");
const fixture = new URL("rog-2026-12-06.fixture.json", import.meta.url);
const reading = windowsReadingFrom(WindowsAnswerSchema.parse(JSON.parse(readFileSync(fixture, "utf8"))), at);
const restart = { beforeSignIn: "off", ownEngine: true } as const;
const service = { supported: true, installed: false, outOfDate: false };

test("rog reports its real risks and includes the settings that already keep it reachable", () => {
    const reach = HostReachSchema.parse(windowsReachFindings(reading, restart, service));
    const checks = new Map(reach.checks.map((check) => [check.id, check]));
    expect(reach.at).toBe(at);
    expect(checks.size).toBe(11);
    expect(checks.get(CHECK.sleep)?.state).toBe("ok");
    expect(checks.get(CHECK.lid)?.state).toBe("ok");
    expect(checks.get(CHECK.lidScreen)).toMatchObject({ state: "risk", fix: "driver", impact: "screen" });
    expect(checks.get(CHECK.wakeLock)).toMatchObject({ state: "risk", fix: "admin", impact: "locked", afterSeconds: 2700 });
    expect(checks.get(CHECK.idleLock)?.state).toBe("ok");
    expect(checks.get(CHECK.screenSaverLock)?.state).toBe("ok");
    expect(checks.get(CHECK.dynamicLock)?.state).toBe("ok");
    expect(checks.get(CHECK.lockScreenService)).toMatchObject({ state: "risk", fix: "service" });
    expect(checks.get(CHECK.autoSignIn)?.text).toContain("Windows Update");
    expect(checks.get(CHECK.autoSignIn)?.note).toContain("Anyone");
    expect(checks.get(CHECK.helloOnly)).toMatchObject({ state: "risk", fix: "admin" });
    expect(checks.get(CHECK.beforeSignIn)).toMatchObject({ state: "risk", fix: "op", op: "before-sign-in" });
});

test("Windows Hello-only blocks configured auto sign-in and policy can force screen saver lock", () => {
    const reach = reading.reach!;
    const settings = { ...reach.settings, autoLogon: true, hasDefaultUser: true, hasPlaintextPassword: true };
    const locked = {
        ...settings,
        desktopPolicy: { active: "1", secure: "1", timeout: "120", executable: "policy.scr", delayLockInterval: null },
        desktop: { ...settings.desktop!, delayLockInterval: -1 },
    };
    const checks = windowsReachFindings({ ...reading, reach: { ...reach, settings: locked } }, restart, service).checks;
    expect(checks.find(({ id }) => id === CHECK.wakeLock)?.state).toBe("ok");
    expect(checks.find(({ id }) => id === CHECK.screenSaverLock)).toMatchObject({ state: "risk", fix: "manual", afterSeconds: 120 });
    expect(checks.find(({ id }) => id === CHECK.autoSignIn)?.text).toContain("Hello-only");
});

test("on a desktop, a disconnected display is a risk and an active display is fine", () => {
    const reach = reading.reach!;
    const desktop = { ...reading, lid: false, battery: false };
    const check = (activeDisplays: number) =>
        windowsReachFindings({ ...desktop, reach: { ...reach, settings: { ...reach.settings, activeDisplays } } }, restart, service).checks.find(
            ({ id }) => id === CHECK.lidScreen,
        );
    expect(check(1)?.state).toBe("ok");
    expect(check(0)).toMatchObject({ state: "risk", fix: "driver" });
});

test("two pointers are a risk only on a virtual display this agent set up with its earlier settings", () => {
    const reach = reading.reach!;
    const [now, earlier] = virtualDisplayInstallScript()!.match(/^<vdd_settings>[^]*?^<\/vdd_settings>/gmu)!;
    const check = (virtualDisplaySettings: string | null, displayHardwareIds: string[]) =>
        windowsReachFindings(
            { ...reading, reach: { ...reach, settings: { ...reach.settings, virtualDisplaySettings, displayHardwareIds } } },
            restart,
            service,
        ).checks.find(({ id }) => id === CHECK.screenPointer);
    const installed = ["Root\\MttVDD"];
    expect(check(earlier!, installed)).toMatchObject({ state: "risk", fix: "admin" });
    expect(check(now!, installed)?.state).toBe("ok");
    expect(check("<vdd_settings></vdd_settings>", installed)).toBeUndefined();
    expect(check(null, installed)).toBeUndefined();
    expect(check(earlier!, ["PCI\\VEN_10DE&DEV_2C59"])).toBeUndefined();
});
