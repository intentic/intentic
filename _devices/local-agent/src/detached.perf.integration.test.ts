import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { holdPidFile, livePidRecord, pidFileBody, releasePidFile } from "./detached.js";

const POLLS = 720;
const BOOT_ID_PATH = "/proc/sys/kernel/random/boot_id";

test("one hour of resident pidfile polls reads the pidfile and boot id once each and notices atomic replacements", async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "pid-poll-"));
    const pidPath = join(dir, "agent.pid");
    const stamp = new Date("2026-01-01T00:00:00Z");
    const boot = fs.existsSync(BOOT_ID_PATH) ? `id:${fs.readFileSync(BOOT_ID_PATH, "utf8").trim()}` : `at:${Math.round(Date.now() - process.uptime() * 1000)}`;
    const writeAtomically = (body: string): void => {
        const next = `${pidPath}.next`;
        fs.writeFileSync(next, body);
        fs.utimesSync(next, stamp, stamp);
        fs.renameSync(next, pidPath);
    };

    const record = { pid: process.pid, build: "1.0.0", supervisor: "systemd" } as const;
    fs.writeFileSync(pidPath, JSON.stringify({ ...record, boot }));
    fs.utimesSync(pidPath, stamp, stamp);

    const readSpy = jest.spyOn(fsp, "readFile");
    try {
        let heldCount = 0;
        for (let i = 0; i < POLLS; i += 1) {
            if (await holdPidFile(pidPath, dir, record)) {
                heldCount += 1;
            }
        }
        const body = await pidFileBody(record);
        const reads = readSpy.mock.calls.filter(([target]) => target === pidPath || target === BOOT_ID_PATH).length;

        expect(heldCount).toBe(POLLS);
        expect(JSON.parse(body)).toMatchObject(record);

        // Atomic replacement with the exact same byte length and mtime must be noticed immediately.
        const replaced = { pid: process.pid, build: "1.0.1", supervisor: "systemd" } as const;
        writeAtomically(JSON.stringify({ ...replaced, boot }));
        const afterReplace = await livePidRecord(pidPath);
        expect(afterReplace).toEqual(replaced);

        // Releasing the pidfile clears the file and lets a later lease check restore it.
        expect(await releasePidFile(pidPath, process.pid)).toBe(true);
        expect(await livePidRecord(pidPath)).toBeUndefined();
        expect(await holdPidFile(pidPath, dir, record)).toBe(true);
        expect(await livePidRecord(pidPath)).toEqual(record);

        const result = `${heldCount} ${afterReplace?.build ?? "none"} released restored`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF local-agent-pid-poll ${reads} ${result}\n`);
        } else {
            expect(reads).toBeLessThanOrEqual(2);
        }
    } finally {
        readSpy.mockRestore();
        fs.rmSync(dir, { force: true, recursive: true });
    }
});
