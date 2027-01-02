import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { autostart, beforeSignIn, linuxDesktopEntry, macLaunchAgentXml, type AutostartSpec } from "./autostart.js";
import { WINDOWS_LAUNCH_STUB, type CliLauncher } from "./launcher.js";
import { disableLinger } from "./linger.js";
import { ensureUserManager, systemdUserAvailable } from "./user-manager.js";

const SYSTEMD_MARKER = "/run/systemd/system";
const LINGER_PREFIX = "/var/lib/systemd/linger/";

interface FakeSpawnReply {
    readonly status: number;
    readonly stdout: string;
    readonly stderr: string;
}

const isArgList = (value: readonly string[] | cp.SpawnSyncOptions | undefined): value is readonly string[] => Array.isArray(value);

const mockSpawnSync = (respond: (command: string, args: readonly string[]) => FakeSpawnReply) => {
    function fakeSpawn(command: string): cp.SpawnSyncReturns<Buffer<ArrayBuffer>>;
    function fakeSpawn(command: string, options: cp.SpawnSyncOptionsWithStringEncoding): cp.SpawnSyncReturns<string>;
    function fakeSpawn(command: string, options: cp.SpawnSyncOptionsWithBufferEncoding): cp.SpawnSyncReturns<Buffer<ArrayBuffer>>;
    function fakeSpawn(command: string, options?: cp.SpawnSyncOptions): cp.SpawnSyncReturns<string | Buffer<ArrayBuffer>>;
    function fakeSpawn(command: string, args: readonly string[], options: cp.SpawnSyncOptionsWithStringEncoding): cp.SpawnSyncReturns<string>;
    function fakeSpawn(command: string, args: readonly string[], options: cp.SpawnSyncOptionsWithBufferEncoding): cp.SpawnSyncReturns<Buffer<ArrayBuffer>>;
    function fakeSpawn(command: string, args?: readonly string[], options?: cp.SpawnSyncOptions): cp.SpawnSyncReturns<string | Buffer<ArrayBuffer>>;
    function fakeSpawn(
        command: string,
        argsOrOptions?: readonly string[] | cp.SpawnSyncOptions,
        maybeOptions?: cp.SpawnSyncOptions,
    ): cp.SpawnSyncReturns<string | Buffer<ArrayBuffer>> {
        const args = isArgList(argsOrOptions) ? argsOrOptions : [];
        const options = isArgList(argsOrOptions) ? maybeOptions : argsOrOptions;
        const { status, stdout, stderr } = respond(command, args);
        if (options?.encoding !== undefined && options.encoding !== "buffer") {
            return { pid: 1, output: [null, stdout, stderr], stdout, stderr, status, signal: null };
        }
        const out = Buffer.from(stdout);
        const err = Buffer.from(stderr);
        return { pid: 1, output: [null, out, err], stdout: out, stderr: err, status, signal: null };
    }
    return jest.spyOn(cp, "spawnSync").mockImplementation(fakeSpawn);
};

const okSpawn = (stdout = ""): FakeSpawnReply => ({ status: 0, stdout, stderr: "" });
const failSpawn = (stderr = ""): FakeSpawnReply => ({ status: 1, stdout: "", stderr });

