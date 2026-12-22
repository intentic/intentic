import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../logger.js";
import { createCursorHookService } from "../runtimes/cursor/cursor-hooks.js";

test("a suite that starts the Cursor hooks without naming a file writes a temp one, never the machine's", async () => {
    const hooks = createCursorHookService(mkdtempSync(join(tmpdir(), "cursor-fence-")), createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" }));
    await hooks.start();
    try {
        expect(await hooks.covers()).toBe(true);
        expect(hooks.paths().hooks.startsWith(tmpdir())).toBe(true);
    } finally {
        await hooks.close();
    }
});
