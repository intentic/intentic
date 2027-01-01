import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SingleFlight, sleep } from "@intentic/base/async";
import { queueOnFile, writeFileAtomic } from "@intentic/base/fs";
import { loopbackProof, proofKeyOf } from "@intentic/sandbox-contract/protocol/doors/loopback-proof";
import { type DeviceReport, type DeviceSync, environmentOf } from "@intentic/sandbox-contract/schemas/devices";
import { isDerivedMachineId, type MachineIdentity } from "@intentic/sandbox-contract/schemas/hosts";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { tokenEquals } from "../../auth/auth.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { type Burns, type FileGrant, type HostEnrollmentFields, type Pairings, pairings, type Presented, type RecordRules, type SyncMode } from "../../peers/enrollment.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { DAY_MS } from "../../system/chore-clock.js";
import { endStreams } from "../desktop-sync-ssh.js";
import { revokeSuperseded } from "../host-dedupe.js";
import { authorizedKeyLine } from "../mirror/mirror-key.js";
import { fileDigestOf, granted, type Install, keyMaterialOf, nameOf, placed, syncOf, withoutFiles } from "./install-records.js";
import { keepSyncFile, syncFileProblem } from "./older-sync-file.js";
import { type Paired, pairedByProblem } from "./paired-by.js";

/* WHAT AN INSTALL'S FILE GRANT OPENS (install-records.ts holds the record): its key in authorized_keys, over which Mutagen syncs
   /work and mirrors ports; the sync token's poll and report; and how long either grant lasts unused. The pairing carries
   the mode, trusted over anything the agent claims, since mint is the only point the requester's role is known, and who
   minted it, whose access both rest on from then on (paired-by.ts). */

type Hosts = Pick<Services, "hosts">;
type Fleet = Pick<Services, "hosts" | "hostHub" | "logger">;
type Stored = Pick<Services, "hosts" | "config">;
type Files = Pick<FileGrant, "key" | "mode" | "mintedBy">;

// HOME is the home directory of record, read per call so a test can point it at a temp dir.
const authorizedKeysPath = (): string => join(process.env["HOME"] ?? homedir(), ".ssh", "authorized_keys");
const keysOf = (installs: readonly Install[]): string[] => installs.flatMap(({ files }) => (files === undefined ? [] : [files.key]));
// What each of those keys opens there is its grant's mode's to say (mirror/mirror-key.ts).
const linesOf = (installs: readonly Install[]): string[] => installs.flatMap(({ files }) => (files === undefined ? [] : [authorizedKeyLine(files)]));

// One key line per install holding the grant, and an empty file for none, so sshd can read "nobody enrolled" rather than
// find nothing. The records are read inside the file's own queue, so a derivation never lands over a newer one's. Written
// atomically, so sshd never reads a truncated file.
const writeAuthorizedKeys = (installs: () => Promise<readonly Install[]>): Promise<void> =>
    queueOnFile(authorizedKeysPath(), async () => {
        const lines = linesOf(await installs());
        await mkdir(dirname(authorizedKeysPath()), { recursive: true, mode: 0o700 });
        await writeFileAtomic(authorizedKeysPath(), lines.map((line) => `${line}\n`).join(""), 0o600);
    });

// Re-derives authorized_keys at boot, since a recreate leaves the records intact but the file gone. Records this build
// cannot read are nobody's, so sshd admits no one until they are fixed.
export const restoreAuthorizedKeys = ({ hosts }: Hosts): Promise<void> => writeAuthorizedKeys(async () => (await hosts.records()).value);

