import { mkdtempSync } from "node:fs";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The pause lives at ~/.intentic/machine/paused, derived from homedir() at import time, so HOME points at a throwaway
// dir before the dynamic import.
process.env["HOME"] = mkdtempSync(join(tmpdir(), "machine-pause-"));
process.env["USERPROFILE"] = process.env["HOME"];
const { readPausedAt } = await import("./indicator.js");
const { baseDir } = await import("../config.js");

// The person's stop for the mouse and keyboard: a file that is there but cannot be looked at must not read as lifted.
// A link that loops stands in for EACCES, which a test running as root cannot provoke.
test("only an absent pause file is no pause; one that cannot be read throws", async () => {
    const pausePath = join(baseDir, "paused");
    await mkdir(baseDir, { recursive: true });
    expect(await readPausedAt()).toBeUndefined();
    await writeFile(pausePath, "");
    expect(await readPausedAt()).toBeInstanceOf(Date);
    await rm(pausePath);
    await symlink("paused", pausePath);
    await expect(readPausedAt()).rejects.toThrow(expect.objectContaining({ code: "ELOOP" }));
});
