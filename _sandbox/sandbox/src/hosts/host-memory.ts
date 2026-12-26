import type { HostRoom } from "@intentic/constants/memory-room";
import { DEVICE_FEATURE_ROOM_LEDGER, deviceSupports, HOST_NATIVE_ENVIRONMENT, hostConnectionKey, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import type { Pinged } from "../peers/peer-hub.js";
import type { LedgerDoor } from "../workload/readings/room-ledger.js";
import type { HostSource } from "../workload/readings/room-readings.js";
import type { Services } from "../composition.js";
import { devices } from "./device-reports.js";
import { hostSaidFrom } from "./host-room.js";
import { hostRunningSelf, ownSlug } from "./self-host.js";

/* THE MEMORY OF THE MACHINE THIS SANDBOX RUNS ON (2026-11-02), for the room gate (workload/resource-budget.ts). The
   sandbox's own reading is its cgroup and the kernel under it, which on a Windows PC is Docker Desktop's WSL2 VM, not
   Windows: on 2026-11-02 the VM read as roomy while rog's Windows had 1.1 GB left and froze for 43 s. The Windows side's
   agent answers every heartbeat with what Windows has (DevicePingSchema, every HOST_HEARTBEAT_MS), the hub keeps the
   last answer (peers/peer-hub.ts `pinged`), and this turns it into the host part of a reading (host-room.ts).

   It fails open everywhere: no connected machine runs this sandbox, or that machine has nothing fresh to say
   (host-room.ts): each is "no host to answer to", never "no room", so a PC that went to sleep never holds every heavy
   command.

   A HEARTBEAT IS UP TO HALF A MINUTE OLD, AND WORK HELD ON IT WAITED FOR THE NEXT ONE (2026-12-21). Of the 88 hours
   this sandbox's heavy commands were held for room in two weeks (perf.jsonl `room.admit`, 2026-12-08..21), 74 were
   held on rog's figure, and those holds ended on the heartbeat's beat: on 2026-12-21, 107 of the 169 commands admitted
   after such a hold started within the same six seconds of the half minute, having asked at every second of it.
   Sampled each second for fifteen minutes that evening, Windows' available memory was a median 0.8 GiB and at worst
   11.8 GiB from the figure the gate held, and moved a median 1.6 GiB between two heartbeats. Replayed on that sample, a
   4 GiB command the heartbeat's figure held waited 15.5 s for that figure to show room, and 5.7 s with the machine
   asked every five seconds: in 14 of those 30 seconds Windows already had the room. So a reader may say how old an
   answer it accepts (`maxAgeMs`): past that the machine is asked now, one ask shared by everyone asking at once, and
   its answer stands for every reader until a heartbeat is newer. Only the room gate asks, and only for work the
   heartbeat's figure would hold (resource-budget.ts HOST_HELD_MAX_AGE_MS). */

// How long the answer to "which connected machine runs me" is kept: it is read off device readings already held, and the
// budget asks every ten seconds.
const SELF_RECHECK_MS = 60_000;

// Which machine runs this sandbox is only known from a device listing, which nothing may have asked for since the daemon
// started. With none known and a machine connected, one listing is asked for this often, in the background.
const FIND_SELF_MS = 15 * 60_000;

// How long a fresh reading waits on the machine's answer: a ping answers in milliseconds, and the last heartbeat stands in
// for one that does not come in time.
const FRESH_PING_MS = 3_000;

// The doors a host part is read from (host-room.ts hostRoomFrom: this door, then its machine's Windows side), each asked
// now; a door that is not connected or does not answer in time is left out, so its last heartbeat is read instead.
const pingedNow = async (hub: Pick<Services["hostHub"], "client">, door: string, now: () => number): Promise<Map<string, Pinged>> => {
    const { card } = parseHostConnection(door);
    const doors = [...new Set([door, hostConnectionKey(card, HOST_NATIVE_ENVIRONMENT)])];
    const answers = await Promise.all(
        doors.map(async (id): Promise<readonly [string, Pinged] | undefined> => {
            const client = hub.client(id);
            // a ping that fails or times out is no fresh answer; the last heartbeat is read instead.
            const answer = await client?.ping(undefined, { signal: AbortSignal.timeout(FRESH_PING_MS) }).catch(() => undefined);
            return answer === undefined ? undefined : [id, { at: now(), answer }];
        }),
    );
    return new Map(answers.filter((entry) => entry !== undefined));
};

// Which door runs this sandbox, and when that was last asked.
interface SelfDoor {
    readonly at: number;
    readonly door: string | undefined;
}

// The host part as a door's machine last said it, heartbeat or asked: `fresh` asks the machine now, `maxAgeMs` only
// where its last answer is older than that, and a door nothing answers for is no host part. Apart from the source below
// so it can be read without a composed daemon.
type HostOptions = Parameters<HostSource>[0];
export const hostRoomReader = (hub: Pick<Services["hostHub"], "client" | "state">, now: () => number = Date.now): ((door: string | undefined, options?: HostOptions) => Promise<HostRoom | undefined>) => {
    // What the machine answered when asked between heartbeats, by door: read until that door's heartbeat is newer.
    const asked = new Map<string, Pinged>();
    let asking: Promise<void> | undefined;
    const said = (id: string): Pinged | undefined => {
        const beat = hub.state(id).pinged;
        const own = asked.get(id);
        return own !== undefined && (beat === undefined || own.at > beat.at) ? own : beat;
    };
    // Asks the machine now; callers arriving while one ask is out share it.
    const askNow = (door: string): Promise<void> => {
        asking ??= pingedNow(hub, door, now)
            .then((answers) => {
                for (const [id, answer] of answers) {
                    asked.set(id, answer);
                }
            })
            .finally(() => {
                asking = undefined;
            });
        return asking;
    };
    return async (door, options) => {
        const last = hostSaidFrom(door, said, now());
        // Nothing to refresh where the machine has never said its memory (any side but Windows): it is not asked for it.
        const tooOld = options?.maxAgeMs !== undefined && last !== undefined && now() - last.at > options.maxAgeMs;
        if (door === undefined || !(options?.fresh === true || tooOld)) {
            return last?.room;
        }
        await askNow(door);
        return hostSaidFrom(door, said, now())?.room;
    };
};

// Which door runs this sandbox, read off device readings already held and kept SELF_RECHECK_MS; with none known and a
// machine connected, a listing is asked for in the background every FIND_SELF_MS.
const selfDoorFinder = (now: () => number): ((services: Services) => Promise<string | undefined>) => {
    let self: SelfDoor = { at: Number.NEGATIVE_INFINITY, door: undefined };
    let listedAt = Number.NEGATIVE_INFINITY;
    return async (services) => {
        if (now() - self.at < SELF_RECHECK_MS) {
            return self.door;
        }
        self = { at: now(), door: await hostRunningSelf(services) };
        if (self.door === undefined && ownSlug(services) !== undefined && services.hostHub.connected().length > 0 && now() - listedAt >= FIND_SELF_MS) {
            listedAt = now();
            // a listing that failed leaves the host unknown, which is no constraint; the next one is in FIND_SELF_MS
            void devices(services).catch(() => undefined);
        }
        return self.door;
    };
};

// The budget's source of the host part: never throws, and answers undefined until composing has finished (`whole` is
// read per call for that reason).
export const hostRoomSource = (whole: () => Services, now: () => number = Date.now): HostSource => {
    const selfDoor = selfDoorFinder(now);
    let reader: ReturnType<typeof hostRoomReader> | undefined;
    return async (options) => {
        try {
            const services = whole();
            reader ??= hostRoomReader(services.hostHub, now);
            return await reader(await selfDoor(services), options);
        } catch {
            // a host part that cannot be read is no host part, and the sandbox's own reading stands
            return undefined;
        }
    };
};

/* WHERE THE MEMORY POOL'S LEDGER IS KEPT (2026-12-26, workload/readings/room-ledger.ts): the computer's daemon on the
   computer this sandbox runs on, at its own side, the door named after its card, which every sandbox on that computer
   reaches, so they all tell one ledger; that side's distro door only where the card's own side does not keep one. Only a
   daemon advertising `room-ledger` is asked. Never throws: no door is no ledger, and the gate judges as before it. */
export const hostLedgerDoor = (whole: () => Services, now: () => number = Date.now): LedgerDoor => {
    const selfDoor = selfDoorFinder(now);
    return async () => {
        try {
            const services = whole();
            const door = await selfDoor(services);
            if (door === undefined) {
                return undefined;
            }
            for (const id of new Set([hostConnectionKey(parseHostConnection(door).card, HOST_NATIVE_ENVIRONMENT), door])) {
                const client = deviceSupports(services.hostHub.state(id).facts, DEVICE_FEATURE_ROOM_LEDGER) ? services.hostHub.client(id) : undefined;
                if (client !== undefined) {
                    return (ask, signal) => client.roomLedger(ask, { signal });
                }
            }
            return undefined;
        } catch {
            // a hub that cannot be read is no ledger, and the gate judges as before it
            return undefined;
        }
    };
};