test("autostart avoids redundant systemctl, loginctl, reg.exe and schtasks.exe subprocess spawns", async () => {
    const home = fs.mkdtempSync(join(os.tmpdir(), "autostart-spawns-"));
    const binDir = join(home, "bin");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(join(binDir, WINDOWS_LAUNCH_STUB), "");
    const launcher: CliLauncher = [join(binDir, "intentic-machine")];
    const spec: AutostartSpec = {
        id: "intentic-machine",
        windowsRunValue: "IntenticMachine",
        desktopName: "Intentic Machine",
        desktopComment: "Connect this device",
        logPath: join(home, ".intentic", "machine", "machine.log"),
        launchAgent: { label: "dev.intentic.machine" },
        detachedArgs: ["run"],
        foregroundArgs: ["run", "--foreground"],
        failureNote: (reason) => reason,
    };

    const origPlatform = process.platform;
    const origExists = fs.existsSync;
    const homedirSpy = jest.spyOn(os, "homedir").mockReturnValue(home);
    let fakeSystemdBooted = false;
    let fakeLingerOn = false;
    let windowsTaskPresent = false;
    let spawns = 0;

    const existsSpy = jest.spyOn(fs, "existsSync").mockImplementation((target) => {
        const path = String(target);
        if (path === SYSTEMD_MARKER) {
            return fakeSystemdBooted;
        }
        if (path.startsWith(LINGER_PREFIX)) {
            return fakeLingerOn;
        }
        return origExists(target);
    });
    const spawnSpy = mockSpawnSync((command, args) => {
        spawns += 1;
        if (command === "systemctl") {
            if (args.includes("is-system-running")) {
                return fakeSystemdBooted ? okSpawn("running\n") : failSpawn("System has not been booted with systemd\n");
            }
            return fakeSystemdBooted ? okSpawn() : failSpawn();
        }
        if (command === "loginctl") {
            return okSpawn();
        }
        if (command === "launchctl") {
            if (args[0] === "bootout") {
                return okSpawn();
            }
            return failSpawn("No such process\n");
        }
        if (command.endsWith("schtasks.exe")) {
            if (args.includes("/query")) {
                return windowsTaskPresent ? okSpawn() : failSpawn("ERROR: not found\n");
            }
            return okSpawn();
        }
        if (command.endsWith("reg.exe")) {
            return okSpawn();
        }
        return failSpawn();
    });

    try {
        // 1. Non-systemd Linux (e.g. Intentic OS, container, non-systemd WSL).
        Object.defineProperty(process, "platform", { value: "linux", configurable: true });
        fakeSystemdBooted = false;
        fakeLingerOn = false;
        const desktopDir = join(home, ".config", "autostart");
        fs.mkdirSync(desktopDir, { recursive: true });
        const staleEntry = `${linuxDesktopEntry(spec, launcher)}X-Old=1\n`;
        const desktopFile = join(desktopDir, `${spec.id}.desktop`);

        const linuxEntry = autostart(spec, launcher, () => undefined);
        let nonSystemdAvail = 0;
        let nonSystemdEnsure = 0;
        let staleInspections = 0;
        let nonSystemdStarts = 0;
        for (let i = 0; i < 5; i += 1) {
            if (systemdUserAvailable()) {
                nonSystemdAvail += 1;
            }
            if (await ensureUserManager(spec)) {
                nonSystemdEnsure += 1;
            }
            fs.writeFileSync(desktopFile, staleEntry);
            const inspected = await linuxEntry.inspect();
            if (inspected.kind === "xdg" && inspected.state === "stale") {
                staleInspections += 1;
            }
            if (await linuxEntry.start()) {
                nonSystemdStarts += 1;
            }
            await linuxEntry.unregister();
        }
        const xdg1 = await linuxEntry.register();
        const xdg2 = await linuxEntry.register({ repair: true });

        // 2. Systemd-booted Linux with user manager running and linger already on, plus disableLinger when already off.
        fakeSystemdBooted = true;
        fakeLingerOn = true;
        let systemdRegisters = 0;
        for (let i = 0; i < 5; i += 1) {
            if ((await linuxEntry.register()) === "systemd") {
                systemdRegisters += 1;
            }
        }
        fakeLingerOn = false;
        let disableClean = 0;
        for (let i = 0; i < 5; i += 1) {
            if (disableLinger() === undefined) {
                disableClean += 1;
            }
        }

        // 3. Windows: missing task falling back to Run key (inspect), task start retries, and beforeSignIn without args.
        Object.defineProperty(process, "platform", { value: "win32", configurable: true });
        const winEntry = autostart(spec, launcher, () => undefined);
        windowsTaskPresent = false;
        let runKeyFallback = 0;
        for (let i = 0; i < 10; i += 1) {
            const inspected = await winEntry.inspect();
            if (inspected.kind === "run-key" && inspected.state === "current") {
                runKeyFallback += 1;
            }
        }
        windowsTaskPresent = true;
        let winStarts = 0;
        for (let i = 0; i < 10; i += 1) {
            if (await winEntry.start()) {
                winStarts += 1;
            }
        }
        let noBeforeSignIn = 0;
        for (let i = 0; i < 5; i += 1) {
            if (beforeSignIn(spec, launcher) === undefined) {
                noBeforeSignIn += 1;
            }
        }

        // 4. macOS: missing-plist start and successful-bootout unregister avoid redundant launchctl spawns.
        Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
        const macEntry = autostart(spec, launcher, () => undefined);
        const plistDir = join(home, "Library", "LaunchAgents");
        const plistFile = join(plistDir, "dev.intentic.machine.plist");
        let macMissingStarts = 0;
        for (let i = 0; i < 5; i += 1) {
            if (await macEntry.start()) {
                macMissingStarts += 1;
            }
        }
        fs.mkdirSync(plistDir, { recursive: true });
        const stalePlist = macLaunchAgentXml(spec, spec.launchAgent!, launcher).replace("<true/>", "<false/>");
        let macStaleInspect = 0;
        for (let i = 0; i < 5; i += 1) {
            fs.writeFileSync(plistFile, stalePlist);
            const inspected = await macEntry.inspect();
            if (inspected.kind === "launchd" && inspected.state === "stale") {
                macStaleInspect += 1;
            }
            await macEntry.unregister();
        }

        const measured = spawns;
        expect(nonSystemdAvail).toBe(0);
        expect(nonSystemdEnsure).toBe(0);
        expect(staleInspections).toBe(5);
        expect(nonSystemdStarts).toBe(0);
        expect(xdg1).toBe("xdg");
        expect(xdg2).toBe("xdg");
        expect(systemdRegisters).toBe(5);
        expect(disableClean).toBe(5);
        expect(runKeyFallback).toBe(10);
        expect(winStarts).toBe(10);
        expect(noBeforeSignIn).toBe(5);
        expect(macMissingStarts).toBe(0);
        expect(macStaleInspect).toBe(5);

        const result = `stale=${staleInspections} xdg=${xdg1}/${xdg2} systemd=${systemdRegisters} disable=${disableClean} runKey=${runKeyFallback} winStart=${winStarts} macStale=${macStaleInspect}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF local-agent-autostart-spawns ${measured} ${result}\n`);
        } else {
            expect(measured).toBeLessThanOrEqual(50);
        }
    } finally {
        Object.defineProperty(process, "platform", { value: origPlatform, configurable: true });
        spawnSpy.mockRestore();
        existsSpy.mockRestore();
        homedirSpy.mockRestore();
        fs.rmSync(home, { force: true, recursive: true });
    }
});
