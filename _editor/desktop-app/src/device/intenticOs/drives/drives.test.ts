import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { OsDriveImportEnd, OsDrivesSeen } from "../../../osSettings";
import { example, GOLDEN } from "../golden.testing";

// The drives as a window holds them, against Tauri's own IPC mock. ic's answers are the contract's examples.

const load = () => freshImport<typeof import("./drives")>("./drives", import.meta.url);

const SEEN: OsDrivesSeen = { drives: example(GOLDEN.drives).drives, fresh: [`/dev/sda1`] };

const END: OsDriveImportEnd = {
    device: `/dev/sda1`,
    sandbox: `work`,
    outcome: `done`,
    copied: example(GOLDEN.driveImport),
    code: 0,
    timedOut: false,
    reason: null,
    log: `/logs/import.log`,
    ran: true,
};

let calls: { command: string; args: Record<string, unknown> }[] = [];
let importing: () => OsDriveImportEnd | Promise<OsDriveImportEnd> = () => END;
/** The commands that fail, with their words. */
let failing = new Map<string, string>();

const asked = (command: string) => calls.filter((call) => call.command === command);

beforeEach(() => {
    calls = [];
    importing = () => END;
    failing = new Map();
    mockIPC((command, args) => {
        // SAFETY: every command this store invokes passes a plain object of named arguments, or none.
        const sent = (args ?? {}) as Record<string, unknown>;
        calls.push({ command, args: sent });
        const failure = failing.get(command);
        if (failure !== undefined) {
            throw new Error(failure);
        }
        return command === `os_drive_import` ? importing() : null;
    });
});
afterEach(() => clearMocks());

it(`copies a drive into a sandbox, or only the folder asked for, and says how it ended or why it could not start`, async () => {
    const drives = await load();
    let during: unknown;
    importing = () => {
        during = drives.copying.value;
        return END;
    };
    await drives.copyDrive(`/dev/sda1`, `work`, `Photos/2026`, `DCIM/100CANON`);
    expect(asked(`os_drive_import`)[0]?.args).toEqual({ device: `/dev/sda1`, sandbox: `work`, path: `Photos/2026`, from: `DCIM/100CANON` });
    expect(during).toEqual({ device: `/dev/sda1`, sandbox: `work`, bytes: 0, total: 0, from: `DCIM/100CANON` });
    expect([drives.copying.value, drives.copyEnd.value, drives.copyFrom.value]).toEqual([undefined, END, `DCIM/100CANON`]);
    drives.dismissCopy();
    expect([drives.copyEnd.value, drives.copyFrom.value]).toEqual([undefined, undefined]);

    failing.set(`os_drive_import`, `Intentic OS's own ic is not at /usr/bin/ic`);
    await drives.copyDrive(`/dev/sda1`, `work`);
    expect(asked(`os_drive_import`)[1]?.args).toEqual({ device: `/dev/sda1`, sandbox: `work`, path: null, from: null });
    expect(drives.copyError.value).toContain(`/usr/bin/ic`);
    expect(drives.copying.value).toBeUndefined();
});

it(`follows a copy another window started, and starts none of its own meanwhile`, async () => {
    const drives = await load();
    drives.hearCopy({ kind: `started`, device: `/dev/sdb1`, sandbox: `photos` });
    drives.hearCopy({ kind: `progress`, device: `/dev/sdb1`, sandbox: `photos`, bytes: 10, total: 40 });
    expect(drives.copying.value).toEqual({ device: `/dev/sdb1`, sandbox: `photos`, bytes: 10, total: 40 });

    await drives.copyDrive(`/dev/sda1`, `work`);
    expect(asked(`os_drive_import`)).toHaveLength(0);

    drives.hearCopy({ kind: `exit`, ...END, device: `/dev/sdb1`, sandbox: `photos` });
    expect(drives.copying.value).toBeUndefined();
    expect(drives.copyEnd.value?.sandbox).toBe(`photos`);
    // The next copy is heard from its start.
    drives.hearCopy({ kind: `started`, device: `/dev/sda1`, sandbox: `work` });
    expect(drives.copyEnd.value).toBeUndefined();
});

it(`ejects a drive and says it can be pulled out, or why not until the drive leaves`, async () => {
    const drives = await load();
    await drives.ejectDrive(`/dev/sda1`, `KINGSTON`);
    expect(drives.ejected.value).toBe(`KINGSTON`);
    expect(drives.ejecting.value).toBeUndefined();

    failing.set(`os_drive_eject`, `target is busy`);
    await drives.ejectDrive(`/dev/sdb1`, `Photos`);
    expect(drives.ejected.value).toBeUndefined();
    expect(drives.ejectError.value).toEqual({ device: `/dev/sdb1`, name: `Photos`, reason: `Error: target is busy` });
    drives.hearDrives(SEEN);
    expect(drives.ejectError.value?.device).toBe(`/dev/sdb1`);
    drives.hearDrives({ drives: SEEN.drives.filter((drive) => drive.device !== `/dev/sdb1`), fresh: [] });
    expect(drives.ejectError.value).toBeUndefined();
});
