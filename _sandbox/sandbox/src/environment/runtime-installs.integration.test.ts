import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EnvironmentDrift } from "@intentic/sandbox-contract/schemas/environment";
import pino from "pino";
import { createDriftSweep } from "./drift-sweep.js";
import { fileRuntimeInstallsStore, runtimeInstallsDocument, type RuntimeInstallsStore } from "./runtime-installs.js";

const store = () => fileRuntimeInstallsStore(join(mkdtempSync(join(tmpdir(), "runtime-installs-")), "runtime-installs.json"));

test("installs merge by (kind, tool), and sessions count DISTINCT conversations", async () => {
    const ledger = store();
    await ledger.record([{ kind: "cargo", tool: "cargo-xwin" }], "cargo install --locked cargo-xwin", "s1", 1_000);
    await ledger.record([{ kind: "cargo", tool: "cargo-xwin" }], "cargo install cargo-xwin", "s1", 2_000);
    await ledger.record([{ kind: "cargo", tool: "cargo-xwin" }], "cargo install --locked cargo-xwin", "s2", 3_000);
    const { installs } = await ledger.read();
    expect(installs).toHaveLength(1);
    const entry = installs[0]!;
    // A session retrying five times needed the tool once: recurrence is sessions, not commands.
    expect(entry.sessions).toEqual(["s1", "s2"]);
    expect(entry.count).toBe(3);
    expect(entry.firstAt).toBe(1_000);
    expect(entry.lastAt).toBe(3_000);
    // Distinct commands kept as provenance, deduplicated.
    expect(entry.commands).toEqual(["cargo install --locked cargo-xwin", "cargo install cargo-xwin"]);
});

test("the same tool through different ecosystems is two entries, not one", async () => {
    const ledger = store();
    await ledger.record([{ kind: "apt", tool: "ffmpeg" }], "apt-get install -y ffmpeg", "s1", 1_000);
    await ledger.record([{ kind: "other", tool: "ffmpeg" }], "curl https://ffmpeg.org/x | sh", "s1", 2_000);
    expect((await ledger.read()).installs).toHaveLength(2);
});

test("a turn with no conversation id still counts, it just cannot add to recurrence", async () => {
    const ledger = store();
    await ledger.record([{ kind: "apt", tool: "jq" }], "apt-get install -y jq", undefined, 1_000);
    const entry = (await ledger.read()).installs[0]!;
    expect(entry.sessions).toEqual([]);
    expect(entry.count).toBe(1);
});

test("declining tombstones by tool name and leaves the history in place", async () => {
    const ledger = store();
    await ledger.record([{ kind: "apt", tool: "nsis" }], "apt-get install -y nsis", "s1", 1_000);
    await ledger.record([{ kind: "apt", tool: "jq" }], "apt-get install -y jq", "s1", 1_000);
    await ledger.decline(["nsis"], 5_000);
    const { installs } = await ledger.read();
    expect(installs.find((entry) => entry.tool === "nsis")?.declinedAt).toBe(5_000);
    expect(installs.find((entry) => entry.tool === "jq")?.declinedAt).toBeUndefined();
});

test("an install asked for by name is marked explicit and clears a dismissal; undeclaring drops only the mark", async () => {
    const ledger = store();
    await ledger.record([{ kind: "apt", tool: "gimp" }], "apt-get install -y gimp", "s1", 1_000);
    await ledger.decline(["gimp"], 1_500);
    await ledger.declare({ kind: "apt", tool: "gimp" }, "environment install gimp", "s2", 2_000);
    const declared = (await ledger.read()).installs[0]!;
    expect(declared).toEqual({
        tool: "gimp",
        kind: "apt",
        sessions: ["s1", "s2"],
        commands: ["apt-get install -y gimp", "environment install gimp"],
        firstAt: 1_000,
        lastAt: 2_000,
        count: 2,
        explicitAt: 2_000,
    });
    // A later plain install of the same package keeps the mark: it is still the app that was asked for.
    await ledger.record([{ kind: "apt", tool: "gimp" }], "apt-get install -y gimp", "s3", 3_000);
    expect((await ledger.read()).installs[0]?.explicitAt).toBe(2_000);
    await ledger.undeclare("gimp");
    const plain = (await ledger.read()).installs[0]!;
    expect(plain.explicitAt).toBeUndefined();
    expect(plain.sessions).toEqual(["s1", "s2", "s3"]);
});

