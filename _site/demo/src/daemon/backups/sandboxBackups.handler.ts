import { Frames, refuse } from "@intentic/contract-serve";
import {
    type BackupDeleted,
    type BackupGeneration,
    type BackupHolds,
    type DriveBackupFound,
    type RecoveryKitOpened,
    RecoveryKitSchema,
    type SandboxBackupFolder,
    type SandboxBackupGenerationsAsk,
    type SandboxBackupKit,
    type SandboxBackupLine,
    type SandboxBackupOutsideNow,
    type SandboxBackupRestore,
    type SandboxBackupsInFolder,
    type SandboxBackupToFolder,
} from "@intentic/sandbox-contract/schemas/device-backups";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { utcDayOf } from "@intentic/sandbox-contract/time";
import {
    backUpDemoSandbox,
    deleteDemoBackup,
    demoDevices,
    demoKeyOpened,
    openDemoKeys,
    restoreDemoSandbox,
    setDemoDailyBackups,
} from "../../fixture/devices";
import type { Doors } from "../doors";
import { acceptDemoBackup, copyDemoOutside, demoHoldsOf, lookAtDemoBackup, setDemoPlace } from "./generations";

// A COMPUTER'S BACKUPS (contracts/sandbox-backups.contract.ts), for the computer page's Backups section: its sandboxes
// backed up into a folder there, paced so the progress can be watched and laid on the fleet at the end (each one's last
// backup is then that folder); a recovery kit made under a passphrase; a folder's backups listed, two of them from a
// computer that is gone, one whose key this computer has and one whose key only a kit gives; a restore that walks ic's
// steps and then lists the sandbox on its new computer; the daily round's switch, which the next reading shows; what a
// computer keeps of a sandbox on its own disk deleted, answering the space it gave back; and the generations it keeps
// (generations.ts): what one holds, one put into a folder or over its sandbox, the copy outside the computer, a look now.

const STEP_MS = 450;
const TICKS = 6;
const GIB = 1024 ** 3;

const cardOf = (device: Device): string => device.card ?? device.key;

const hostOf = (hostId: string): Device => {
    const device = demoDevices(Date.now()).find((each) => each.hostId === hostId);
    return device ?? refuse(`No connected computer is "${hostId}".`, 404);
};

// A computer by the name its card gives it, not its environment's.
const nameOf = (device: Device): string => demoDevices(Date.now()).find((each) => each.key === cardOf(device))?.label ?? device.label;

// A folder as ic takes it: a whole path on that computer. A relative one is refused before anything is read.
const absolute = (device: Device, folder: string): boolean => (device.platform === `windows` ? /^[a-zA-Z]:[\\/]|^\\\\/.test(folder) : folder.startsWith(`/`));
const joined = (device: Device, folder: string, name: string): string => `${folder.replace(/[\\/]+$/, ``)}${device.platform === `windows` ? `\\` : `/`}${name}`;

const snapshotId = (): string => Array.from({ length: 8 }, () => Math.floor(Math.random() * 16).toString(16)).join(``);

// The sandboxes ic backs up when none are named: its own, never a runner nor one another side keeps.
const ownSlugs = (device: Device): string[] =>
    (device.sandboxes ?? []).filter((box) => box.keptElsewhere === undefined && (box.runnerOf ?? undefined) === undefined && !box.slug.startsWith(`runner-`)).map((box) => box.slug);

// Lines handed out one per tick, each read as it goes out, then `end` once they are all out; a teardown that stops the clock.
const paced = <T>(lines: readonly (() => T)[], end: () => void, sink: { emit: (line: T) => void; close: () => void }): (() => void) => {
    let at = 0;
    const timer = setInterval(() => {
        const next = lines[at];
        if (next === undefined) {
            clearInterval(timer);
            end();
            sink.close();
            return;
        }
        sink.emit(next());
        at += 1;
    }, STEP_MS);
    return () => clearInterval(timer);
};

