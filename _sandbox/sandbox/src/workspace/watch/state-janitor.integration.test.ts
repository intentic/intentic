import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { pino } from "pino";
import { diskTree } from "../disk-tree.testing.js";
import { sweepStateAtBoot } from "./state-janitor.js";

test("the boot sweep empties tmp/ and the retired iq caches, and leaves every other state tree, declared or not, alone", async () => {
    const kept = [
        "secrets/auth/claude/auth.json",
        "records/artifacts/attachments/pic.png",
        "local/browser/reddit/Cookies",
        // No entry of the state table claims this one.
        "some-future-store/state.bin",
        "local/cache/code-counts.db",
        "local/cache/iqtool/keep",
    ];
    // iq was removed (2026-11-18); its index, churn folds and vector cache take about 1.2 GB nothing reads any more.
    const swept = ["local/tmp/demo/a", "local/tmp/build.log", "local/cache/iq/spool/a", "local/cache/iq/index.db", "local/cache/iq-churn/a", ...["", "-wal", "-shm"].map((suffix) => `local/cache/iq-vectors.db${suffix}`)];
    const root = await diskTree(Object.fromEntries([...kept, ...swept].map((path) => [`${STATE_DIR}/${path}`, "x"])));

    await sweepStateAtBoot(root, pino({ enabled: false }));

    expect(kept.filter((path) => !existsSync(join(root, STATE_DIR, path)))).toEqual([]);
    // The folder stays for the next writer.
    expect(await readdir(join(root, STATE_DIR, "local/tmp"))).toEqual([]);
    expect((await readdir(join(root, STATE_DIR, "local/cache"))).toSorted()).toEqual(["code-counts.db", "iqtool"]);
});
