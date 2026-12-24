import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("turbo-cache-prune.mjs", import.meta.url));
const USED = "04137f9121293a29";
const OLD = "fba6a7d14ce0ee13";
const entry = (hash) => [`${hash}.tar.zst`, `${hash}-meta.json`, `${hash}-manifest.json`];

test("keeps this run's entries and whatever is no entry, says when there is something new to save, and drops nothing without a summary", (t) => {
    const root = mkdtempSync(join(tmpdir(), "turbo-cache-prune-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const [cache, runs, output] = ["turbo", "runs", "output"].map((name) => join(root, name));
    mkdirSync(cache);
    mkdirSync(runs);
    for (const name of [...entry(USED), ...entry(OLD), "daemon.log"]) {
        writeFileSync(join(cache, name), "x");
    }
    const prune = (statuses) => {
        if (statuses !== undefined) {
            writeFileSync(join(runs, "one.json"), JSON.stringify({ tasks: statuses.map((status) => ({ hash: USED, cache: { status } })) }));
        }
        writeFileSync(output, "");
        execFileSync("node", [SCRIPT, cache, runs], { env: { ...process.env, CACHE_RUN_STARTED: "0", GITHUB_OUTPUT: output } });
        return readFileSync(output, "utf8");
    };
    assert.equal(prune(undefined), "");
    assert.equal(readdirSync(cache).length, 7);
    assert.equal(prune(["HIT", "MISS"]), "new=true\n");
    assert.deepEqual(readdirSync(cache).toSorted(), [...entry(USED), "daemon.log"].toSorted());
    assert.equal(prune(["HIT"]), "");
});
