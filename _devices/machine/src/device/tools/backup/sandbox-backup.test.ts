import { DeviceScopesSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { backupFlow, backupRefusal, driveRepo, icBackupArgs } from "./sandbox-backup.js";

// The argv each backup op runs is the whole interface to ic (its sandbox/backup_drive.blood, backup_kit.blood), so it is
// pinned here; the refusals all come before anything on the machine is read, so none of them needs an ic or a docker.

const SLUG = "sandbox-850b3ad46a90";
const ALLOWED = DeviceScopesSchema.parse({ sandboxes: "on" });
const DENIED = DeviceScopesSchema.parse({});

it("spells each op's ic argv, never with the passphrase or the kit on it", () => {
    expect(icBackupArgs("backup-to", SLUG, { folder: "/mnt/usb" })).toEqual(["sandbox", "backup", SLUG, "--to", "/mnt/usb", "--json"]);
    expect(icBackupArgs("backups-in", "*", { folder: "/mnt/usb" })).toEqual(["sandbox", "backups-in", "/mnt/usb", "--json"]);
    const kit = icBackupArgs("backup-kit", "*", { passphrase: "correct horse battery" });
    expect(kit).toEqual(["sandbox", "backup-kit", "--out", "-", "--passphrase-stdin"]);
    const opened = icBackupArgs("backup-kit-open", "*", { passphrase: "correct horse battery", kit: '{"format":"ickit/1"}' });
    expect(opened.join(" ")).not.toContain("correct horse");
    expect(opened.join(" ")).not.toContain("ickit");
    expect(icBackupArgs("backup-delete", SLUG, {})).toEqual(["sandbox", "backup-delete", SLUG, "--json"]);
    expect(icBackupArgs("restore-create", SLUG, { folder: "/mnt/usb" }, "linux")).toEqual([
        "sandbox",
        "backup-restore",
        SLUG,
        "--snapshot",
        "latest",
        "--repo",
        `/mnt/usb/intentic-backups/${SLUG}/repo`,
        "--create",
        "-y",
        "--json",
    ]);
});

it("spells a drive's repository as the machine it is on spells paths", () => {
    expect(driveRepo("E:\\", SLUG, "win32")).toBe(`E:\\intentic-backups\\${SLUG}\\repo`);
    expect(driveRepo("/media/usb", SLUG, "linux")).toBe(`/media/usb/intentic-backups/${SLUG}/repo`);
});

it("refuses an order whose slug, fields or missing fields do not fit its op", () => {
    expect(backupRefusal("backups-in", SLUG, { folder: "/x" })).toContain('slug is "*"');
    expect(backupRefusal("backup-to", "*", { folder: "/x" })).toContain("not a sandbox name");
    expect(backupRefusal("backup-to", SLUG, { folder: "/x", passphrase: "correct horse battery" })).toContain("does not take passphrase");
    expect(backupRefusal("backup-kit-open", "*", { passphrase: "correct horse battery" })).toContain("needs kit");
    expect(backupRefusal("set-daily-backups", "*", { on: false })).toBeUndefined();
    expect(backupRefusal("restore-create", SLUG, { folder: "/x", snapshot: "latest" })).toBeUndefined();
    expect(backupRefusal("backup-delete", SLUG, {})).toBeUndefined();
    expect(backupRefusal("backup-delete", "*", {})).toContain("not a sandbox name");
    expect(backupRefusal("backup-delete", SLUG, { folder: "/x" })).toContain("does not take folder");
});

it("needs the Manage sandboxes switch before anything runs", async () => {
    await expect(backupFlow("backups-in", { slug: "*", backup: { folder: "/x" } }, DENIED, () => undefined)).rejects.toThrow();
    await expect(backupFlow("backup-to", { slug: "*", backup: { folder: "/x" } }, ALLOWED, () => undefined)).rejects.toThrow("Nothing was changed");
});
