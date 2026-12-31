import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { dropStaleEnginePids, ENGINE_COMMAND } from "./docker.handler.js";

const own = readFileSync("/proc/self/comm", "utf8").trim();
const pidFile = (content: string): string => {
    const file = join(mkdtempSync(join(tmpdir(), "engine-pid-")), "docker.pid");
    writeFileSync(file, content);
    return file;
};

test("a pid file whose pid another program has now is removed, so dockerd starts", async () => {
    const file = pidFile(String(process.pid));
    expect(await dropStaleEnginePids([{ file, program: "dockerd" }])).toEqual([file]);
    expect(await pathExists(file)).toBe(false);
});

test("a pid file whose process is gone is removed", async () => {
    // Past the kernel's highest pid (2^22).
    const file = pidFile("4194305\n");
    expect(await dropStaleEnginePids([{ file, program: "dockerd" }])).toEqual([file]);
});

test("the pid file of a running engine stays, and so does one that holds no pid", async () => {
    const running = pidFile(`${process.pid}\n`);
    const empty = pidFile("");
    const missing = join(tmpdir(), "engine-pid-none", "docker.pid");
    const files = [running, empty, missing].map((file) => ({ file, program: own }));
    expect(await dropStaleEnginePids(files)).toEqual([]);
    expect(await pathExists(running)).toBe(true);
});

// The panel's line in a shell, with a dockerd that ends with each of `codes` in turn; answers how often it ran and each wait.
const engineEnding = (codes: readonly number[]): { readonly starts: number; readonly waits: readonly string[] } => {
    const bin = mkdtempSync(join(tmpdir(), "engine-bin-"));
    const log = (name: string): string[] => readFileSync(join(bin, name), "utf8").split("\n").filter((line) => line !== "");
    writeFileSync(join(bin, "starts"), "");
    writeFileSync(join(bin, "waits"), "");
    writeFileSync(join(bin, "codes"), codes.join("\n"));
    writeFileSync(join(bin, "dockerd"), `#!/bin/sh\necho start >> ${bin}/starts\nexit "$(sed -n "$(wc -l < ${bin}/starts)p" ${bin}/codes)"\n`, { mode: 0o755 });
    writeFileSync(join(bin, "sleep"), `#!/bin/sh\necho "$1" >> ${bin}/waits\n`, { mode: 0o755 });
    const run = spawnSync("sh", ["-c", ENGINE_COMMAND], { env: { PATH: `${bin}:/usr/bin:/bin` }, timeout: 20_000 });
    expect(run.status).toBe(0);
    return { starts: log("starts").length, waits: log("waits") };
};

test("an engine that fails to start or is killed is started again, waiting longer each time and never past about a minute", () => {
    expect(engineEnding([1, 137, 1, 1, 1, 1, 1, 1, 0])).toEqual({ starts: 9, waits: ["1", "2", "4", "8", "16", "32", "64", "64"] });
});

test("an engine asked to stop stays stopped", () => {
    expect(engineEnding([0])).toEqual({ starts: 1, waits: [] });
});
