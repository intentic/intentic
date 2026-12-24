import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sleep } from "@intentic/base/async";
import { waitFor } from "@intentic/testing/bun";
import { watchScreenFolder } from "./audio-pulse-screen.js";

// 2026-12-23: every command run into the container leaves `runc-process…` files in the screen's folder, a dozen in forty
// seconds, and each woke the pass that looks for the pipe: an idle daemon was never idle.
test("the screen's folder is heard for its pipe alone, not for what else is written there", async () => {
    const dir = await mkdtemp(join(tmpdir(), "screen-folder-"));
    let heard = 0;
    const stop = watchScreenFolder(join(dir, "sound"), () => (heard += 1));
    try {
        await writeFile(join(dir, "runc-process1"), "");
        await rm(join(dir, "runc-process1"));
        await sleep(200);
        expect(heard).toBe(0);
        // Made under another name and put in place, and taken away again.
        await writeFile(join(dir, "sound.new"), "");
        await rename(join(dir, "sound.new"), join(dir, "sound"));
        await waitFor(() => expect(heard).toBeGreaterThan(0));
        // Bun's watch drops a second event of one name within a millisecond of the first, and no real pipe goes that soon.
        await sleep(50);
        const made = heard;
        await rm(join(dir, "sound"));
        await waitFor(() => expect(heard).toBeGreaterThan(made));
    } finally {
        stop();
        await rm(dir, { recursive: true, force: true });
    }
});
