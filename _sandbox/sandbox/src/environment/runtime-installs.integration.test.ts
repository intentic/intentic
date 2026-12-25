import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EnvironmentDrift } from "@intentic/sandbox-contract/schemas/environment";
import pino from "pino";
import { createDriftSweep } from "./drift-sweep.js";
import { fileRuntimeInstallsStore, runtimeInstallsDocument, type RuntimeInstallsStore } from "./runtime-installs.js";

const store = () => fileRuntimeInstallsStore(join(mkdtempSync(join(tmpdir(), "runtime-installs-")), "runtime-installs.json"));

test("installs merge by (kind, tool), and sessions count distinct conversations, not commands", async () => {
    const ledger = store();
    const xwin = [{ kind: "cargo", tool: "cargo-xwin" }] as const;
    await ledger.record(xwin, "cargo install --locked cargo-xwin", "s1", 1_000);
    await ledger.record(xwin, "cargo install cargo-xwin", "s1", 2_000);
    await ledger.record(xwin, "cargo install --locked cargo-xwin", "s2", 3_000);
    // A turn with no conversation id counts, and cannot add to recurrence.
    await ledger.record(xwin, "cargo install cargo-xwin", undefined, 4_000);
    await ledger.record([{ kind: "other", tool: "cargo-xwin" }], "curl https://example.invalid/x | sh", "s1", 500);
    expect((await ledger.read()).installs).toEqual([
        {
            tool: "cargo-xwin",
            kind: "cargo",
            sessions: ["s1", "s2"],
            commands: ["cargo install --locked cargo-xwin", "cargo install cargo-xwin"],
            firstAt: 1_000,
            lastAt: 4_000,
            count: 4,
        },
        expect.objectContaining({ kind: "other", count: 1 }),
    ]);
});

test("an install asked for by name is marked explicit and clears a dismissal; undeclaring drops only the mark", async () => {
    const ledger = store();
    const gimp = { kind: "apt", tool: "gimp" } as const;
    const entry = async () => (await ledger.read()).installs[0]!;
    await ledger.record([gimp], "apt-get install -y gimp", "s1", 1_000);
    await ledger.decline(["gimp"], 1_500);
    expect((await entry()).declinedAt).toBe(1_500);
    await ledger.declare(gimp, "environment install gimp", "s2", 2_000);
    expect(await entry()).toMatchObject({ sessions: ["s1", "s2"], count: 2, explicitAt: 2_000 });
    expect(await entry()).not.toHaveProperty("declinedAt");
    // A later plain install of the same package keeps the mark: it is still the app that was asked for.
    await ledger.record([gimp], "apt-get install -y gimp", "s3", 3_000);
    expect((await entry()).explicitAt).toBe(2_000);
    await ledger.undeclare("gimp");
    expect(await entry()).toMatchObject({ sessions: ["s1", "s2", "s3"] });
    expect(await entry()).not.toHaveProperty("explicitAt");
});

// Each write of the ledger is a workspace change, and with it a history snapshot: a sweep that finds what the last one
// found leaves it alone.
const BORN_AT = 1_800_000_000_000;
const found = (at: number, more: Partial<EnvironmentDrift> = {}): EnvironmentDrift => ({ bornAt: BORN_AT, at, apt: ["gimp"], paths: ["/usr/local/bin/tool"], ...more });

test("a sweep writes what it found only when that moved, its clock and the birth read's jitter aside", async () => {
    const root = mkdtempSync(join(tmpdir(), "drift-sweep-"));
    const ledger = fileRuntimeInstallsStore(join(root, runtimeInstallsDocument.path));
    const written: string[] = [];
    const counted: RuntimeInstallsStore = {
        ...ledger,
        saveDrift: async (drift) => {
            written.push(`drift ${drift.at}`);
            await ledger.saveDrift(drift);
        },
        saveOwners: async (owners) => {
            written.push("owners");
            await ledger.saveOwners(owners);
        },
    };
    const reborn = found(5, { apt: ["gimp", "nsis"], bornAt: BORN_AT + 60_000 });
    const finds = [found(1), found(2, { bornAt: BORN_AT + 3 }), found(3, { bornAt: BORN_AT - 2 }), found(4, { apt: ["gimp", "nsis"] }), reborn];
    const passes = finds.length;
    const sweep = createDriftSweep({
        workspace: { root },
        runtimeInstalls: counted,
        conversations: { liveSessionIds: () => [] },
        logger: pino({ level: "silent" }),
        probe: async () => finds.shift()!,
        owners: async () => [],
    });
    for (let pass = 0; pass < passes; pass += 1) {
        await sweep.refresh();
    }
    expect(written).toEqual(["drift 1", "owners", "drift 4", "drift 5"]);
    expect((await ledger.read()).drift).toEqual(reborn);
});
