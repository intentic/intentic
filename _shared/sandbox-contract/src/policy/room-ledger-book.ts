import { roomLedgerCapBytes, type RoomLedgerAnswer, type RoomLedgerAsk } from "../schemas/room-ledger.js";

/* WHAT THE SANDBOXES ON ONE MEMORY POOL HOLD, KEPT BY THE COMPUTER'S DAEMON FOR ALL OF THEM (2026-12-26,
   schemas/room-ledger.ts says why). The computer's daemon serves it, one per process (@intentic/machine,
   device/sandbox-rounds/room-ledger/room-ledger.ts); pure here, so the sandbox's own tests judge two gates against the
   very ledger it runs. Each sandbox's gate tells it what it holds for work it admitted and that has not grown into memory
   yet, and is answered with what the other sandboxes on its pool hold. What this decides, and only this:
   - THE POOL is the kernel a sandbox runs on, by its boot id: one WSL VM on Windows, one Docker Desktop VM, one Linux
     host. A sandbox in another VM or on another computer shares no memory with this one and is never counted against it,
     and a sandbox can only name the pool it is in, since a boot id is not something it can guess.
   - EACH LINK IS ONE ENTRY, keyed by the link the call came in on, never by anything it says, and answered in totals:
     no sandbox learns another's name, commands or conversations, nor which of them holds what.
   - A CLAIM IS JUDGED HERE, one at a time (the computer's daemon answers one call at a time), so of two gates asking for
     the last room in the same instant one is granted and the other is told what was just granted. Work a person waits on
     is always granted and counted; nobody waits on a ledger to start it.
   - NO ENTRY OUTLIVES ITS SANDBOX'S RENEWALS: one not renewed within EXPIRY_MS is forgotten, by a clock that never jumps,
     so a sandbox that stopped, restarted, lost its link or slept with its PC takes nothing with it, and a VM that
     restarted is a new pool. The computer's daemon restarting forgets every entry; the gates tell it again within seconds.
   - NO SANDBOX CAN BLOCK THE OTHERS: each entry counts for at most a quarter of the pool (roomLedgerCapBytes), all of
     them for at most half, and what a person waits on over there counts for at most WAITING_MS of each wait. */

// Five of a sandbox's renewals (RENEW_MS in its workload/readings/room-ledger.ts).
export const EXPIRY_MS = 10_000;
// How long one wait of a person's work counts against the other sandboxes' work nobody waits on.
export const WAITING_MS = 2 * 60_000;

interface Entry {
    readonly pool: string;
    readonly boot: string;
    readonly seq: number;
    readonly heldBytes: number;
    readonly waitingBytes: number;
    // Since when this sandbox's people have been waiting, without a break.
    readonly waitingSince: number | undefined;
    readonly renewedAt: number;
}

export interface RoomLedger {
    /** One sandbox's exchange, by the link it came in on. */
    readonly exchange: (link: string, ask: RoomLedgerAsk) => RoomLedgerAnswer;
    /** How many sandboxes are in the ledger now: for this process's own log. */
    readonly size: () => number;
}

export const createRoomLedger = ({ now = () => performance.now() }: { readonly now?: () => number } = {}): RoomLedger => {
    const entries = new Map<string, Entry>();

    const forgetStale = (at: number): void => {
        for (const [link, entry] of entries) {
            if (at - entry.renewedAt > EXPIRY_MS || at < entry.renewedAt) {
                entries.delete(link);
            }
        }
    };

    // The other sandboxes of a pool, capped by the asker's pool size; the asker can shrink only its own answer by it.
    const othersOf = (link: string, pool: string, totalBytes: number, at: number): RoomLedgerAnswer => {
        const cap = roomLedgerCapBytes(totalBytes);
        let heldBytes = 0;
        let waitingBytes = 0;
        let sandboxes = 0;
        for (const [other, entry] of entries) {
            if (other === link || entry.pool !== pool) {
                continue;
            }
            heldBytes += Math.min(cap, entry.heldBytes);
            if (entry.waitingSince !== undefined && at - entry.waitingSince < WAITING_MS) {
                waitingBytes += Math.min(cap, entry.waitingBytes);
            }
            if (entry.heldBytes > 0) {
                sandboxes += 1;
            }
        }
        const most = Math.floor(totalBytes / 2);
        const held = Math.min(most, heldBytes);
        return { heldBytes: held, waitingBytes: Math.min(most - held, waitingBytes), sandboxes };
    };

    return {
        exchange: (link, ask) => {
            const at = now();
            forgetStale(at);
            const previous = entries.get(link);
            const others = othersOf(link, ask.pool, ask.totalBytes, at);
            // An exchange that arrives after a later one of the same boot (it missed its answer, and its sandbox has
            // moved on) changes nothing, and a claim in it is not granted.
            if (previous !== undefined && previous.boot === ask.boot && ask.seq <= previous.seq) {
                return ask.claim === undefined ? others : { ...others, granted: false };
            }
            let { heldBytes } = ask;
            let granted: boolean | undefined;
            if (ask.claim !== undefined) {
                const { bytes, needBytes, availableBytes, tookBytes, person } = ask.claim;
                granted = person || availableBytes - Math.max(others.heldBytes, tookBytes) - others.waitingBytes - ask.heldBytes >= needBytes;
                if (granted) {
                    heldBytes += bytes;
                }
            }
            const stillWaiting = previous !== undefined && previous.pool === ask.pool && previous.waitingBytes > 0;
            entries.set(link, {
                pool: ask.pool,
                boot: ask.boot,
                seq: ask.seq,
                heldBytes,
                waitingBytes: ask.waitingBytes,
                waitingSince: ask.waitingBytes === 0 ? undefined : stillWaiting ? (previous.waitingSince ?? at) : at,
                renewedAt: at,
            });
            return granted === undefined ? others : { ...others, granted };
        },
        size: () => {
            forgetStale(now());
            return entries.size;
        },
    };
};
