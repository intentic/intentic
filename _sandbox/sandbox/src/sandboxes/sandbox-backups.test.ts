import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import { box, collect, device } from "./move.testing.js";
import { type BackupDeps, backupToFolder, deleteBackupHere, makeKit, restoreFromFolder } from "./sandbox-backups.js";

// What the daemon adds to the agent's backup ops: one sandbox after another with a summary, ic's lines read into the
// page's, a failure that does not stop the rest, the kit handed back as ic sealed it, and a restore refused while the
// sandbox answers anywhere else.

const line = (value: Record<string, unknown>): DeviceFlowLine => ({ kind: "line", text: JSON.stringify(value) });
const result = (value: unknown): DeviceFlowLine => ({ kind: "result", message: typeof value === "string" ? value : JSON.stringify(value) });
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

const fake = (flows: (flow: DeviceSandboxFlow) => DeviceFlowLine[], over: Partial<BackupDeps> = {}) => {
    const sent: DeviceSandboxFlow[] = [];
    const deps: BackupDeps = {
        devices: async () => [device("rog")],
        async *runFlow(_id, flow) {
            sent.push(flow);
            yield* flows(flow);
        },
        lastSeen: async () => undefined,
        ...over,
    };
    return { deps, sent };
};

it("backs up each of a person's sandboxes kept by this side in turn, goes on past a failure and sums up", async () => {
    const sandboxes = [box("a"), box("runner-x"), box("b"), box("w", { keptElsewhere: "windows" }), box("r", { runnerOf: { url: "https://p" } }), box("c")];
    const answers: Record<string, DeviceFlowLine[]> = {
        a: [line({ slug: "a", phase: "backing-up", percent: 0.5, bytesDone: 5, bytesTotal: 10 }), result({ slug: "a", result: "done", snapshot: "s1", repo: "/mnt/usb/intentic-backups/a/repo" })],
        b: [{ kind: "error", message: "b was not backed up: the drive is full" }],
        // The computer went away mid-run: no ending at all is a failure, never a backup.
        c: [],
    };
    const { deps, sent } = fake((flow) => answers[flow.slug] ?? [], { devices: async () => [device("rog", { sandboxes })] });
    const lines = await collect(backupToFolder(deps, { hostId: "rog", folder: "/mnt/usb" }));
    expect(sent.map((flow) => [flow.op, flow.slug, flow.backup?.folder])).toEqual(["a", "b", "c"].map((slug) => ["backup-to", slug, "/mnt/usb"]));
    expect(lines).toEqual([
        { kind: "progress", slug: "a", phase: "backing-up", percent: 0.5, bytesDone: 5, bytesTotal: 10 },
        { kind: "sandbox", slug: "a", result: "done", snapshot: "s1", repo: "/mnt/usb/intentic-backups/a/repo" },
        { kind: "sandbox", slug: "b", result: "failed", reason: "b was not backed up: the drive is full" },
        { kind: "sandbox", slug: "c", result: "failed", reason: expect.stringMatching(/without saying/) },
        { kind: "done", ok: 1, failed: 2 },
    ]);
});

it("does not take a computer that has not listed its sandboxes for one that has none", async () => {
    const { deps } = fake(() => [], { devices: async () => [{ key: "rog", label: "rog", hostId: "rog", sandboxesUnread: "Manage sandboxes is off" }] });
    expect(await collect(backupToFolder(deps, { hostId: "rog", folder: "/mnt/usb" }))).toEqual([{ kind: "error", message: expect.stringContaining("Manage sandboxes is off") }]);
});

it("hands back the recovery kit as ic sealed it, and never something that is not one", async () => {
    const kit = JSON.stringify({ format: "ickit/1", kdf: { alg: "argon2id", m: 65536, t: 3, p: 1, salt: "c2FsdA" }, nonce: "bm9uY2U", sealed: "eA" });
    const named = { devices: async () => [device("rog", { label: "ROG (Windows)" })] };
    const made = await makeKit(fake(() => [result(kit)], named).deps, "rog", "correct horse battery");
    expect(made).toEqual({ fileName: expect.stringMatching(/^intentic-recovery-kit-rog-windows-\d{4}-\d{2}-\d{2}\.ickit$/), content: `${kit}\n` });
    await expect(makeKit(fake(() => [result("not a kit")]).deps, "rog", "correct horse battery")).rejects.toThrow("not a recovery kit");
});

describe("a restore from the drive", () => {
    const RESTORE = { hostId: "rog", folder: "/mnt/usb", slug: "sandbox-a" };
    const restoring = async (found: typeof FOUND, over: Partial<BackupDeps> = {}) => {
        const { deps, sent } = fake((flow) => (flow.op === "backups-in" ? [result([found])] : [line({ slug: "sandbox-a", phase: "volumes" }), result({ slug: "sandbox-a", result: "done" })]), over);
        return { lines: await collect(restoreFromFolder(deps, RESTORE)), sent };
    };

    it("makes the sandbox as itself, passing ic's steps on", async () => {
        const { lines, sent } = await restoring(FOUND, { lastSeen: async () => Date.now() - 24 * 60 * 60_000 });
        expect(sent.map((flow) => [flow.op, flow.backup])).toEqual([
            ["backups-in", { folder: "/mnt/usb" }],
            ["restore-create", { folder: "/mnt/usb" }],
        ]);
        expect(lines).toEqual([
            { kind: "progress", slug: "sandbox-a", phase: "volumes" },
            { kind: "sandbox", slug: "sandbox-a", result: "done" },
        ]);
    });

    // Two copies must never answer as one.
    it.each([
        ["it runs on another computer", FOUND, { devices: async () => [device("rog"), device("z440", { sandboxes: [box("sandbox-a")] })] }, /running on z440/],
        ["it runs elsewhere under another slug", FOUND, { devices: async () => [device("rog"), device("z440", { sandboxes: [box("renamed", { platformId: "cm1" })] })] }, /running on z440/],
        ["it answered the platform just now", FOUND, { lastSeen: async () => Date.now() - 3 * 60_000 }, /3 minute/],
        ["it is on this computer already", { ...FOUND, sandboxHere: true }, {}, /already on rog/],
        ["the computer holds no key for it", { ...FOUND, keyHere: false }, {}, /recovery kit/],
    ])("makes nothing when %s", async (_name, found, over: Partial<BackupDeps>, said) => {
        const { lines, sent } = await restoring(found, over);
        expect(lines).toEqual([{ kind: "error", message: expect.stringMatching(said) }]);
        expect(sent.map((flow) => flow.op)).toEqual(["backups-in"]);
    });
});

it("deletes a gone sandbox's backup on the computer's own disk, and says what it gave back only when the answer reads", async () => {
    const { deps, sent } = fake(() => [result({ slug: "sandbox-a", result: "deleted", bytes: 41 })]);
    expect(await deleteBackupHere(deps, "rog", "sandbox-a")).toEqual({ slug: "sandbox-a", result: "deleted", bytes: 41 });
    expect(sent).toEqual([{ op: "backup-delete", slug: "sandbox-a" }]);
    await expect(deleteBackupHere(fake(() => [result("not json")]).deps, "rog", "sandbox-a")).rejects.toThrow("did not read");
});
