import { mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { type AutomationsStore, consecutiveFailures, fileAutomationsStore } from "./automations-store.js";
import { automationConfig } from "../harness/route-stores.testing.js";

// Fresh temp paths; `.intentic` doesn't exist yet, so the store must create it on write.
const tempStore = (): { store: AutomationsStore; path: string; runsPath: string } => {
    const dir = join(mkdtempSync(join(tmpdir(), "autos-")), `${STATE_DIR}`);
    const path = join(dir, "automations.json");
    const runsPath = join(dir, "automation-runs.json");
    return { store: fileAutomationsStore(path, runsPath), path, runsPath };
};

test("upsert appends, then edits by id keeping the run history", async () => {
    const { store } = tempStore();
    expect(await store.list()).toEqual([]);
    await store.upsert(automationConfig("inbox"));
    await store.upsert(automationConfig("standup", { trigger: { kind: "schedule", cron: "0 9 * * *" } }));
    expect((await store.list()).map((record) => record.id)).toEqual(["inbox", "standup"]);
    await store.recordRun("inbox", { at: 1, outcome: "completed" });
    // Re-upserting the same id edits the config but keeps the recorded runs.
    await store.upsert(automationConfig("inbox", { trigger: { kind: "schedule", cron: "*/5 * * * *" }, enabled: false }));
    const edited = await store.get("inbox");
    expect(edited?.trigger).toEqual({ kind: "schedule", cron: "*/5 * * * *" });
    expect(edited?.enabled).toBe(false);
    expect(edited?.runs).toEqual([{ at: 1, outcome: "completed" }]);
    expect(await store.list()).toHaveLength(2);
});

// The sandbox's own switch-off for failing (run-fire.ts quarantineIfSpinning) is kept with its reason, which is what keeps
// it among the failing; a switch-on by any door ends it, and a switch that moved nothing writes nothing.
test("a switch-off for failing keeps its mark until the automation is switched on, by the switch or by a save", async () => {
    const { store } = tempStore();
    const mark = { at: 5, failures: 3 };
    await store.upsert(automationConfig("nightly"));
    expect(await store.setEnabled("missing", false)).toBe("missing");
    expect(await store.setEnabled("nightly", false, mark)).toBe("changed");
    expect(await store.get("nightly")).toEqual({ ...automationConfig("nightly"), enabled: false, quarantined: mark, runs: [] });
    // Already off: neither moved nor re-marked.
    expect(await store.setEnabled("nightly", false, { at: 9, failures: 4 })).toBe("unchanged");
    expect((await store.get("nightly"))?.quarantined).toEqual(mark);
    // An edit that leaves it off keeps the mark it carries.
    await store.upsert({ ...automationConfig("nightly", { prompt: "fixed" }), enabled: false, quarantined: mark });
    expect((await store.get("nightly"))?.quarantined).toEqual(mark);

    expect(await store.setEnabled("nightly", true)).toBe("changed");
    expect(Object.keys((await store.get("nightly")) ?? {})).not.toContain("quarantined");

    // A save switching it on drops a mark it still carried, and a switch-off by hand never leaves one.
    await store.setEnabled("nightly", false, mark);
    await store.upsert({ ...automationConfig("nightly"), quarantined: mark });
    expect(Object.keys((await store.get("nightly")) ?? {})).not.toContain("quarantined");
    expect(await store.setEnabled("nightly", false)).toBe("changed");
    expect(Object.keys((await store.get("nightly")) ?? {})).not.toContain("quarantined");
});

test("runs are kept newest first and capped, in the ledger alone, and go with their automation: one re-created under its id starts with none", async () => {
    const { store, path, runsPath } = tempStore();
    await store.upsert(automationConfig("inbox"));
    await store.upsert(automationConfig("standup"));
    const manifest = await readFile(path, "utf8");
    for (let at = 1; at <= 25; at++) {
        await store.recordRun("inbox", { at, outcome: "completed" });
    }
    await store.recordRun("standup", { at: 2, outcome: "completed", conversationId: "cnv_1" });
    // A run for an id that no longer exists is dropped, not a throw.
    await store.recordRun("gone", { at: 1, outcome: "error", detail: "boom" });
    expect((await store.get("inbox"))?.runs.map((run) => run.at)).toEqual(Array.from({ length: 20 }, (_, index) => 25 - index));
    // The manifest is a tracked file a person edits: a fire never touches it.
    expect(await readFile(path, "utf8")).toBe(manifest);

    expect(await store.remove("inbox")).toBe(true);
    expect(await store.remove("inbox")).toBe(false);
    expect(JSON.parse(await readFile(runsPath, "utf8"))).toEqual({ standup: [{ at: 2, outcome: "completed", conversationId: "cnv_1" }] });
    await store.upsert(automationConfig("inbox"));
    expect((await store.get("inbox"))?.runs).toEqual([]);
});

test("a corrupt or schema-invalid manifest reads as empty rather than throwing", async () => {
    const { store, path } = tempStore();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{ not valid json");
    expect(await store.list()).toEqual([]);
    await writeFile(
        path,
        JSON.stringify([
            { id: "x", trigger: { kind: "bogus" }, prompt: "p", models: [{ provider: "claude", model: "claude-sonnet-4-6" }], enabled: true },
        ]),
    );
    expect(await store.list()).toEqual([]);
});

// A damaged ledger only costs run history; the manifest decides an automation exists and must keep firing.
test("a corrupt ledger costs the history but still lists and fires the automations", async () => {
    const { store, runsPath } = tempStore();
    await store.upsert(automationConfig("inbox"));
    await store.recordRun("inbox", { at: 1, outcome: "completed" });
    await writeFile(runsPath, "{ not valid json");

    expect((await store.list()).map((record) => [record.id, record.runs])).toEqual([["inbox", []]]);
    // A later recordRun rebuilds the ledger from scratch.
    await store.recordRun("inbox", { at: 2, outcome: "completed" });
    expect((await store.get("inbox"))?.runs).toEqual([{ at: 2, outcome: "completed" }]);
});

// Runs are newest-first; only `error` extends the streak. `skipped` and `interrupted` end it without counting as
// failures; `carried`, a run the sandbox moved on or booked again by itself, is passed over.
test("consecutiveFailures counts errors from the newest run and stops at the first survivor", () => {
    const run = (outcome: "completed" | "skipped" | "error" | "interrupted" | "carried") => ({ at: 1, outcome });
    expect(consecutiveFailures([])).toBe(0);
    expect(consecutiveFailures([run("error"), run("error"), run("completed")])).toBe(2);
    expect(consecutiveFailures([run("completed"), run("error"), run("error")])).toBe(0);
    expect(consecutiveFailures([run("error"), run("error")])).toBe(2);
    expect(consecutiveFailures([run("error"), run("skipped"), run("error")])).toBe(1);
    expect(consecutiveFailures([run("error"), run("interrupted"), run("error")])).toBe(1);
    expect(consecutiveFailures([run("carried"), run("carried"), run("completed")])).toBe(0);
    expect(consecutiveFailures([run("error"), run("carried"), run("error"), run("completed")])).toBe(2);
});