const toFolder = ({ hostId, folder, slugs }: SandboxBackupToFolder): Frames<SandboxBackupLine> =>
    new Frames((sink) => {
        const device = hostOf(hostId);
        if (!absolute(device, folder)) {
            sink.emit({ kind: `error`, message: `${folder} isn't a whole path on ${nameOf(device)}. Give the folder from its drive, like ${device.platform === `windows` ? `E:\\intentic-backups` : `/media/backup/intentic-backups`}.` });
            sink.close();
            return () => undefined;
        }
        const chosen = slugs ?? ownSlugs(device);
        const lines: (() => SandboxBackupLine)[] = [];
        const now = (line: SandboxBackupLine) => () => line;
        for (const slug of chosen) {
            const box = device.sandboxes?.find((held) => held.slug === slug);
            if (box === undefined) {
                lines.push(now({ kind: `sandbox`, slug, result: `skipped`, reason: `${nameOf(device)} has no sandbox called ${slug}.` }));
                continue;
            }
            const total = box.usage?.diskBytes ?? 1.5 * GIB;
            lines.push(now({ kind: `progress`, slug, phase: `backing-up`, percent: 0, bytesDone: 0, bytesTotal: total }));
            for (let tick = 1; tick <= TICKS; tick += 1) {
                lines.push(now({ kind: `progress`, slug, phase: `backing-up`, percent: Math.round((100 * tick) / TICKS), bytesDone: Math.round((total * tick) / TICKS), bytesTotal: total }));
            }
            // Laid on the fleet as it ends, so the section's row says so on the next reading.
            lines.push(() => {
                const snapshot = snapshotId();
                const repo = joined(device, folder, slug);
                backUpDemoSandbox(slug, { at: Date.now(), repo, snapshot });
                return { kind: `sandbox`, slug, result: `done`, snapshot, repo };
            });
        }
        const ok = chosen.filter((slug) => device.sandboxes?.some((held) => held.slug === slug) === true).length;
        lines.push(now({ kind: `done`, ok, failed: 0 }));
        return paced(lines, () => undefined, sink);
    });

// What a folder on a computer holds: what this page backed up into it, and two backups of sandboxes from a computer that
// is gone, one opened by a key this computer has and one by a key only its recovery kit carries.
const inFolder = ({ hostId, folder }: SandboxBackupFolder): SandboxBackupsInFolder => {
    const device = hostOf(hostId);
    if (!absolute(device, folder)) {
        return refuse(`${folder} isn't a whole path on ${nameOf(device)}.`, 400);
    }
    const listed = new Set((device.sandboxes ?? []).map((box) => box.slug));
    const now = Date.now();
    const found = (slug: string, name: string | null, at: number, bytes: number, keyHere: boolean): DriveBackupFound => ({
        format: `intentic-backup-index/1`,
        slug,
        name,
        platformId: null,
        sandboxId: null,
        side: `windows`,
        icVersion: `1.275.0`,
        at,
        snapshot: snapshotId(),
        bytes,
        keyHere,
        sandboxHere: listed.has(slug),
    });
    const taken = (device.sandboxes ?? []).flatMap((box) =>
        box.lastBackup !== undefined && box.lastBackup !== null && box.lastBackup.repo.startsWith(folder.replace(/[\\/]+$/, ``))
            ? [found(box.slug, box.name ?? null, box.lastBackup.at, box.usage?.diskBytes ?? GIB, true)]
            : [],
    );
    return {
        backups: [
            ...taken,
            found(`old-blog`, `Old blog`, now - 3 * 24 * 3_600_000, 3.2 * GIB, true),
            found(`photo-tools`, `Photo tools`, now - 6 * 24 * 3_600_000, 7.8 * GIB, demoKeyOpened(`photo-tools`)),
        ],
    };
};

