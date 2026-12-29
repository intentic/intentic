import type { DeviceSync } from "@intentic/sandbox-contract/schemas/devices";
import { derivedMachineId, isDerivedMachineId, type MachineIdentity } from "@intentic/sandbox-contract/schemas/hosts";
import { opt } from "../../opt.js";
import type { EnrollmentRecord, FileGrant, HostEnrollmentFields, SyncMode } from "../../peers/enrollment.js";

/* ONE RECORD PER OS INSTALL (2026-12-21). An agent on a computer holds up to two grants here: the device card that lends
   the computer to this sandbox, and access to this sandbox's files over SSH (`files`: a key, and "sync" or "mirror").
   Each used to be an enrollment of its own, with its own token, expiry, revoke and name, and every reader worked out
   again which two were one computer. Both now stand on the install's one record. An install let at the files alone (all a
   member may enroll, or a computer that only syncs) has a record with no card, named after its key's comment.
   Which record an install is: the one that holds its key (type and body, whatever its comment), or the one that says the
   same computer and environment. A Windows PC and each distro on it are installs of their own: one hostname, several keys. */

export type Install = EnrollmentRecord<HostEnrollmentFields>;

// What a cardless record's id starts with: no card's id can hold a colon, so none is ever taken for a card's connection.
const CARDLESS = "files:";

const carded = (held: Pick<Install, "card">): boolean => held.card !== "";

// The name an install goes by on screen, in a refusal and in the revoke route: its connection, or its key's comment.
export const nameOf = ({ id, card }: Pick<Install, "id" | "card">): string => (card === "" ? id.slice(CARDLESS.length) : id);

// A key line's type and body, its comment dropped: the part sshd authenticates, and so the part that says which key.
export const keyMaterialOf = (key: string): string => key.trim().split(/\s+/).slice(0, 2).join(" ");

// The computer and environment a record says it is, when its agent has said both.
export const identityOf = ({ machineId = "", environment = "" }: MachineIdentity): string | undefined =>
    machineId === "" || isDerivedMachineId(machineId) || environment === "" ? undefined : `${machineId} ${environment}`;

// The digest of the token an install presents for its files: the grant's own, or the record's, when one pairing gave both.
export const fileDigestOf = ({ hash, files }: Install): string | undefined => (files === undefined ? undefined : (files.tokenDigest ?? hash));

// A file grant by its install's name and identity, no key or digest: those have no business reaching a browser.
export const syncOf = (held: Install, { mode }: FileGrant): DeviceSync => ({
    machine: nameOf(held),
    mode,
    ...opt("seenAt", held.seenAt),
    ...opt("machineId", isDerivedMachineId(held.machineId) ? undefined : held.machineId),
    ...opt("environment", held.environment === "" ? undefined : held.environment),
});

// A record's file grant as another record takes it over: still opened by the token its agent holds.
const grantOf = (held: Install | undefined): FileGrant | undefined =>
    held?.files === undefined ? undefined : { ...held.files, tokenDigest: held.files.tokenDigest ?? held.hash };

// A record once its file grant is gone, which for one that held nothing else is no record.
export const withoutFiles = ({ files: _files, ...held }: Install): Install[] => (carded(held) ? [held] : []);

const sameKey = (held: Install, key: string): boolean => held.files !== undefined && keyMaterialOf(held.files.key) === keyMaterialOf(key);

// The install that holds this sandbox's file sync, when it is not the one asking: a sandbox's files sync with one at a time.
export const otherSyncHolder = (records: readonly Install[], asking: Pick<Grant, "key" | "machineId" | "environment">): Install | undefined => {
    const identity = identityOf(asking);
    return records.find((held) => held.files?.mode === "sync" && !sameKey(held, asking.key) && (identity === undefined || identityOf(held) !== identity));
};

// The records with `holder`'s file grant standing alone: no other holds the same key, nor syncs files beside it.
const soleHolder = (records: readonly Install[], holder: Install): Install[] => {
    const { files } = holder;
    return records.flatMap((held) =>
        files !== undefined && held !== holder && (sameKey(held, files.key) || (files.mode === "sync" && held.files?.mode === "sync")) ? withoutFiles(held) : [held],
    );
};

// The records with a device pairing's record in them. It replaces the one of its connection and keeps that one's file
// grant, unless it brought its own or the card has come to stand for another computer, whose files access was its own.
export const placed = (records: readonly Install[], issued: Install): Install[] => {
    const replaced = records.find((held) => held.id === issued.id);
    const [was, is] = [replaced, issued].map((held) => (held === undefined || isDerivedMachineId(held.machineId) ? undefined : held.machineId));
    const files = issued.files ?? (was !== undefined && is !== undefined && was !== is ? undefined : grantOf(replaced));
    const next = { ...issued, ...opt("files", files) };
    return soleHolder([...records.filter((held) => held !== replaced), next], next);
};

export interface Grant {
    readonly key: string;
    readonly mode: SyncMode;
    // Who minted the pairing it was granted by; absent, nobody is named (paired-by.ts).
    readonly mintedBy?: string | undefined;
    // sha256 of the token the agent will present for it.
    readonly digest: string;
    readonly at: number;
    // What the agent said it is; absent from one too old to say, whose first report says it instead (file-access.ts).
    readonly machineId?: string | undefined;
    readonly environment?: string | undefined;
    // What an install with no record yet goes by, when not its key's comment.
    readonly name?: string;
    readonly seenAt?: number | undefined;
}

// A name no other record goes by.
const freeName = (records: readonly Install[], name: string): string => {
    const taken = new Set(records.map(nameOf));
    let free = name;
    for (let count = 2; taken.has(free); count += 1) {
        free = `${name}-${count}`;
    }
    return free;
};

// The records with a file grant on the install it was made to: beside its card when it has one, under a token of its own,
// since a pairing for files alone must neither hand out nor replace the token that opens the device door.
export const granted = (records: readonly Install[], grant: Grant): Install[] => {
    const { key, mode, mintedBy, digest, at, seenAt, name = key.trim().split(" ")[2] ?? "unknown", machineId, environment = "" } = grant;
    const identity = identityOf(grant);
    const same = records.filter((held) => sameKey(held, key) || (identity !== undefined && identityOf(held) === identity));
    const onto = same.findLast(carded) ?? same.at(-1);
    const id = onto?.id ?? `${CARDLESS}${freeName(records, name)}`;
    // No digest of its own on a record that holds no card, so no release, this or an older one, opens the device door to it.
    const alone = { id, hash: "", enrolledAt: at, card: "", environment, machineId: machineId ?? derivedMachineId(id), ...opt("seenAt", seenAt) };
    const base = onto !== undefined && carded(onto) ? onto : alone;
    const next: Install = { ...base, files: { key, mode, ...opt("mintedBy", mintedBy), ...opt("tokenDigest", digest === base.hash ? undefined : digest) } };
    const others = records.flatMap((held) => (held === onto ? [next] : carded(held) || !same.includes(held) ? [held] : []));
    return soleHolder(onto === undefined ? [...others, next] : others, next);
};

// The records once `by` stands for the install `stale` was: a file grant only `stale` held goes to it, in the same write.
export const folded = (records: readonly Install[], stale: string, by: string): Install[] | undefined => {
    const gone = records.find((held) => held.id === stale);
    const kept = records.find((held) => held.id === by);
    return gone === undefined || kept === undefined
        ? undefined
        : records.flatMap((held) => (held === gone ? [] : held === kept ? [{ ...kept, ...opt("files", kept.files ?? grantOf(gone)) }] : [held]));
};