// What follows every write of the hosts door's records: the open SSH streams of a grant that is gone or was narrowed; and
// authorized_keys, whenever a key in them moved or came to open something else, with the reports of a key no longer there,
// which would otherwise be shown again if it came back.
export const installRules = (historyRoot: string): RecordRules<HostEnrollmentFields> => ({
    place: placed,
    around: async (next, current, write) => {
        await keepSyncFile(historyRoot, next);
        await write();
        endStreams(current, next);
        if (!isDeepStrictEqual(linesOf(next), linesOf(current))) {
            await writeAuthorizedKeys(async () => next);
            const kept = new Set(keysOf(next).map(keyMaterialOf));
            for (const key of reports.keys()) {
                if (!kept.has(key)) {
                    reports.delete(key);
                }
            }
        }
    },
});

// One key line: known type, base64 blob, optional comment, no embedded newline (blocks smuggled entries).
const KEY_LINE = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-\S+) [A-Za-z0-9+/=]+( \S+)?$/;
export const isValidAuthorizedKey = (key: string): boolean => !key.includes("\n") && KEY_LINE.test(key.trim());

// Desktop sync's pairings, and the window each stays open for the key that redeemed it. A MACHINE'S SETUP GOES ON PAST ITS
// ENROLLMENT (linking the folder, starting the sync engine, proving the SSH path), and a failure there is retried by
// enrolling again with the same pairing. Spent on the first redemption, that retry could only fail at enrollment: the
// desktop app's Try again did, every time. So a redeemed pairing stays good for the key that redeemed it, for the pairing's
// lifetime, and for no other key. In memory and by digest, as pairings are.
export interface SyncPairings extends Pick<Pairings<Paired>, "drop"> {
    // Mints a pairing for `mode`, named for the person it was minted by, where one was signed in.
    readonly mint: (mode: SyncMode, mintedBy?: string) => { token: string; expiresIn: number };
    // Arms setup's token, which nobody signed in for.
    readonly arm: (token: string, mode: SyncMode) => Promise<boolean>;
    // What a live pairing grants, without spending it.
    readonly peek: (token: string) => SyncMode | undefined;
    // What this pairing grants `key`, and by whom: a live one's, or one's this same key redeemed within its window.
    readonly pairedFor: (pair: string, key: string) => Paired | undefined;
    readonly spend: (pair: string, granted: Files) => Promise<void>;
    // A revoke ends every window: a machine cut off minutes after enrolling must not walk back in with the pairing it
    // redeemed. Every one rather than the revoked machine's own, since a window knows its key and not its machine;
    // a setup still retrying elsewhere asks for a new pairing, which is the rare cost.
    readonly forget: () => void;
}

// How long a redeemed pairing stays good for the key that redeemed it: the pairing's own lifetime (enrollment.ts).
const REENROLL_WINDOW_MS = 10 * 60 * 1000;

export const syncPairings = (burns?: Burns): SyncPairings => {
    const live = pairings<Paired>(burns);
    const redeemed = new Map<string, Files & { readonly until: number }>();
    return {
        mint: (mode, mintedBy) => live.mint({ mode, ...opt("mintedBy", mintedBy?.toLowerCase()) }),
        arm: (token, mode) => live.arm(token, { mode }),
        peek: (token) => live.peek(token)?.mode,
        pairedFor: (pair, key) => {
            const held = redeemed.get(sha256Hex(pair));
            return live.peek(pair) ?? (held !== undefined && held.until >= Date.now() && held.key === key ? { mode: held.mode, ...opt("mintedBy", held.mintedBy) } : undefined);
        },
        spend: async (pair, { key, mode, mintedBy }) => {
            if (live.peek(pair) === undefined) {
                return;
            }
            await live.consume(pair);
            const now = Date.now();
            for (const [digest, held] of redeemed) {
                if (held.until < now) {
                    redeemed.delete(digest);
                }
            }
            redeemed.set(sha256Hex(pair), { key, mode, mintedBy, until: now + REENROLL_WINDOW_MS });
        },
        drop: (ended) => {
            live.drop(ended);
            for (const [digest, held] of redeemed) {
                if (ended(held)) {
                    redeemed.delete(digest);
                }
            }
        },
        forget: () => redeemed.clear(),
    };
};

