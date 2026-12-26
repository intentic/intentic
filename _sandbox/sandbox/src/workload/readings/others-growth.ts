import type { MemoryReading } from "@intentic/constants/memory-room";
import type { Taken } from "../room-wait-queue.js";

/* WHAT OTHERS ON THIS MACHINE ARE TAKING OF ITS MEMORY (2026-12-26). That evening this sandbox used 20 of its 42 GiB and
   still ran out: another sandbox in the same WSL VM went from 0.7 to 19.8 GiB in sixteen minutes, 1.2 GiB a minute at the
   steepest, and every look here admitted work on the memory available at that moment, which was gone before the work had
   grown into it. The VM's swap filled, the kernel killed processes outside this sandbox, and the daemon, paging in its
   own program, stopped answering for five minutes. No other sandbox's gate can be asked, but what they took shows here:
   the machine's available memory fell by more than this sandbox grew.

   So what others took in the last two minutes is expected to be taken once more, and kept out of the free memory work
   nobody waits on is judged by. Two minutes is what the work itself needs to grow and to show in a reading. At most
   MOST_KEPT_BYTES, since a neighbour that starts one large build takes it once. Replayed over the six days before, it cut
   the starts after which the machine fell under 1 GiB by a quarter, for a seventh more waiting; a machine nobody else
   fills keeps nothing.

   (2026-12-26) BESIDE THE LEDGER, NOT ON TOP OF IT. Where the computer's daemon keeps a ledger of what the sandboxes on
   this memory pool hold for work their gates admitted (readings/room-ledger.ts), that and this are two guesses at the
   same neighbours' next growth: the gate keeps the larger of the two free, never both (resource-budget.ts `othersFor`).
   This one stays for what the ledger cannot see: a sandbox older than the ledger or not linked to the computer's daemon,
   a person's own programs in the VM, memory a neighbour's gate never priced, and the next build of a neighbour that has
   not asked yet. Replayed over the six days before against the two other ways of putting them together, adding them held
   work three times as long, and taking off this rule what the neighbours' own claims explained of their growth let work
   start into a machine about to run short; the larger of the two does neither. With no ledger, this is all there is. */
const WINDOW_MS = 2 * 60_000;
const MOST_KEPT_BYTES = 4 * 1024 ** 3;

// The machine's memory less what others on it use: what it has available and what this sandbox holds of it resident.
const oursOrFree = ({ availableBytes, usedBytes, swapBytes }: MemoryReading): number | undefined =>
    availableBytes === undefined || usedBytes === undefined ? undefined : availableBytes + usedBytes - swapBytes;

/** What others took of the machine's memory in the two minutes up to `taken`, by the `recent` readings; 0 where nothing says. */
export const othersGrowthOf = (taken: Taken, recent: readonly Taken[]): number => {
    const now = oursOrFree(taken.reading);
    if (now === undefined) {
        return 0;
    }
    const before = recent.flatMap(({ at, reading }) => (at >= taken.at - WINDOW_MS && at <= taken.at ? [oursOrFree(reading) ?? now] : []));
    return Math.min(MOST_KEPT_BYTES, Math.max(now, ...before) - now);
};
