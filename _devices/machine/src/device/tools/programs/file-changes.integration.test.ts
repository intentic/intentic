import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { onFileChange } from "./file-changes.js";

let dir = "";
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "file-changes-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

test("a line written right behind one already heard is heard too, though the runtime drops its event", async () => {
    const log = join(dir, "burst.log");
    writeFileSync(log, "");
    const reads: string[] = [];
    const unwatch = onFileChange(log, () => {
        reads.push(readFileSync(log, "utf8"));
        if (reads.length === 1) {
            appendFileSync(log, "listening\n");
        }
    });
    try {
        appendFileSync(log, "starting\n");
        await waitFor(() => expect(reads.at(-1)).toBe("starting\nlistening\n"), SETTLES);
    } finally {
        unwatch?.();
    }
});
