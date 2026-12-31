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
    ["set-outside-backups", "*", { place: "/mnt/nas" }, "linux", ["sandbox", "backup-outside", "/mnt/nas", "--json"]],
    ["set-outside-backups", "*", { place: "/home/a/Dropbox", synced: true }, "linux", ["sandbox", "backup-outside", "/home/a/Dropbox", "--synced", "--json"]],
    ["set-outside-backups", "*", { place: "" }, "linux", ["sandbox", "backup-outside", "none", "--json"]],
    ["backup-outside", SLUG, {}, "linux", ["sandbox", "backup", SLUG, "--outside", "--json"]],
    ["backup-look", SLUG, {}, "linux", ["sandbox", "backups", SLUG, "--json"]],
    ["backup-look", SLUG, { snapshot: "abcdef01", from: "outside" }, "linux", ["sandbox", "backups", SLUG, "--snapshot", "abcdef01", "--repo", "outside", "--json"]],
    ["backup-look", SLUG, { folder: "E:\\" }, "win32", ["sandbox", "backups", SLUG, "--repo", `E:\\intentic-backups\\${SLUG}\\repo`, "--json"]],
    // Into a new folder under the one that was named, so nothing that is there is written over.
    [
        "restore-files",
        SLUG,
        { snapshot: "abcdef01", to: "/home/a", from: "here" },
        "linux",
        ["sandbox", "backup-restore", SLUG, "--snapshot", "abcdef01", "--to", `/home/a/${SLUG}-abcdef01`, "-y", "--json"],
    ],
    [
        "restore-into",
        SLUG,
        { snapshot: "abcdef01", from: "outside" },
        "linux",
        ["sandbox", "backup-restore", SLUG, "--snapshot", "abcdef01", "--into", SLUG, "--repo", "outside", "-y", "--json"],
    ],
    ["backup-accept", SLUG, {}, "linux", ["sandbox", "backup-accept", SLUG, "--json"]],
    ["backup-check", SLUG, {}, "linux", ["sandbox", "backup-check", SLUG, "--json"]],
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
    expect(backupRefusal("restore-into", SLUG, {})).toContain("needs snapshot");
    expect(backupRefusal("restore-files", SLUG, { snapshot: "latest" })).toContain("needs to");
    expect(backupRefusal("set-outside-backups", SLUG, { place: "/x" })).toContain('slug is "*"');
    expect(backupRefusal("set-outside-backups", "*", { place: "--synced" })).toContain("neither a folder nor an address");
    expect(backupRefusal("set-outside-backups", "*", { place: "" })).toBeUndefined();
    const order = { slug: "*", backup: { folder: "/x" } };
    await expect(backupFlow("backup-to", order, grantWith(["sandboxes"]), () => undefined)).rejects.toThrow("Nothing was changed");
    await expect(backupFlow("backups-in", order, grantWith(), () => undefined)).rejects.toThrow("Manage sandboxes on this device");
});
