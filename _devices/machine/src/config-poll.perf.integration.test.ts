import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const POLLS = 720;

const home = fs.mkdtempSync(join(tmpdir(), "machine-config-poll-"));
process.env["HOME"] = home;
process.env["USERPROFILE"] = home;

const { baseDir, machineConfigPath } = await import("./config.js");
const { configPath: deviceConfigPath, readDeviceConfig } = await import("./device/config.js");
const { readState } = await import("./sync/config.js");
const { readMachineConfig } = await import("./environments/machine.js");

const syncConfigPath = join(baseDir, "sync.json");

afterAll(() => {
    fs.rmSync(home, { force: true, recursive: true });
});

test("one hour of resident config polls reads device, sync and machine configs once each and notices atomic replacements", async () => {
    const stamp = new Date("2026-01-01T00:00:00Z");
    const write = (target: string, body: string): void => {
        fs.writeFileSync(target, body, "utf8");
        fs.utimesSync(target, stamp, stamp);
    };
    const replaceAtomically = (target: string, body: string): void => {
        const next = `${target}.next`;
        write(next, body);
        fs.renameSync(next, target);
    };

    fs.mkdirSync(baseDir, { recursive: true });
    const deviceFirst = JSON.stringify({
        links: [{ sandboxUrl: "https://sandbox-aaaa1111bbbb.intentic.dev", id: "laptop-1", token: "tok-1", scopes: {} }],
    });
    const deviceOther = JSON.stringify({
        links: [{ sandboxUrl: "https://sandbox-cccc2222dddd.intentic.dev", id: "laptop-2", token: "tok-2", scopes: {} }],
    });
    expect(deviceFirst.length).toBe(deviceOther.length);

    const syncFirst = JSON.stringify({
        pairings: [
            {
                sandboxUrl: "https://sandbox-aaaa1111bbbb.intentic.dev",
                sandboxId: "sandbox-aaaa1111bbbb-intentic-dev",
                mode: "sync",
                localDir: join(home, "work-a"),
                syncToken: "ist_a",
            },
        ],
    });
    const syncOther = JSON.stringify({
        pairings: [
            {
                sandboxUrl: "https://sandbox-cccc2222dddd.intentic.dev",
                sandboxId: "sandbox-cccc2222dddd-intentic-dev",
                mode: "sync",
                localDir: join(home, "work-b"),
                syncToken: "ist_b",
            },
        ],
    });
    expect(syncFirst.length).toBe(syncOther.length);

    const machineFirst = JSON.stringify({ children: ["archlinux"], sandboxSleepMinutes: 30 });
    const machineOther = JSON.stringify({ children: ["ubuntu240"], sandboxSleepMinutes: 45 });
    expect(machineFirst.length).toBe(machineOther.length);

    write(deviceConfigPath, deviceFirst);
    write(syncConfigPath, syncFirst);
    write(machineConfigPath, machineFirst);

    const watched = new Set<unknown>([deviceConfigPath, syncConfigPath, machineConfigPath]);
    const readSpy = jest.spyOn(fsp, "readFile");
    try {
        let linkMatches = 0;
        let pairingMatches = 0;
        let childMatches = 0;
        for (let i = 0; i < POLLS; i += 1) {
            const [device, sync, machine] = await Promise.all([readDeviceConfig(), readState(), readMachineConfig()]);
            if (device.links[0]?.id === "laptop-1") {
                linkMatches += 1;
            }
            if (sync.pairings[0]?.sandboxId === "sandbox-aaaa1111bbbb-intentic-dev") {
                pairingMatches += 1;
            }
            if (machine.children?.[0] === "archlinux") {
                childMatches += 1;
            }
        }
        const reads = readSpy.mock.calls.filter(([target]) => watched.has(target)).length;
        expect(linkMatches).toBe(POLLS);
        expect(pairingMatches).toBe(POLLS);
        expect(childMatches).toBe(POLLS);

        // Atomic replacements with identical byte length and mtime must be noticed immediately.
        replaceAtomically(deviceConfigPath, deviceOther);
        replaceAtomically(syncConfigPath, syncOther);
        replaceAtomically(machineConfigPath, machineOther);
        const [deviceAfter, syncAfter, machineAfter] = await Promise.all([readDeviceConfig(), readState(), readMachineConfig()]);
        expect(deviceAfter.links[0]?.id).toBe("laptop-2");
        expect(syncAfter.pairings[0]?.sandboxId).toBe("sandbox-cccc2222dddd-intentic-dev");
        expect(machineAfter.children?.[0]).toBe("ubuntu240");

        // Deleting all three files must fall back to empty defaults.
        fs.unlinkSync(deviceConfigPath);
        fs.unlinkSync(syncConfigPath);
        fs.unlinkSync(machineConfigPath);
        const [deviceGone, syncGone, machineGone] = await Promise.all([readDeviceConfig(), readState(), readMachineConfig()]);
        expect(deviceGone).toEqual({ links: [] });
        expect(syncGone).toEqual({ pairings: [] });
        expect(machineGone).toEqual({});

        const result = `${linkMatches}/${pairingMatches}/${childMatches} ${deviceAfter.links[0]?.id} ${syncAfter.pairings[0]?.sandboxId} ${machineAfter.children?.[0]} absent`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-config-poll ${reads} ${result}\n`);
        } else {
            expect(reads).toBe(3);
        }
    } finally {
        readSpy.mockRestore();
    }
});