// Grants an install this sandbox's files, under a token of the grant's own. The caller has asked who holds sync now
// (install-records.ts `otherSyncHolder`): a "sync" grant takes it from whoever does.
export const grantFiles = async (
    { hosts }: Hosts,
    files: Files,
    { machineId, environment }: MachineIdentity,
): Promise<{ readonly id: string; readonly token: string }> => {
    const token = `ist_${randomBytes(32).toString("base64url")}`;
    let id = "";
    await hosts.update((records) => {
        const next = granted(records, { ...files, machineId, environment, digest: sha256Hex(token), at: Date.now() });
        id = next.find(opens(token))?.id ?? id;
        return next;
    });
    return { id, token };
};

// Whether a record's file grant is presented with this token. Fixed-length hex digests, so the comparison is timing-safe
// whatever the presented token's length.
const opens = (presented: string): ((held: Install) => boolean) => {
    const digest = sha256Hex(presented);
    return (held) => tokenEquals(fileDigestOf(held) ?? "", digest);
};

// Max staleness of seenAt before a use refreshes it; only minute-resolution matters here.
const SEEN_THROTTLE_MS = 60_000;

// WHICH COMPUTER AN ENROLLMENT IS ON, as its agent says it: redeeming a pairing, connecting (`describe`'s facts) or posting
// a report, the one rule for all three. Only a real machine id is learned, never a derived placeholder (`card:<name>`), so
// an id an agent said is never replaced by one standing in for it. An agent naming its environment must name the one its
// card's connection was enrolled as: its machine id under another install's record would join, and supersede, that
// install's keys. A record with no card was enrolled as nothing in particular, and learns both.
export const identityLearned = (
    { machineId, environment }: MachineIdentity,
    held: Pick<HostEnrollmentFields, "card" | "environment">,
): Partial<Pick<HostEnrollmentFields, "machineId" | "environment">> => {
    if (machineId === undefined || isDerivedMachineId(machineId)) {
        return {};
    }
    if (held.card === "") {
        return { machineId, ...opt("environment", environment) };
    }
    return environment === undefined || environment === held.environment ? { machineId } : {};
};

// An install used its enrollment, and may have said which computer it is: one write, and none when that is no news within
// a minute. Answers whether it said something new of itself, which may make it the same computer as an older record.
export const noteInstall = async ({ hosts }: Hosts, id: string, said: MachineIdentity = {}): Promise<boolean> => {
    const now = Date.now();
    let learned = false;
    let changed = false;
    await hosts.update((records) => {
        const held = records.find((entry) => entry.id === id);
        if (held === undefined) {
            return undefined;
        }
        const next = { ...held, ...identityLearned(said, held) };
        learned = next.machineId !== held.machineId || next.environment !== held.environment;
        if (!learned && held.seenAt !== undefined && now - held.seenAt < SEEN_THROTTLE_MS) {
            return undefined;
        }
        changed = true;
        return records.map((entry) => (entry === held ? { ...next, seenAt: now } : entry));
    });
    if (changed) {
        publishRuntimeChange("hosts");
    }
    return learned;
};

// The stamps being written behind the polls they are about, one per install: by its token's digest, which a rename keeps. One
// that failed stays a minute longer, so a full disk is tried again, and logged, once a minute rather than at every poll.
const stamping = new SingleFlight<string, void>();

