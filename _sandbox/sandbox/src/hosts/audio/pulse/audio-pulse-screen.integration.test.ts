import { watch } from "node:fs";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { watchScreenFolder } from "./audio-pulse-screen.js";

// 2026-12-23: every command run into the container leaves `runc-process…` files in the screen's folder, a dozen in forty
// seconds, and each woke the pass that looks for the pipe: an idle daemon was never idle.
test("the screen's folder is heard for its pipe alone, not for what else is written there", async () => {
    const dir = await mkdtemp(join(tmpdir(), "screen-folder-"));
    let heard = 0;
    const stop = watchScreenFolder(join(dir, "sound"), () => (heard += 1));
    // What a watch on the folder says, so the other file is known to have been seen.
    const said: (string | null)[] = [];
    const everything = watch(dir, (_event, name) => said.push(name));
    try {
        await writeFile(join(dir, "runc-process1"), "");
        await waitFor(() => expect(said).toContain("runc-process1"));
        expect(heard).toBe(0);
        // Made under another name and put in place.
        await writeFile(join(dir, "sound.new"), "");
        await rename(join(dir, "sound.new"), join(dir, "sound"));
        await waitFor(() => expect(heard).toBeGreaterThan(0));
    } finally {
        stop();
        everything.close();
        await rm(dir, { recursive: true, force: true });
    }
});