test("the drift snapshot rides the same file and survives a re-read", async () => {
    const ledger = store();
    const drift = { bornAt: 100, at: 200, apt: ["ffmpeg"], paths: ["/usr/local/bin/bun"] };
    await ledger.saveDrift(drift);
    expect((await ledger.read()).drift).toEqual(drift);
    // A later record does not clobber it.
    await ledger.record([{ kind: "apt", tool: "jq" }], "apt-get install -y jq", "s1", 300);
    expect((await ledger.read()).drift).toEqual(drift);
});

test("an empty classification records nothing at all", async () => {
    const ledger = store();
    await ledger.record([], "ls -la", "s1", 1_000);
    expect((await ledger.read()).installs).toEqual([]);
});

// A sweep of a sandbox nothing was installed into finds what the last one found, and leaves the ledger as it is: each
// write of it is a workspace change, and with it a history snapshot of nothing new.

const BORN_AT = 1_800_000_000_000;
const found = (at: number, more: Partial<EnvironmentDrift> = {}): EnvironmentDrift => ({ bornAt: BORN_AT, at, apt: ["gimp"], paths: ["/usr/local/bin/tool"], ...more });

// Sweeps over a fresh workspace, each pass finding the next of `finds`; answers the ledger and how often it was written.
const sweeping = (finds: readonly EnvironmentDrift[]) => {
    const root = mkdtempSync(join(tmpdir(), "drift-sweep-"));
    const ledger = fileRuntimeInstallsStore(join(root, runtimeInstallsDocument.path));
    const writes = { drift: 0, owners: 0 };
    const counted: RuntimeInstallsStore = {
        ...ledger,
        saveDrift: async (drift) => {
            writes.drift += 1;
            await ledger.saveDrift(drift);
        },
        saveOwners: async (owners) => {
            writes.owners += 1;
            await ledger.saveOwners(owners);
        },
    };
    let pass = 0;
    const sweep = createDriftSweep({
        workspace: { root },
        runtimeInstalls: counted,
        conversations: { liveSessionIds: () => [] },
        logger: pino({ level: "silent" }),
        probe: async () => finds[Math.min(pass++, finds.length - 1)] ?? found(0),
        owners: async () => [],
    });
    return { sweep, ledger, writes };
};

test("a sweep that finds what the last one found writes nothing, its clock and the birth read's jitter aside", async () => {
    const { sweep, ledger, writes } = sweeping([found(1), found(2, { bornAt: BORN_AT + 3 }), found(3, { bornAt: BORN_AT - 2 })]);
    await sweep.refresh();
    await sweep.refresh();
    await sweep.refresh();
    expect(writes).toEqual({ drift: 1, owners: 1 });
    expect((await ledger.read()).drift).toEqual(found(1));
});

test("a sweep that finds something new writes it", async () => {
    const { sweep, ledger, writes } = sweeping([found(1), found(2, { apt: ["gimp", "nsis"] })]);
    await sweep.refresh();
    await sweep.refresh();
    expect(writes.drift).toBe(2);
    expect((await ledger.read()).drift).toEqual(found(2, { apt: ["gimp", "nsis"] }));
});

test("a container born again is written down, though it holds what the last one did", async () => {
    const { sweep, ledger, writes } = sweeping([found(1), found(2, { bornAt: BORN_AT + 60_000 })]);
    await sweep.refresh();
    await sweep.refresh();
    expect(writes.drift).toBe(2);
    expect((await ledger.read()).drift?.bornAt).toBe(BORN_AT + 60_000);
});
