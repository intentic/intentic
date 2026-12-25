import { HostPowerSchema, POWER_FINDING } from "@intentic/sandbox-contract/schemas/host-power";
import { windowsFindings } from "./windows-findings.js";
import type { IndexPair, PlanReading, PowerSettingKey, WindowsPowerReading } from "./windows-reading.js";

/* WHAT A WINDOWS READING SAYS, as the findings the device's facts carry: pure over hand-made readings shaped like the
   computers it meets. rog's own reading is windows-reading.test.ts's. */

const AT = Date.parse("2026-11-22T15:00:00.000Z");

const plan = (name: string, settings: Partial<Record<PowerSettingKey, IndexPair>>, active = false): PlanReading => ({
    guid: `${name.toLowerCase().padEnd(8, "0").slice(0, 8)}-0000-0000-0000-000000000000`,
    name,
    active,
    settings: {
        standbyIdle: settings.standbyIdle ?? null,
        hibernateIdle: settings.hibernateIdle ?? null,
        lidAction: settings.lidAction ?? null,
        standbyConnectivity: settings.standbyConnectivity ?? null,
    },
});

const reading = (plans: readonly PlanReading[], rest: Partial<WindowsPowerReading> = {}): WindowsPowerReading => ({
    at: AT,
    plans,
    modernStandby: true,
    battery: true,
    lid: true,
    activeHours: undefined,
    utcOffsetMinutes: 60,
    ...rest,
});

// A Windows 11 laptop at its defaults: Balanced alone, sleep after 30 minutes plugged in and 15 on battery, hibernate
// after 3 hours, the lid sleeps, the network managed by Windows in standby, active hours 8 to 17.
const LAPTOP = reading(
    [
        plan(
            "Balanced",
            {
                standbyIdle: { ac: 1800, dc: 900 },
                hibernateIdle: { ac: 10_800, dc: 10_800 },
                lidAction: { ac: 1, dc: 1 },
                standbyConnectivity: { ac: 2, dc: 2 },
            },
            true,
        ),
    ],
    { activeHours: { start: 8, end: 17 } },
);

test("a laptop at Windows' defaults sleeps, hibernates and sleeps on the lid plugged in, sleeps on battery, and restarts at night", () => {
    const power = windowsFindings(LAPTOP);
    expect(HostPowerSchema.parse(power)).toEqual(power);
    expect(power.findings).toMatchObject([
        { id: POWER_FINDING.sleepIdle, power: "ac", afterSeconds: 1800, plans: ["Balanced"], fixable: true },
        { id: POWER_FINDING.hibernateIdle, power: "ac", afterSeconds: 10_800, fixable: true },
        { id: POWER_FINDING.lidClose, power: "ac", action: "sleep", fixable: true },
        { id: POWER_FINDING.batterySleep, power: "dc", afterSeconds: 900, fixable: false },
        { id: POWER_FINDING.updateRestart, window: { fromHour: 17, toHour: 8 }, fixable: false, offers: ["update-pause"], comesBack: "sign-in" },
    ]);
});

// A night like rog's on 2026-11-22: two of the vendor's plans sleep after 5 hours plugged in, and either may be the active one.
test("the plans that hold a value are all named, and the timeout is the shortest", () => {
    const rog = reading([
        plan("Performance", { standbyIdle: { ac: 18_000, dc: 0 } }),
        plan("Balanced", { standbyIdle: { ac: 0, dc: 0 } }),
        plan("Turbo", { standbyIdle: { ac: 1800, dc: 0 } }, true),
    ]);
    expect(windowsFindings(rog).findings).toMatchObject([{ id: POWER_FINDING.sleepIdle, afterSeconds: 1800, plans: ["Performance", "Turbo"] }]);
});

test("a desktop without battery or lid: the lid every plan carries and battery are never findings", () => {
    const desktop = reading(
        [
            plan("Balanced", { standbyIdle: { ac: 1800, dc: 900 }, hibernateIdle: { ac: 0, dc: 0 }, lidAction: { ac: 1, dc: 1 } }, true),
            plan("High performance", { standbyIdle: { ac: 0, dc: 0 }, lidAction: { ac: 1, dc: 1 } }),
        ],
        { battery: false, lid: false, modernStandby: false },
    );
    const power = windowsFindings(desktop);
    expect(power.findings.map((finding) => finding.id)).toEqual([POWER_FINDING.sleepIdle]);
    expect(power.findings[0]?.plans).toEqual(["Balanced"]);
    expect(power.battery).toBe(false);
});

test("the network cut in standby is a finding only on Modern Standby, and only where a plan disables it", () => {
    const cut = [plan("Balanced", { standbyConnectivity: { ac: 0, dc: 0 } }, true)];
    expect(windowsFindings(reading(cut, { battery: false })).findings).toMatchObject([{ id: POWER_FINDING.standbyNetwork, power: "ac", fixable: true }]);
    expect(windowsFindings(reading(cut, { modernStandby: undefined })).findings).toEqual([]);
    expect(windowsFindings(reading([plan("Balanced", { standbyConnectivity: { ac: 2, dc: 0 } })])).findings).toEqual([]);
});

/* WHAT ANSWERS A NIGHT RESTART (2026-11-27): the pause wherever Windows Update restarts, the start before sign-in only
   where the sandboxes run on intentic's engine (Docker Desktop waits for a sign-in whatever starts the agent). */
const NIGHTS = reading([], { battery: false, activeHours: { start: 8, end: 2 } });

// A task an older install wrote is offered again too, since writing it again is the fix.
it.each([
    ["off", true, ["update-pause", "before-sign-in"], "sign-in"],
    ["stale", true, ["update-pause", "before-sign-in"], "sign-in"],
    ["on", true, ["update-pause"], "boot"],
    [undefined, true, ["update-pause"], "sign-in"],
    ["on", false, ["update-pause"], "sign-in"],
    ["off", false, ["update-pause"], "sign-in"],
] as const)("with the start before sign-in %s and intentic's engine %s, a night restart offers %j and comes back at %s", (beforeSignIn, ownEngine, offers, comesBack) => {
    const { findings } = windowsFindings(NIGHTS, { beforeSignIn, ownEngine });
    expect(findings.find((finding) => finding.id === POWER_FINDING.updateRestart)).toMatchObject({ offers, comesBack, window: { fromHour: 2, toHour: 8 } });
});
