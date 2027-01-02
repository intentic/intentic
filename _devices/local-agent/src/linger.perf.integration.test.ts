import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { enableLinger, lingerMarkerPath } from "./linger.js";

test("enableLinger reads os.userInfo once per call instead of three times", async () => {
    const dir = fs.mkdtempSync(join(os.tmpdir(), "linger-perf-"));
    const spec = { logPath: join(dir, "machine.log") };
    const origExists = fs.existsSync;
    let enabled = false;

    const userSpy = jest.spyOn(os, "userInfo");
    const existsSpy = jest.spyOn(fs, "existsSync").mockImplementation((target) => {
        if (String(target).startsWith("/var/lib/systemd/linger/")) {
            return enabled;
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
        enabled = true;
        const options = isArgList(argsOrOptions) ? maybeOptions : argsOrOptions;
        if (options?.encoding !== undefined && options.encoding !== "buffer") {
            return { pid: 1, output: [null, "", ""], stdout: "", stderr: "", status: 0, signal: null };
        }
        const empty = Buffer.alloc(0);
        return { pid: 1, output: [null, empty, empty], stdout: empty, stderr: empty, status: 0, signal: null };
    }
    const spawnSpy = jest.spyOn(cp, "spawnSync").mockImplementation(fakeSpawn);

    try {
        let markerWritten = 0;
        for (let i = 0; i < 50; i += 1) {
            enabled = false;
            fs.rmSync(lingerMarkerPath(spec), { force: true });
            await enableLinger(spec);
            if (origExists(lingerMarkerPath(spec))) {
                markerWritten += 1;
            }
        }
        const calls = userSpy.mock.calls.length;
        expect(markerWritten).toBe(50);

        const result = `markers=${markerWritten}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF local-agent-linger ${calls} ${result}\n`);
        } else {
            expect(calls).toBeLessThanOrEqual(50);
        }
    } finally {
        spawnSpy.mockRestore();
        existsSpy.mockRestore();
        userSpy.mockRestore();
        fs.rmSync(dir, { force: true, recursive: true });
    }
});
