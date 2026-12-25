import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexThreadExists } from "./codex-sessions.js";

test("a thread exists where its rollout lives in the home's sessions tree, and nowhere else", async () => {
    const home = await mkdtemp(join(tmpdir(), "codex-sessions-"));
    try {
        expect(await codexThreadExists(home, "thr-1")).toBe(false);
        const day = join(home, "sessions", "2026", "07", "11");
        await mkdir(day, { recursive: true });
        await writeFile(join(day, "rollout-2026-07-11T00-00-00-thr-1.jsonl"), "{}\n");
        expect(await codexThreadExists(home, "thr-1")).toBe(true);
        expect(await codexThreadExists(home, "thr-3")).toBe(false);
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});
