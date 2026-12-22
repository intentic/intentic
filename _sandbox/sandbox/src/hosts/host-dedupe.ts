import type { SharedIdentity } from "@intentic/sandbox-contract/schemas/devices";
import type { Services } from "../composition.js";
import { folded, identityOf } from "./enrollment/install-records.js";

// Drop superseded enrollments only after a newer connection proves the same agent-reported machine id and environment.
// Derived placeholder ids prove nothing. Use append order to remove only older entries; never drop one connected now.
// Simultaneous live identities may be clones or alternate addresses, so keep both and expose sharedIdentities instead.
// What the dropped one alone held of this sandbox's files goes to the one that replaces it (install-records.ts `folded`).

type Enrolled = { readonly id: string; readonly card: string; readonly machineId: string; readonly environment: string };
type Online = (id: string) => boolean;

// One machine environment's enrollments, oldest first, keyed by the identity they report. Derived ids sit out. One that
// holds no card counts as older than any that does, whichever came first: it is the card's that the computer connects by.
const byIdentity = (enrolled: readonly Enrolled[]): Map<string, Enrolled[]> => {
    const groups = new Map<string, Enrolled[]>();
    for (const entry of enrolled.toSorted((a, b) => Number(a.card !== "") - Number(b.card !== ""))) {
        const key = identityOf(entry);
        if (key !== undefined) {
            groups.set(key, [...(groups.get(key) ?? []), entry]);
        }
    }
    return groups;
};

export interface Superseded {
    readonly stale: Enrolled;
    // The enrollment that made it dead: the one that just connected, or at boot the newest of its machine environment.
    readonly by: Enrolled;
}

// What to revoke. With `keeper`, only that connection's own machine environment, judged against it (on connect);
// without, every machine environment, judged against its newest enrollment (at boot, when nothing holds a socket yet).
export const supersededEnrollments = (enrolled: readonly Enrolled[], online: Online, keeper?: string): Superseded[] =>
    [...byIdentity(enrolled).values()].flatMap((group) => {
        const said = group.find((entry) => entry.id === keeper);
        // One that holds no card keeps nothing: what it said of itself is judged against the newest, as at boot.
        const at = keeper === undefined || said?.card === "" ? group.length - 1 : group.findIndex((entry) => entry === said);
        const by = group[at];
        if (by === undefined) {
            return [];
        }
        return group.slice(0, at).flatMap((stale) => (online(stale.id) ? [] : [{ stale, by }]));
    });

// Two or more connections live at once under one identity: what the Devices screen warns about, since this sandbox
// cannot tell those computers apart and so never dedupes them.
export const sharedIdentities = (enrolled: readonly Enrolled[], online: Online): SharedIdentity[] =>
    [...byIdentity(enrolled).values()].flatMap((group) => {
        const live = group.filter((entry) => online(entry.id));
        const first = live[0];
        return first === undefined || live.length < 2
            ? []
            : [{ machineId: first.machineId, connections: live.map(({ id, card, environment }) => ({ id, card, environment })) }];
    });

// Drops what `supersededEnrollments` names, asking the hub again right before each one, since a socket may have
// arrived while the list was read. Answers the connection keys it revoked.
export const revokeSuperseded = async (services: Pick<Services, "hosts" | "hostHub" | "logger">, keeper?: string): Promise<string[]> => {
    const online: Online = (id) => services.hostHub.online(id);
    const revoked: string[] = [];
    for (const { stale, by } of supersededEnrollments((await services.hosts.records()).value, online, keeper)) {
        if (online(stale.id)) {
            continue;
        }
        await services.hosts.update((records) => folded(records, stale.id, by.id));
        revoked.push(stale.id);
        services.logger.info(
            { revoked: stale.id, card: stale.card, supersededBy: by.id, machineId: stale.machineId, environment: stale.environment },
            "hosts: revoked an older key of a computer that has since connected with a newer one",
        );
    }
    return revoked;
};

// The live-identity clashes as the device list carries them; a list that cannot be read is no clash, not a failure.
// `enrolled` is the enrollments a caller already reads for something else (host-peer.ts's HostFiles).
export const liveSharedIdentities = async (
    services: Pick<Services, "hosts" | "hostHub">,
    enrolled?: () => Promise<readonly Enrolled[]>,
): Promise<SharedIdentity[]> => {
    const connected = services.hostHub.connected();
    if (connected.length < 2) {
        return [];
    }
    const live = new Set(connected);
    return sharedIdentities(await (enrolled === undefined ? services.hosts.list() : enrolled()), (id) => live.has(id));
};
