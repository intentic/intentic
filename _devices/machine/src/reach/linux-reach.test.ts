import { REACH_CHECK as CHECK } from "@intentic/sandbox-contract/schemas/host-reach";
import type { LinuxPowerReading } from "../power/linux.js";
import { gdmAutoSignIn, linuxReachFindings } from "./linux-reach.js";

const power: LinuxPowerReading = {
    at: 1,
    utcOffsetMinutes: 0,
    sleepTargets: ["static", "static", "static", "static"],
    lid: true,
    acpiLid: true,
    lidAction: "suspend",
    idleAction: "hibernate",
    idleSeconds: 60,
    gnome: undefined,
    battery: true,
};

test("Linux reports distinct sleep and lid risks, and only exposes GNOME and GDM when applicable", () => {
    const reach = linuxReachFindings({ power, gnomeLock: { enabled: true, writable: true }, gdm: { file: "/etc/gdm/custom.conf", enabled: false } });
    expect(reach.checks).toMatchObject([
        { id: CHECK.sleep, state: "risk", fix: "manual", afterSeconds: 60, command: expect.stringContaining("systemctl mask") },
        { id: CHECK.lid, state: "risk", fix: "manual", command: expect.stringContaining("HandleLidSwitchExternalPower=ignore") },
        { id: CHECK.wakeLock, state: "risk", fix: "user" },
        { id: CHECK.autoSignIn, state: "risk", fix: "manual", command: "sudoedit /etc/gdm/custom.conf" },
    ]);
    expect(linuxReachFindings({ power: { ...power, acpiLid: false, sleepTargets: ["masked", "masked", "masked", "masked"] } }).checks).toMatchObject([
        { id: CHECK.sleep, state: "ok" },
    ]);
});

test("GDM's automatic login is read from the active setting in [daemon]", () => {
    expect(gdmAutoSignIn("[daemon]\nAutomaticLoginEnable=true\n[security]\nAutomaticLoginEnable=false\n")).toBe(true);
    expect(gdmAutoSignIn("[daemon]\n#AutomaticLoginEnable=true\n")).toBe(false);
});