// A kit as a browser saves it: ickit/1, sealed; the demo's is sealed over nothing.
const kitOf = (hostId: string): SandboxBackupKit => {
    const device = hostOf(hostId);
    const utcDay = utcDayOf(Date.now());
    const kit = {
        format: `ickit/1`,
        kdf: { alg: `argon2id`, m: 65_536, t: 3, p: 1, salt: btoa(snapshotId()) },
        nonce: btoa(snapshotId()),
        sealed: btoa(`demo recovery kit for ${nameOf(device)}`),
    };
    return { fileName: `intentic-recovery-kit-${nameOf(device)}-${utcDay}.ickit`, content: `${JSON.stringify(kit, null, 2)}\n` };
};

// Any ickit/1 file opens: it gives the key the folder's keyless backup needs. Anything else is refused as ic would.
const readKit = (content: string): boolean => {
    try {
        return RecoveryKitSchema.safeParse(JSON.parse(content)).success;
    } catch (error) {
        // Text that is not JSON is not a kit; anything else is a fault of the demo's own.
        if (error instanceof SyntaxError) {
            return false;
        }
        throw error;
    }
};

const openKit = (content: string): RecoveryKitOpened => {
    if (!readKit(content)) {
        return refuse(`That file isn't a recovery kit.`, 400);
    }
    const imported = demoKeyOpened(`photo-tools`) ? [] : [`photo-tools`];
    openDemoKeys([`photo-tools`]);
    return { imported, same: [`old-blog`], conflicts: [] };
};

const RESTORE_PHASES = [`opening`, `image`, `volumes`, `files`, `creating`, `tunnel`] as const;

const restore = ({ hostId, folder, slug }: SandboxBackupRestore): Frames<SandboxBackupLine> =>
    new Frames((sink) => {
        const device = hostOf(hostId);
        const backup = inFolder({ hostId, folder }).backups.find((each) => each.slug === slug);
        if (backup === undefined || !backup.keyHere || backup.sandboxHere) {
            const why =
                backup === undefined
                    ? `${folder} holds no backup of ${slug}.`
                    : backup.sandboxHere
                      ? `${nameOf(device)} already has a sandbox called ${slug}.`
                      : `${nameOf(device)} has no key for ${slug}'s backup: open its recovery kit first.`;
            sink.emit({ kind: `sandbox`, slug, result: `failed`, reason: why });
            sink.emit({ kind: `done`, ok: 0, failed: 1 });
            sink.close();
            return () => undefined;
        }
        const lines: SandboxBackupLine[] = RESTORE_PHASES.map((phase) => ({ kind: `progress`, slug, phase }));
        lines.push({ kind: `sandbox`, slug, result: `done`, snapshot: backup.snapshot }, { kind: `done`, ok: 1, failed: 0 });
        const handed = lines.map((line) => () => line);
        return paced(
            handed,
            () =>
                restoreDemoSandbox(cardOf(device), {
                    slug,
                    name: backup.name ?? slug,
                    container: `intentic-sandbox-${slug}`,
                    running: true,
                    image: `ghcr.io/intentic/sandbox:latest`,
                    tunnelRunning: true,
                    usage: { diskBytes: backup.bytes ?? GIB },
                    lastBackup: { at: backup.at, repo: joined(device, folder, slug), snapshot: backup.snapshot },
                }),
            sink,
        );
    });

// What ic's `backup-delete` answers: the bytes its repository took, or `none` where this disk held no backup of it.
const deleteHere = (hostId: string, slug: string): BackupDeleted => {
    const box = hostOf(hostId).sandboxes?.find((held) => held.slug === slug);
    const bytes = box?.backupBytes ?? null;
    if (bytes === null) {
        return { slug, result: `none`, bytes: 0 };
    }
    deleteDemoBackup(slug);
    return { slug, result: `deleted`, bytes };
};

// The copy outside, as ic runs it: no reading of how far it is, one sandbox after another.
const copyOutside = ({ hostId, slugs }: SandboxBackupOutsideNow): Frames<SandboxBackupLine> =>
    new Frames((sink) => {
        const device = hostOf(hostId);
        const chosen = slugs ?? ownSlugs(device);
        const lines = chosen.flatMap((slug): (() => SandboxBackupLine)[] => [
            () => ({ kind: `progress`, slug, phase: `backing-up` }),
            () => {
                copyDemoOutside(slug, Date.now());
                return { kind: `sandbox`, slug, result: `done`, snapshot: snapshotId() };
            },
        ]);
        lines.push(() => ({ kind: `done`, ok: chosen.length, failed: 0 }));
        return paced(lines, () => undefined, sink);
    });

