import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { staleEntries } from "./turbo-cache-prune.mjs";

const SCRIPT = fileURLToPath(new URL("turbo-cache-prune.mjs", import.meta.url));
const USED = "04137f9121293a29";
const OLD = "fba6a7d14ce0ee13";
const entry = (hash) => [`${hash}.tar.zst`, `${hash}-meta.json`, `${hash}-manifest.json`];

test("only whole entries of tasks the run did not have are stale", () => {
    const names = [...entry(USED), ...entry(OLD), "daemon.log", "README"];
    assert.deepEqual(staleEntries(names, { tasks: [{ hash: USED }] }), entry(OLD));
    assert.deepEqual(staleEntries(entry(USED), { tasks: [{ hash: USED }] }), []);
});

test("prunes a directory by the run's summary, and drops nothing when the run left none", (t) => {
    const root = mkdtempSync(join(tmpdir(), "turbo-cache-prune-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const cache = join(root, "turbo");
    const runs = join(root, "runs");
    mkdirSync(cache);
    mkdirSync(runs);
    for (const name of [...entry(USED), ...entry(OLD)]) {
        writeFileSync(join(cache, name), "x");
    }
    const prune = () => execFileSync("node", [SCRIPT, cache, runs], { encoding: "utf8", env: { ...process.env, CACHE_RUN_STARTED: "0" } });

    assert.match(prune(), /no summary, so nothing is dropped/u);
    assert.equal(readdirSync(cache).length, 6);

    writeFileSync(join(runs, "one.json"), JSON.stringify({ execution: { startTime: 1, endTime: 2 }, tasks: [{ taskId: "a#build", hash: USED }] }));
    assert.match(prune(), /3 files kept, 3 from earlier commits dropped/u);
    assert.deepEqual(readdirSync(cache).toSorted(), entry(USED).toSorted());
});

test("says there is something new to save only when a task was executed", (t) => {
    const root = mkdtempSync(join(tmpdir(), "turbo-cache-prune-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const summary = join(root, "run.json");
    const output = join(root, "output");
    const outputsOf = (statuses) => {
        rmSync(output, { force: true });
        const tasks = statuses.map((status, i) => ({ taskId: `a#${String(i)}`, hash: USED, cache: { status } }));
        writeFileSync(summary, JSON.stringify({ execution: { startTime: 1, endTime: 2 }, tasks }));
        execFileSync("node", [SCRIPT, root, summary], { env: { ...process.env, CACHE_RUN_STARTED: "0", GITHUB_OUTPUT: output } });
        return existsSync(output) ? readFileSync(output, "utf8") : "";
    };

    assert.equal(outputsOf(["HIT", "MISS"]), "new=true\n");
    assert.equal(outputsOf(["HIT", "HIT"]), "");
});
