import { DEVICE_FEATURE_PHONE_LEASE, deviceSupports, HOST_NATIVE_ENVIRONMENT, hostConnectionKey } from "@intentic/sandbox-contract/schemas/hosts";
import type { PhoneLeaseAsk } from "@intentic/sandbox-contract/schemas/room-ledger";
import type { HostHub } from "../host-peer.js";
import type { PhoneNamed, RemotePhone, RemotePhones } from "./phone-leases.js";

// THE LEASE ON A PHONE BETWEEN SANDBOXES, AT THE COMPUTER IT IS ATTACHED TO (phone-leases.ts says why). Asked at that
// computer's own side, the door named after its card, which every sandbox linked to it reaches, and only where its
// daemon advertises `phone-lease`. It fails open: a computer whose daemon does not keep the lease, does not answer within
// ANSWER_MS, or is not connected lends the phone as before; after a missed answer it is not asked again for DOWN_MS, so
// no call waits on it twice.

const ANSWER_MS = 2_000;
const DOWN_MS = 60_000;
// The longest the computer's daemon takes a call to keep a phone busy for (PhoneLeaseAskSchema).
const LONGEST_BUSY_MS = 60 * 60_000;

export const remotePhones = (
    hub: () => Pick<HostHub, "client" | "state">,
    report: (machine: string, coordinated: boolean) => void,
    now: () => number = () => performance.now(),
): RemotePhones => {
    const localOnly = new Set<string>();
    const downUntil = new Map<string, number>();
    const ask = async (machine: string, input: PhoneLeaseAsk): Promise<RemotePhone | undefined> => {
        if (now() < (downUntil.get(machine) ?? Number.NEGATIVE_INFINITY)) {
            return undefined;
        }
        const door = hostConnectionKey(machine, HOST_NATIVE_ENVIRONMENT);
        const peers = hub();
        const client = deviceSupports(peers.state(door).facts, DEVICE_FEATURE_PHONE_LEASE) ? peers.client(door) : undefined;
        if (client === undefined) {
            return undefined;
        }
        try {
            const answer = await client.phoneLease(input, { signal: AbortSignal.timeout(ANSWER_MS) });
            return answer.lent ? { lent: true } : { lent: false, heldForMs: answer.heldForMs ?? 0, freeInMs: answer.freeInMs ?? 0, ahead: answer.ahead ?? 0 };
        } catch {
            // no answer in time, a dropped link or a refusal: the phone is lent as before the lease existed, for a while
            downUntil.set(machine, now() + DOWN_MS);
            return undefined;
        }
    };
    const serialOf = (phone: PhoneNamed): Pick<PhoneLeaseAsk, "serial"> => (phone.serial === undefined ? {} : { serial: phone.serial });
    return {
        take: async (phone) => {
            const answer = await ask(phone.machine, {
                op: "take",
                ...serialOf(phone),
                busyMs: Math.min(LONGEST_BUSY_MS, Math.max(0, Math.round(phone.busyMs))),
            }).catch(() => undefined);
            if (answer === undefined && !localOnly.has(phone.machine)) {
                localOnly.add(phone.machine);
                report(phone.machine, false);
            } else if (answer !== undefined && localOnly.delete(phone.machine)) {
                report(phone.machine, true);
            }
            return answer;
        },
        release: (phone) => {
            // a release that does not arrive ends there by itself, once the phone's last call has gone quiet
            void ask(phone.machine, { op: "release", ...serialOf(phone) }).catch(() => undefined);
        },
    };
};
