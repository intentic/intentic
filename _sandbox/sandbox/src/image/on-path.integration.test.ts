import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveOnPath } from "./on-path.js";

const PATH = process.env["PATH"];
let dir: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "on-path-"));
    process.env["PATH"] = dir;
});

afterEach(async () => {
    process.env["PATH"] = PATH;
    await rm(dir, { recursive: true, force: true });
});

test("a program installed after it was first looked for is found", async () => {
    const tool = join(dir, "late-tool");
    expect(await resolveOnPath("late-tool")).toBeUndefined();
    await writeFile(tool, "#!/bin/sh\n");
    expect(await resolveOnPath("late-tool")).toBeUndefined();
    await chmod(tool, 0o755);
    expect(await resolveOnPath("late-tool")).toBe(tool);
});