// Who presents a sync token: the install whose file grant it opens. Only the watcher's own periodic calls should mean
// "still on the job", so `checkedIn` gates whether a match stamps it; the transport authorizes but never stamps.
// A grant whose person does not hold the access it takes is refused without being called unknown, which an agent takes for
// a revoke and throws its pairing away over: a removal drops the grant itself (take-back.ts), so one still here is a roster
// edited by hand, or not read yet.
// The answer never waits for the stamp: its file is flushed to the disk, which took up to 29 seconds while agents were
// writing (2026-12-30), and a computer gives up on a poll after ten.
export const verifySyncToken = async (services: Stored & Pick<Services, "members" | "ownerEmail" | "logger">, presented: string, checkedIn: boolean): Promise<Presented> => {
    const stored = await services.hosts.records();
    if (stored.unreadable) {
        return { kind: "unreadable", detail: stored.detail };
    }
    const held = stored.value.find(opens(presented));
    if (held === undefined) {
        const problem = await syncFileProblem(services.config.historyRoot);
        return problem === undefined ? { kind: "unknown" } : { kind: "unreadable", detail: problem.message };
    }
    const refused = held.files === undefined ? undefined : await pairedByProblem(services, held.files);
    if (refused !== undefined) {
        return { kind: "unreadable", detail: refused };
    }
    if (checkedIn && Date.now() - (held.seenAt ?? 0) >= SEEN_THROTTLE_MS) {
        void stamping.run(sha256Hex(presented), async () => {
            await noteInstall(services, held.id).catch(async (err: Error) => {
                services.logger.warn({ err, id: held.id }, "hosts: could not record when this computer was last seen; trying again in a minute");
                await sleep(SEEN_THROTTLE_MS, { unref: true });
            });
        });
    }
    return { kind: "enrolled", id: held.id, card: held.card, ...opt("files", held.files?.mode) };
};

// A machine agent's loopback challenge answered for the enrollment `key` names, by either of the tokens an install may
// hold, or undefined when none is named so (sandbox-contract protocol/doors/loopback-proof.ts): the proof is keyed with
// the digest, which never leaves here.
export const proveInstall = async ({ hosts }: Hosts, key: string, sandboxId: string, challenge: string): Promise<string | undefined> => {
    for (const held of (await hosts.records()).value) {
        if (held.hash !== "" && tokenEquals(proofKeyOf(held.hash), key)) {
            return loopbackProof(held.hash, sandboxId, challenge);
        }
        const fileDigest = fileDigestOf(held);
        if (fileDigest !== undefined && fileDigest !== "" && fileDigest !== held.hash && tokenEquals(proofKeyOf(fileDigest), key)) {
            return loopbackProof(fileDigest, sandboxId, challenge);
        }
    }
    return undefined;
};

// In memory only: a stale report would serve a laptop's old folder list long after it's gone. Keyed by the grant's key,
// which a rename of its card leaves alone.
const reports = new Map<string, { readonly report: DeviceReport; readonly receivedAt: number }>();

// Files a report under the install the token matched, never the hostname it claims, so a machine can't post under
// another's name. The first report that says which computer and environment it is from is how a record made by an agent
// too old to say learns it, once, without re-pairing.
export const recordDeviceReport = async (services: Fleet, presented: string, report: DeviceReport): Promise<boolean> => {
    const held = (await services.hosts.records()).value.find(opens(presented));
    if (held?.files === undefined) {
        return false;
    }
    reports.set(keyMaterialOf(held.files.key), { report, receivedAt: Date.now() });
    // The only news of a machine's watcher (moving, or stopped): every window showing sync reads it now, not in a minute.
    publishRuntimeChange("sync");
    const { machineId } = report;
    if (machineId !== undefined && machineId !== held.machineId && (await noteInstall(services, held.id, { machineId, environment: environmentOf(undefined, report) }))) {
        await revokeSuperseded(services, held.id);
    }
    return true;
};

// An install holding a file grant, as a view reads it, and what its agent last reported, if it ever has.
export interface FileInstall {
    readonly id: string;
    readonly card: string;
    readonly sync: DeviceSync;
    readonly report?: DeviceReport;
}

export const fileInstallsFrom = (records: readonly Install[]): FileInstall[] =>
    records.flatMap((held) => {
        const { id, card, files } = held;
        return files === undefined ? [] : [{ id, card, sync: syncOf(held, files), ...opt("report", reports.get(keyMaterialOf(files.key))?.report) }];
    });