const generationsOf = ({ hostId, slug, from, folder }: SandboxBackupGenerationsAsk): BackupGeneration[] => {
    const listed = hostOf(hostId).sandboxes?.find((held) => held.slug === slug)?.backups;
    if (folder !== undefined) {
        const found = inFolder({ hostId, folder }).backups.find((each) => each.slug === slug);
        return found === undefined ? [] : [0, 7, 14].map((days) => ({ id: found.snapshot, at: found.at - days * 24 * 3_600_000, bytes: found.bytes ?? GIB, files: 5_120 - days }));
    }
    return (from === `outside` ? listed?.outside?.generations : listed?.generations) ?? [];
};

const holdsOf = (ask: SandboxBackupGenerationsAsk & { readonly snapshot: string }): BackupHolds => {
    const generation = generationsOf(ask).find((each) => each.id === ask.snapshot);
    return generation === undefined ? refuse(`There is no backup ${ask.snapshot} of ${ask.slug}.`, 404) : demoHoldsOf(generation);
};

// One backup's files written out, into `folder` or over the sandbox.
const putBack = (slug: string, snapshot: string, folder?: string): Frames<SandboxBackupLine> =>
    new Frames((sink) =>
        paced<SandboxBackupLine>(
            [
                () => ({ kind: `progress`, slug, phase: `opening` }),
                () => ({ kind: `progress`, slug, phase: `restoring` }),
                () => ({ kind: `progress`, slug, phase: `restoring` }),
                () => ({ kind: `sandbox`, slug, result: `done`, snapshot, ...(folder === undefined ? {} : { folder }) }),
            ],
            () => undefined,
            sink,
        ),
    );

export const sandboxBackupsDoors = {
    toFolder: (input) => toFolder(input),
    inFolder: (input) => inFolder(input),
    kit: ({ hostId }) => kitOf(hostId),
    openKit: ({ content }) => openKit(content),
    restore: (input) => restore(input),
    daily: ({ hostId, on }) => {
        const device = hostOf(hostId);
        setDemoDailyBackups(cardOf(device), on);
        return { message: on ? `Daily backups on ${nameOf(device)} are on.` : `Daily backups on ${nameOf(device)} are off.` };
    },
    deleteHere: ({ hostId, slug }) => deleteHere(hostId, slug),
    generations: (ask) => ({ generations: generationsOf(ask) }),
    holds: (ask) => holdsOf(ask),
    restoreFiles: ({ hostId, slug, snapshot, to }) => {
        const device = hostOf(hostId);
        return absolute(device, to) ? putBack(slug, snapshot, joined(device, to, `${slug}-${snapshot}`)) : refuse(`${to} isn't a whole path on ${nameOf(device)}.`, 400);
    },
    restoreInto: ({ slug, snapshot }) => putBack(slug, snapshot),
    setOutside: ({ hostId, place, synced }) => {
        const device = hostOf(hostId);
        if (place !== `` && !absolute(device, place) && !place.includes(`:`)) {
            return refuse(`${place} isn't a whole path on ${nameOf(device)}.`, 400);
        }
        if (/^c:/i.test(place) && synced !== true) {
            return refuse(`${place} is on this computer's own disk, so a copy there is lost with it. Choose a folder on another drive or a network share.`, 400);
        }
        return { place: setDemoPlace(cardOf(device), place) };
    },
    copyOutside: (input) => copyOutside(input),
    accept: ({ slug }) => {
        acceptDemoBackup(slug);
        return { slug, result: `accepted` };
    },
    check: ({ slug }) => {
        lookAtDemoBackup(slug, Date.now());
        return { slug, result: `done`, found: [`part 5 of 8 of the backup read back whole`] };
    },
} satisfies Doors<`sandboxBackups`>;
