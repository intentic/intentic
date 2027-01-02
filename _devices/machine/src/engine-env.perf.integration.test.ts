import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { readActiveEngine } from "./engine-env.js";

test("one hour of resident polls reads one engine record and notices an atomic replacement", () => {
    const home = fs.mkdtempSync(join(tmpdir(), "engine-poll-"));
    const dir = join(home, STATE_DIR, "engine");
    const file = join(dir, "engine.json");
    const stamp = new Date("2026-01-01T00:00:00Z");
    const write = (target: string, host: string): void => {
        fs.writeFileSync(target, JSON.stringify({ engine: "intentic", host, certPath: "certs", bin: "bin" }));
        fs.utimesSync(target, stamp, stamp);
    };
    const read = jest.spyOn(fs, "readFileSync");
    try {
        fs.mkdirSync(dir, { recursive: true });
        write(file, "first");
        const hosts = Array.from({ length: 720 }, () => readActiveEngine(home)?.host);
        expect(hosts).toEqual(Array.from({ length: 720 }, () => "first"));
        const reads = read.mock.calls.filter(([path]) => path === file).length;
        expect(reads).toBeGreaterThan(0);
        write(`${file}.next`, "other");
        fs.renameSync(`${file}.next`, file);
        expect(readActiveEngine(home)?.host).toBe("other");
        fs.unlinkSync(file);
        expect(readActiveEngine(home)).toBeUndefined();
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-engine ${reads} ${hosts.length} first, other, absent\n`);
        } else {
            expect(reads).toBe(1);
        }
    } finally {
        read.mockRestore();
        fs.rmSync(home, { force: true, recursive: true });
    }
});