export const fileInstalls = async ({ hosts }: Hosts): Promise<FileInstall[]> => fileInstallsFrom((await hosts.records()).value);

export const deviceReportsFrom = (records: readonly Install[]): DeviceReport[] =>
    records
        .flatMap(({ files }) => reports.get(keyMaterialOf(files?.key ?? "")) ?? [])
        .toSorted((a, b) => b.receivedAt - a.receivedAt)
        .map(({ report }) => report);

// The reports those installs posted, newest first.
export const deviceReports = async ({ hosts }: Hosts): Promise<DeviceReport[]> => deviceReportsFrom((await hosts.records()).value);

// Takes the file grant from every install `revoked` picks, in one write; what holds a card keeps it. Answers their names.
// Over records this build cannot read the revoke is refused (ManifestUnreadableError), and authorized_keys re-derived
// from what can be read, which is nobody: the key is out until the file is fixed.
export const revokeFiles = async (services: Stored, revoked: (held: Install) => boolean): Promise<string[]> => {
    if ((await services.hosts.records()).unreadable) {
        await restoreAuthorizedKeys(services);
    }
    let gone: readonly Install[] = [];
    await services.hosts.update((records) => {
        gone = records.filter((held) => held.files !== undefined && revoked(held));
        if (gone.length === 0) {
            return undefined;
        }
        const goneSet = new Set(gone);
        return records.flatMap((held) => (goneSet.has(held) ? withoutFiles(held) : [held]));
    });
    const problem = gone.length > 0 ? undefined : await syncFileProblem(services.config.historyRoot);
    if (problem !== undefined) {
        throw problem;
    }
    if (gone.length > 0) {
        publishRuntimeChange("hosts");
    }
    return gone.map(nameOf);
};
export const revokeFilesByToken = async (services: Stored, token: string): Promise<boolean> => (await revokeFiles(services, opens(token))).length > 0;
export const revokeFilesByName = async (services: Stored, name: string): Promise<boolean> =>
    (await revokeFiles(services, (held) => nameOf(held) === name)).length > 0;

/* HOW LONG AN ENROLLMENT NOBODY USES IS KEPT: ninety days since the install last used it, through either door, for the
   whole of it. (2026-12-21) Before, the SSH key went after ninety days and the device token never did, so a laptop given
   away kept the door that runs commands. A computer that was off for longer is unpaired: its folder, and its card here,
   stay as they are, and one Connect command enrolls it again.
   Looked at once a day, and never within an hour of a start. Days the sandbox was itself off count against nobody, since
   no computer could have reached it: what passed since the last look beyond the day between two is added to each record's
   last use. A record no use has been stamped on yet starts its ninety days at the first look. */
const ENROLLMENT_RETENTION_MS = 90 * DAY_MS;

export const dropUnusedInstalls = async ({ hosts, hostHub, logger }: Fleet, sinceLookMs: number | undefined, now: number = Date.now()): Promise<void> => {
    const offMs = Math.max(0, (sinceLookMs ?? 0) - DAY_MS);
    const dropped: string[] = [];
    await hosts.update((records) => {
        let changed = false;
        const next = records.flatMap((held) => {
            if (held.seenAt === undefined || hostHub.online(held.id)) {
                if (held.seenAt !== now) {
                    changed = true;
                    return [{ ...held, seenAt: now }];
                }
                return [held];
            }
            const seenAt = Math.min(now, held.seenAt + offMs);
            if (now - seenAt < ENROLLMENT_RETENTION_MS) {
                if (seenAt !== held.seenAt) {
                    changed = true;
                    return [{ ...held, seenAt }];
                }
                return [held];
            }
            changed = true;
            dropped.push(nameOf(held));
            return [];
        });
        return changed ? next : undefined;
    });
    if (dropped.length > 0) {
        logger.info({ dropped }, "hosts: dropped the enrollments of computers unused for ninety days");
        publishRuntimeChange("hosts");
    }
};
