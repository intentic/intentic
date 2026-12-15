import type { SandboxBackupLine } from "@intentic/sandbox-contract/schemas/device-backups";
import type { Device, DeviceFlowLine, DeviceSandbox, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import {
    answersElsewhere,
    type BackupDeps,
    backupToFolder,
    deleteBackupHere,
    kitFileName,
    makeKit,
    ownSandboxes,
    restoreFromFolder,
    sandboxLineOf,
} from "./sandbox-backups.js";

// What the daemon adds to the agent's backup ops: one sandbox after another with a summary, ic's lines read into the
// page's, a failure that does not stop the rest, the kit handed back as ic sealed it, and a restore refused while the
// sandbox answers anywhere else.

const box = (slug: string, over: Partial<DeviceSandbox> = {}): DeviceSandbox => ({ slug, container: `intentic-sandbox-${slug}`, running: true, image: "img", ...over });
const device = (hostId: string, sandboxes: DeviceSandbox[]): Device => ({ key: hostId, label: hostId, hostId, card: hostId, online: true, sandboxes });

const line = (value: Record<string, unknown>): DeviceFlowLine => ({ kind: "line", text: JSON.stringify(value) });
const FOUND = {
    format: "intentic-backup-index/1",
    slug: "sandbox-a",
    name: "Work",
    platformId: "cm1",
    sandboxId: null,
    side: "linux",
    icVersion: "1",
    at: 1,
    snapshot: "1a2b3c4d",
    bytes: 10,
    keyHere: true,
    sandboxHere: false,
};

const fake = (devices: Device[], flows: (flow: DeviceSandboxFlow) => DeviceFlowLine[], over: Partial<BackupDeps> = {}) => {
    const sent: DeviceSandboxFlow[] = [];
    const deps: BackupDeps = {
        devices: async () => devices,
        async *runFlow(_id, flow) {
            sent.push(flow);
            yield* flows(flow);
        },
        lastSeen: async () => undefined,
        now: () => Date.parse("2026-12-15T12:00:00Z"),
        ...over,
    };
    return { deps, sent };
};

const collect = async (lines: AsyncGenerator<SandboxBackupLine>): Promise<SandboxBackupLine[]> => {
    const all: SandboxBackupLine[] = [];
    for await (const each of lines) {
        all.push(each);
    }
    return all;
};

it("takes a person's sandboxes kept by this side, never a runner or another side's", () => {
    expect(ownSandboxes([box("a"), box("runner-x"), box("b", { keptElsewhere: "windows" }), box("c", { runnerOf: { url: "https://p" } })])).toEqual(["a"]);
});

it("backs each sandbox up in turn, passes restic's progress on, goes on past a failure and sums up", async () => {
    const { deps, sent } = fake([device("rog", [box("a"), box("b")])], (flow) =>
        flow.slug === "a"
            ? [
                  line({ slug: "a", phase: "backing-up", percent: 0.5, bytesDone: 5, bytesTotal: 10 }),
                  { kind: "result", message: JSON.stringify({ slug: "a", result: "done", snapshot: "s1", repo: "/mnt/usb/intentic-backups/a/repo" }) },
              ]
            : [{ kind: "error", message: "b was not backed up: the drive is full" }],
    );
    const lines = await collect(backupToFolder(deps, { hostId: "rog", folder: "/mnt/usb" }));
    expect(sent.map((flow) => [flow.op, flow.slug, flow.backup?.folder])).toEqual([
        ["backup-to", "a", "/mnt/usb"],
        ["backup-to", "b", "/mnt/usb"],
    ]);
    expect(lines).toEqual([
        { kind: "progress", slug: "a", phase: "backing-up", percent: 0.5, bytesDone: 5, bytesTotal: 10 },
        { kind: "sandbox", slug: "a", result: "done", snapshot: "s1", repo: "/mnt/usb/intentic-backups/a/repo" },
        { kind: "sandbox", slug: "b", result: "failed", reason: "b was not backed up: the drive is full" },
        { kind: "done", ok: 1, failed: 1 },
    ]);
});

it("says plainly when the computer has not listed its sandboxes", async () => {
    const { deps } = fake([{ key: "rog", label: "rog", hostId: "rog", sandboxesUnread: "Manage sandboxes is off" }], () => []);
    const lines = await collect(backupToFolder(deps, { hostId: "rog", folder: "/mnt/usb" }));
    expect(lines).toEqual([{ kind: "error", message: "rog has not said which sandboxes it keeps: Manage sandboxes is off." }]);
});

it("reads a sandbox's ending from the agent's answer, its own reason first", () => {
    expect(sandboxLineOf("a", { error: "no room" })).toEqual({ kind: "sandbox", slug: "a", result: "failed", reason: "no room" });
    expect(sandboxLineOf("a", { result: "not json" })).toEqual({ kind: "sandbox", slug: "a", result: "done" });
});

it("names the kit after the computer and the day, and hands back what ic sealed", async () => {
    expect(kitFileName("ROG (Windows)", Date.parse("2026-12-15T10:00:00Z"))).toBe("intentic-recovery-kit-rog-windows-2026-12-15.ickit");
    const kit = JSON.stringify({ format: "ickit/1", kdf: { alg: "argon2id", m: 65536, t: 3, p: 1, salt: "c2FsdA" }, nonce: "bm9uY2U", sealed: "eA" });
    const { deps, sent } = fake([device("rog", [])], () => [{ kind: "result", message: kit }]);
    const made = await makeKit(deps, "rog", "correct horse battery");
    expect(made).toEqual({ fileName: "intentic-recovery-kit-rog-2026-12-15.ickit", content: `${kit}\n` });
    expect(sent[0]).toEqual({ op: "backup-kit", slug: "*", backup: { passphrase: "correct horse battery" } });
    const { deps: wrong } = fake([device("rog", [])], () => [{ kind: "result", message: "not a kit" }]);
    await expect(makeKit(wrong, "rog", "correct horse battery")).rejects.toThrow("not a recovery kit");
});

it("refuses a restore while the sandbox runs on another computer or answered the platform just now", async () => {
    const found = { ...FOUND, format: "intentic-backup-index/1" as const };
    const elsewhere = fake([device("rog", []), device("z440", [box("sandbox-a")])], () => []);
    expect(await answersElsewhere(elsewhere.deps, found, "rog")).toBe("it is running on z440");
    const seen = fake([device("rog", [])], () => [], { lastSeen: async () => Date.parse("2026-12-15T11:57:00Z") });
    expect(await answersElsewhere(seen.deps, found, "rog")).toContain("3 minute(s) ago");
    const quiet = fake([device("rog", [])], () => [], { lastSeen: async () => Date.parse("2026-12-14T11:57:00Z") });
    expect(await answersElsewhere(quiet.deps, found, "rog")).toBeUndefined();
});

it("restores a sandbox from the drive as itself, passing ic's steps on", async () => {
    const { deps, sent } = fake([device("rog", [])], (flow) =>
        flow.op === "backups-in"
            ? [{ kind: "result", message: JSON.stringify([FOUND]) }]
            : [line({ slug: "sandbox-a", phase: "volumes" }), { kind: "result", message: JSON.stringify({ slug: "sandbox-a", result: "done" }) }],
    );
    const lines = await collect(restoreFromFolder(deps, { hostId: "rog", folder: "/mnt/usb", slug: "sandbox-a" }));
    expect(sent.map((flow) => flow.op)).toEqual(["backups-in", "restore-create"]);
    expect(sent[1]?.backup).toEqual({ folder: "/mnt/usb" });
    expect(lines).toEqual([
        { kind: "progress", slug: "sandbox-a", phase: "volumes" },
        { kind: "sandbox", slug: "sandbox-a", result: "done" },
    ]);
});

it("asks for the recovery kit when the computer holds no key for the backup", async () => {
    const { deps, sent } = fake([device("rog", [])], () => [{ kind: "result", message: JSON.stringify([{ ...FOUND, keyHere: false }]) }]);
    const lines = await collect(restoreFromFolder(deps, { hostId: "rog", folder: "/mnt/usb", slug: "sandbox-a" }));
    expect(lines).toEqual([{ kind: "error", message: "rog holds no key that opens Work's backup. Open the recovery kit it was saved in first." }]);
    expect(sent.map((flow) => flow.op)).toEqual(["backups-in"]);
});

it("deletes a sandbox's backup on the computer's own disk, a gone sandbox's too, and says what it gave back", async () => {
    const { deps, sent } = fake([device("rog", [])], () => [{ kind: "result", message: JSON.stringify({ slug: "sandbox-a", result: "deleted", bytes: 41 }) }]);
    expect(await deleteBackupHere(deps, "rog", "sandbox-a")).toEqual({ slug: "sandbox-a", result: "deleted", bytes: 41 });
    expect(sent).toEqual([{ op: "backup-delete", slug: "sandbox-a" }]);
    const { deps: garbled } = fake([device("rog", [])], () => [{ kind: "result", message: "not json" }]);
    await expect(deleteBackupHere(garbled, "rog", "sandbox-a")).rejects.toThrow("did not read");
});
