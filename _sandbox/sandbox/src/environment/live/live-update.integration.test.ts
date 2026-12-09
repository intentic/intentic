import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptLiveUpdate } from "./live-update.js";

/* The marker read off disk at boot: the moved values put into the environment given, nothing without a marker. */

const STARTED = { SANDBOX_PREVIOUS_IMAGE: "intentic-sandbox-rollback-lab:old", PATH: "/usr/bin" };
const MARKER = JSON.stringify({
    format: 1,
    state: "done",
    env: { SANDBOX_PREVIOUS_IMAGE: "intentic-sandbox-rollback-lab:new", SANDBOX_BASE_DIGEST: "sha256:new" },
    was: { SANDBOX_PREVIOUS_IMAGE: "intentic-sandbox-rollback-lab:old", SANDBOX_BASE_DIGEST: null },
});

describe("adoptLiveUpdate", () => {
    it("puts the moved values into the environment it is given, and leaves it alone without a marker", async () => {
        const dir = mkdtempSync(join(tmpdir(), "live-update-"));
        try {
            const path = join(dir, "live-update.json");
            const env = { ...STARTED };
            expect(await adoptLiveUpdate(env, path)).toEqual({});
            expect(env).toEqual(STARTED);
            writeFileSync(path, MARKER);
            await adoptLiveUpdate(env, path);
            expect(env.SANDBOX_PREVIOUS_IMAGE).toBe("intentic-sandbox-rollback-lab:new");
            expect(Object.entries(env)).toContainEqual(["SANDBOX_BASE_DIGEST", "sha256:new"]);
            expect(env.PATH).toBe("/usr/bin");
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
