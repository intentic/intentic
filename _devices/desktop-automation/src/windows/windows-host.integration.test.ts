import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { DesktopError } from "../types.js";
import { WindowsHost } from "./windows-host.js";

const EchoSchema = z.object({ pid: z.number(), value: z.string() });

/* Persistent WindowsHost plumbing driven against a stand-in Node/Bun script speaking the same JSON-line protocol:
   single-boot reuse, per-request error isolation, timeout kill + clean restart, and explicit close. */

const STAND_IN = `
import { createInterface } from "node:readline";
const say = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
say({ ready: true });
for await (const line of createInterface({ input: process.stdin })) {
    const req = JSON.parse(line);
    if (req.op === "echo") {
        say({ id: req.id, ok: true, data: { pid: process.pid, value: req.value } });
    } else if (req.op === "fail") {
        say({ id: req.id, error: "bad op: " + req.why });
    } else if (req.op === "hang") {
        await new Promise(() => {});
    } else if (req.op === "crash") {
        process.stderr.write("fatal crash\\n");
        process.exit(1);
    }
}
`;

let dir = "";
let script = "";

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "win-host-"));
    script = join(dir, "host.mjs");
    await writeFile(script, STAND_IN);
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

test("reuses one warm worker across calls, isolates errors, and restarts cleanly after timeout or crash", async () => {
    const host = new WindowsHost(process.execPath, [script], false);
    try {
        expect(host.running).toBe(false);
        const first = await host.callWith({ op: "echo", value: "a" }, EchoSchema);
        expect(host.running).toBe(true);
        const second = await host.callWith({ op: "echo", value: "b" }, EchoSchema);
        // Same worker process serves consecutive calls without respawning.
        expect(second?.pid).toBe(first?.pid);
        expect(second?.value).toBe("b");

        // A single failed request reports a DesktopError without killing the worker.
        await expect(host.call({ op: "fail", why: "denied" })).rejects.toThrow(DesktopError);
        const afterError = await host.callWith({ op: "echo", value: "c" }, EchoSchema);
        expect(afterError?.pid).toBe(first?.pid);

        // A hung call hits the deadline, kills the wedged worker, and the next call starts a fresh one.
        await expect(host.call({ op: "hang" }, 80)).rejects.toThrow(/did not answer/);
        expect(host.running).toBe(false);
        const restarted = await host.callWith({ op: "echo", value: "d" }, EchoSchema);
        expect(restarted?.pid).not.toBe(first?.pid);
        expect(restarted?.value).toBe("d");

        // A crashing worker surfaces its stderr and the next call recovers cleanly.
        await expect(host.call({ op: "crash" })).rejects.toThrow(/fatal crash/);
        const recovered = await host.callWith({ op: "echo", value: "e" }, EchoSchema);
        expect(recovered?.pid).not.toBe(restarted?.pid);
    } finally {
        host.close();
        expect(host.running).toBe(false);
    }
});
