import { reserveRow, switchRows, withSwitches } from "./commands.js";
import { dailyBackupsOn, profileFromBase64, supervisedByWindows, withChild, withoutChild } from "./machine.js";

describe("the children registry", () => {
    it("adds a distro once, sorted, and removes it without leaving an empty list behind", () => {
        const one = withChild({}, "archlinux");
        const two = withChild(withChild(one, "Ubuntu"), "archlinux");
        expect(two.children).toEqual(["Ubuntu", "archlinux"].toSorted());
        expect(withoutChild(withoutChild(two, "Ubuntu"), "archlinux")).toEqual({});
    });

    it("keeps every other setting when the registry changes", () => {
        expect(withoutChild({ children: ["archlinux"], agentUpdates: false }, "archlinux")).toEqual({ agentUpdates: false });
    });
});

describe("supervisedByWindows", () => {
    // Only the Windows side sets it, on the one process it runs in a distro; nothing else may claim that role.
    it("is true only for the value the Windows side sets", () => {
        expect(supervisedByWindows({ INTENTIC_MACHINE_SUPERVISOR: "windows" })).toBe(true);
        expect(supervisedByWindows({ INTENTIC_MACHINE_SUPERVISOR: "systemd" })).toBe(false);
        expect(supervisedByWindows({})).toBe(false);
    });
});

describe("withSwitches", () => {
    // On is the resting state, so it is the absence of the key: a config written before a switch existed reads the same.
    it("stores only an explicit off, and turning a switch on removes it", () => {
        const off = withSwitches({ children: ["archlinux"] }, { agent: "off" });
        expect(off).toEqual({ children: ["archlinux"], agentUpdates: false });
        expect(withSwitches(off, { agent: "on", sandboxes: "off" })).toEqual({ children: ["archlinux"], sandboxUpdates: false });
    });

    it("leaves a switch nobody named as it was", () => {
        expect(withSwitches({ agentUpdates: false }, { sandboxes: "on" })).toEqual({ agentUpdates: false });
    });

    // The daily tidy is a switch of its own, stored the same way beside the update ones.
    it("stores the tidy switch off under its own key, and on as its absence", () => {
        const off = withSwitches({ sandboxUpdates: false }, { tidy: "off" });
        expect(off).toEqual({ sandboxUpdates: false, sandboxTidy: false });
        expect(withSwitches(off, { tidy: "on" })).toEqual({ sandboxUpdates: false });
    });

    // Daily backups take the owner's disk, so they run only where the owner turned them on: on is written down, off is
    // the key's absence, and a machine.json from when absence meant on reads as off.
    it("stores daily backups on as an explicit true and off as their absence", () => {
        const on = withSwitches({ sandboxUpdates: false }, { backups: "on" });
        expect(on).toEqual({ sandboxUpdates: false, sandboxBackups: true });
        expect(dailyBackupsOn(on)).toBe(true);
        expect(withSwitches(on, { backups: "off" })).toEqual({ sandboxUpdates: false });
        expect(withSwitches(on, { tidy: "off" })).toEqual({ sandboxUpdates: false, sandboxBackups: true, sandboxTidy: false });
        expect(dailyBackupsOn({})).toBe(false);
        expect(dailyBackupsOn({ sandboxBackups: false })).toBe(false);
        expect(withSwitches({ sandboxBackups: false }, { tidy: "off" })).toEqual({ sandboxTidy: false });
        expect(switchRows({}).find((row) => row.item.name === "backups")?.later).toEqual(["turn backups on", "intentic-machine updates --backups on"]);
    });

    // The engine's disk is cleared by itself when it runs short (sandbox-rounds/host-reserve/host-reserve.ts) unless this is off.
    it("stores the engine disk's clearing off under its own key, and on as its absence", () => {
        const off = withSwitches({ sandboxTidy: false }, { disk: "off" });
        expect(off).toEqual({ sandboxTidy: false, engineDiskRelief: false });
        expect(withSwitches(off, { disk: "on" })).toEqual({ sandboxTidy: false });
    });

    // A sandbox nobody uses is put to sleep while the computer is short of memory (sandbox-rounds/memory-relief/memory-sleep.ts) unless
    // this is off.
    it("stores the memory sleep off under its own key, on as its absence, and shows it among the switches", () => {
        const off = withSwitches({ engineDiskRelief: false }, { memory: "off" });
        expect(off).toEqual({ engineDiskRelief: false, memorySleep: false });
        expect(withSwitches(off, { memory: "on" })).toEqual({ engineDiskRelief: false });
        expect(switchRows({}).find((row) => row.item.name === "memory")?.later).toEqual(["turn memory off", "intentic-machine updates --memory off"]);
        expect(switchRows(off).find((row) => row.item.name === "memory")?.item.tone).toBe("skip");
    });

    // The drive's reserve for the owner and CI (sandbox-rounds/host-reserve/host-reserve.ts): a number of GB, the default as its absence.
    it("stores the reserve in GB, the default as its absence, and shows it with the keeper's last reading while that is fresh", () => {
        const set = withSwitches({ engineDiskRelief: false }, { reserve: 120 });
        expect(set).toEqual({ engineDiskRelief: false, diskReserveGb: 120 });
        expect(withSwitches(set, { reserve: "default" })).toEqual({ engineDiskRelief: false });
        expect(withSwitches(set, { tidy: "off" })).toEqual({ ...set, sandboxTidy: false });
        const file = {
            v: 1 as const,
            at: 1_000,
            drive: "C:\\",
            driveTotalBytes: 1000 * 1024 ** 3,
            driveFreeBytes: 60 * 1024 ** 3,
            reserveBytes: 100 * 1024 ** 3,
            roomBytes: 0,
            rejected: [{ slug: "runner-omen", since: 1, reason: "C: is short" }],
        };
        const row = reserveRow({}, file, 2_000);
        expect(row.item).toEqual({
            tone: "warn",
            name: "reserve",
            meta: "100.0 GB of C:\\ kept free for you and CI (the default: 10% of the drive, 50 GB at least); 60.0 GB free now, room for runners 0 B; rejected: runner omen",
        });
        expect(row.later).toEqual(["set the drive's reserve", "intentic-machine updates --reserve <GB|default>"]);
        expect(reserveRow({ diskReserveGb: 30 }, file, 1_000 + 11 * 60_000).item).toEqual({
            tone: "ok",
            name: "reserve",
            meta: "30 GB of the drive under the engine's disk kept free for you and CI (your setting); runner sandboxes use only what is above it",
        });
    });
});

// cmd's echo of %USERPROFILE% arrived in the OEM code page; base64 of the UTF-8 arrives the same in every code page.
describe("profileFromBase64", () => {
    it("reads a profile with Polish letters in it as Windows names it", () => {
        const profile = "C:\\Users\\Zażółć Gęślą";
        expect(profileFromBase64(`${Buffer.from(profile, "utf8").toString("base64")}\r\n`)).toBe(profile);
    });

    it("answers nothing for what is not base64", () => {
        expect(profileFromBase64("")).toBeUndefined();
        expect(profileFromBase64("C:\\Users\\dev")).toBeUndefined();
        expect(profileFromBase64("powershell.exe : The term is not recognized")).toBeUndefined();
    });
});
