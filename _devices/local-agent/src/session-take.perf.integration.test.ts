import * as cp from "node:child_process";
import * as fs from "node:fs";
import { takeSessionDisplay } from "./session-display.js";

const SYSTEMD_MARKER = "/run/systemd/system";

test("takeSessionDisplay skips spawning systemctl on a Linux machine not booted by systemd", () => {
    const origPlatform = process.platform;
    const origExists = fs.existsSync;
    let booted = false;
    let spawns = 0;

    const existsSpy = jest.spyOn(fs, "existsSync").mockImplementation((target) => {
        if (String(target) === SYSTEMD_MARKER) {
            return booted;
        }
        return origExists(target);
    });
    const isArgList = (value: readonly string[] | cp.SpawnSyncOptions | undefined): value is readonly string[] => Array.isArray(value);
    function fakeSpawn(command: string): cp.SpawnSyncReturns<Buffer<ArrayBuffer>>;
    function fakeSpawn(command: string, options: cp.SpawnSyncOptionsWithStringEncoding): cp.SpawnSyncReturns<string>;
    function fakeSpawn(command: string, options: cp.SpawnSyncOptionsWithBufferEncoding): cp.SpawnSyncReturns<Buffer<ArrayBuffer>>;
    function fakeSpawn(command: string, options?: cp.SpawnSyncOptions): cp.SpawnSyncReturns<string | Buffer<ArrayBuffer>>;
    function fakeSpawn(command: string, args: readonly string[], options: cp.SpawnSyncOptionsWithStringEncoding): cp.SpawnSyncReturns<string>;
    function fakeSpawn(command: string, args: readonly string[], options: cp.SpawnSyncOptionsWithBufferEncoding): cp.SpawnSyncReturns<Buffer<ArrayBuffer>>;
    function fakeSpawn(command: string, args?: readonly string[], options?: cp.SpawnSyncOptions): cp.SpawnSyncReturns<string | Buffer<ArrayBuffer>>;
    function fakeSpawn(
        _command: string,
        argsOrOptions?: readonly string[] | cp.SpawnSyncOptions,
        maybeOptions?: cp.SpawnSyncOptions,
    ): cp.SpawnSyncReturns<string | Buffer<ArrayBuffer>> {
        spawns += 1;
        const options = isArgList(argsOrOptions) ? maybeOptions : argsOrOptions;
        const outText = booted ? "DISPLAY=:0\nWAYLAND_DISPLAY=wayland-0\n" : "";
        const errText = booted ? "" : "System has not been booted with systemd\n";
        const status = booted ? 0 : 1;
        if (options?.encoding !== undefined && options.encoding !== "buffer") {
            return { pid: 1, output: [null, outText, errText], stdout: outText, stderr: errText, status, signal: null };
        }
        const stdout = Buffer.from(outText);
        const stderr = Buffer.from(errText);
        return { pid: 1, output: [null, stdout, stderr], stdout, stderr, status, signal: null };
    }
    const spawnSpy = jest.spyOn(cp, "spawnSync").mockImplementation(fakeSpawn);

    try {
        Object.defineProperty(process, "platform", { value: "linux", configurable: true });
        booted = false;
        let emptyCount = 0;
        for (let i = 0; i < 50; i += 1) {
            const env: NodeJS.ProcessEnv = {};
            takeSessionDisplay(env);
            if (env["DISPLAY"] === undefined && env["WAYLAND_DISPLAY"] === undefined) {
                emptyCount += 1;
            }
        }
        const measured = spawns;

        // With systemd booted, display variables are still adopted into an empty environment.
        booted = true;
        const adopted: NodeJS.ProcessEnv = {};
        takeSessionDisplay(adopted);
        expect(adopted).toEqual({ DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" });
        expect(emptyCount).toBe(50);

        const result = `empty=${emptyCount} adopted=${adopted["DISPLAY"]}/${adopted["WAYLAND_DISPLAY"]}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF local-agent-session-take ${measured} ${result}\n`);
        } else {
            expect(measured).toBe(0);
        }
    } finally {
        Object.defineProperty(process, "platform", { value: origPlatform, configurable: true });
        spawnSpy.mockRestore();
        existsSpy.mockRestore();
    }
});
