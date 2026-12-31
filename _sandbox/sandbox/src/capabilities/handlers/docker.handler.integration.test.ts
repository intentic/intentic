import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { dropStaleEnginePids } from "./docker.handler.js";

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
