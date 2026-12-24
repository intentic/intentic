import type { DeviceSandboxBackup } from "@intentic/sandbox-contract/schemas/device-backups";
import { backupFlow, backupRefusal, icBackupArgs } from "./sandbox-backup.js";
import { grantWith } from "../../device-testing.js";

// The argv each backup op runs is the whole interface to ic (its sandbox/backup_drive.blood, backup_kit.blood), so it is
// pinned here; the refusals all come before anything on the machine is read, so none of them needs an ic or a docker.

const SLUG = "sandbox-850b3ad46a90";
const SECRETS = { passphrase: "correct horse battery", kit: '{"format":"ickit/1"}' };
const restored = (repo: string): string[] => ["sandbox", "backup-restore", SLUG, "--snapshot", "latest", "--repo", repo, "--create", "-y", "--json"];

// The passphrase and the kit are never on it: a command line is readable by anyone on the machine.
test.each<[Parameters<typeof icBackupArgs>[0], string, DeviceSandboxBackup, NodeJS.Platform, readonly string[]]>([
    ["backup-to", SLUG, { folder: "/mnt/usb" }, "linux", ["sandbox", "backup", SLUG, "--to", "/mnt/usb", "--json"]],
    ["backups-in", "*", { folder: "/mnt/usb" }, "linux", ["sandbox", "backups-in", "/mnt/usb", "--json"]],
    ["backup-kit", "*", SECRETS, "linux", ["sandbox", "backup-kit", "--out", "-", "--passphrase-stdin"]],
    ["backup-kit-open", "*", SECRETS, "linux", ["sandbox", "backup-kit-open", "-", "--passphrase-stdin", "--json"]],
    ["backup-delete", SLUG, {}, "linux", ["sandbox", "backup-delete", SLUG, "--json"]],
    ["restore-create", SLUG, { folder: "/mnt/usb" }, "linux", restored(`/mnt/usb/intentic-backups/${SLUG}/repo`)],
    ["restore-create", SLUG, { folder: "E:\\" }, "win32", restored(`E:\\intentic-backups\\${SLUG}\\repo`)],
])("%s of %s with %j on %s", (op, slug, backup, platform, argv) => {
    expect(icBackupArgs(op, slug, backup, platform)).toEqual([...argv]);
});

test("an order whose slug, stray fields or missing fields do not fit its op is refused, before anything runs", async () => {
    expect(backupRefusal("backups-in", SLUG, { folder: "/x" })).toContain('slug is "*"');
    expect(backupRefusal("backup-delete", "*", {})).toContain("not a sandbox name");
    expect(backupRefusal("backup-delete", SLUG, { folder: "/x" })).toContain("does not take folder");
    expect(backupRefusal("backup-kit-open", "*", { passphrase: "correct horse battery" })).toContain("needs kit");
    expect(backupRefusal("set-daily-backups", "*", { on: false })).toBeUndefined();
    expect(backupRefusal("restore-create", SLUG, { folder: "/x", snapshot: "latest" })).toBeUndefined();
    const order = { slug: "*", backup: { folder: "/x" } };
    await expect(backupFlow("backup-to", order, grantWith(["sandboxes"]), () => undefined)).rejects.toThrow("Nothing was changed");
    await expect(backupFlow("backups-in", order, grantWith(), () => undefined)).rejects.toThrow("Manage sandboxes on this device");
});
