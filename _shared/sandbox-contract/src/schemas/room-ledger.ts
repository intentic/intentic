import { z } from "zod";

/* WHAT THE SANDBOXES ON ONE COMPUTER SHARE, KEPT BY THE COMPUTER'S DAEMON (2026-12-26). Each sandbox's memory gate
   (the sandbox's workload/resource-budget.ts) judged room on what its kernel had free at that moment, and could not see
   what the sandboxes beside it had just admitted and were about to grow into: on rog four sandboxes may take 162 GiB by
   their limits from a WSL VM of 43, and on 2026-12-26 memory used outside one of them went from 0.7 to 19.8 GiB in
   sixteen minutes and the VM ran out. And a phone attached to a computer was lent to one conversation at a time only
   within one sandbox, so two sandboxes could tap on it at once.

   So the computer's daemon (@intentic/machine, device/sandbox-rounds/room-ledger/) keeps a ledger both ask, keyed by
   the link a call comes in on, never by anything the call says about itself:
   - `roomLedger`: what a sandbox's gate holds for work it admitted and that has not yet grown into its reading, renewed
     while it holds anything and gone by itself when it stops; answered with what the OTHER sandboxes on the same memory
     pool hold, as totals. With `claim`, the claim is judged by the daemon on that ledger, one at a time, so two gates
     asking in the same instant cannot both have the last room.
   - `phoneLease`: whose turn it is at a phone attached to this computer, between sandboxes; each sandbox's own line
     stays in front of it for its own conversations (the sandbox's hosts/android/phone-leases.ts).
   Both are sent only to a daemon advertising their feature (`room-ledger`, `phone-lease`), and both fail open: a
   sandbox that gets no answer in time judges as it did before either existed.

   No GPU lease beside them: a sandbox's local models run on the CPU, GPU models are one server on the host that every
   sandbox shares and that schedules itself, and the only GPU work two sandboxes could run at once (`gpu-run` with the
   owner's GPU switch on in both) has no incident on record and nothing either engine can see of the other's. */

// What one claim can count for at most in the totals another sandbox is answered: a quarter of the pool's memory, never
// under 4 GiB, so no sandbox can make the others keep more than that free by claiming much.
export const ROOM_LEDGER_CAP_MIN_BYTES = 4 * 1024 ** 3;
export const roomLedgerCapBytes = (totalBytes: number): number => Math.max(ROOM_LEDGER_CAP_MIN_BYTES, Math.floor(totalBytes / 4));

const bytes = z.number().int().nonnegative().max(2 ** 50);

// One claim judged on the ledger: `bytes` held once granted, granted while `availableBytes` (the pool's available memory
// as the asking gate read it) still leaves `needBytes` past what the asker holds itself (`heldBytes`), what work a person
// waits on elsewhere is short of, and the larger of what the other sandboxes hold and `tookBytes`: what the asking gate
// keeps free for what others took of the pool lately (the sandbox's workload/readings/others-growth.ts). Those two are
// guesses at the same neighbours' next growth, so they are never both counted. Work a person is waiting on (`person`)
// is always granted, and counted.
export const RoomClaimSchema = z
    .object({
        bytes,
        needBytes: bytes,
        availableBytes: bytes,
        tookBytes: bytes,
        person: z.boolean(),
    })
    .strict();
export type RoomClaim = z.infer<typeof RoomClaimSchema>;

export const RoomLedgerAskSchema = z
    .object({
        // The memory pool: the boot id of the kernel the sandbox runs on (/proc/sys/kernel/random/boot_id). Containers that
        // share one kernel share its memory, whatever engine runs them (one WSL VM, one Docker Desktop VM, one Linux host),
        // and a sandbox can only name the pool it is in.
        pool: z.string().min(8).max(64),
        // One per boot of the sandbox's daemon, with `seq` rising within it: an exchange that arrives after a later one is
        // not applied over it.
        boot: z.string().min(8).max(64),
        seq: z.number().int().nonnegative(),
        // The pool's memory (MemTotal), which the caps are a share of.
        totalBytes: bytes,
        // What work the gate admitted still holds off its reading: admitted, not yet resident.
        heldBytes: bytes,
        // What work a person is waiting on here is short of: work nobody waits on elsewhere keeps it free.
        waitingBytes: bytes,
        claim: RoomClaimSchema.optional(),
    })
    .strict();
export type RoomLedgerAsk = z.infer<typeof RoomLedgerAskSchema>;

// The other sandboxes of the asker's pool, as totals with each one's part capped (roomLedgerCapBytes); never which
// sandbox holds what.
export const RoomLedgerAnswerSchema = z.object({
    // Set where the ask carried a claim.
    granted: z.boolean().optional(),
    heldBytes: bytes,
    waitingBytes: bytes,
    // How many of them hold anything.
    sandboxes: z.number().int().nonnegative(),
});
export type RoomLedgerAnswer = z.infer<typeof RoomLedgerAnswerSchema>;

// One call's turn at a phone attached to this computer: `take` asks for it for as long as the call may keep it busy,
// `release` gives back every phone this sandbox holds there (its conversations' turns are over). `serial` names the phone;
// absent, the only one attached.
export const PhoneLeaseAskSchema = z
    .object({
        op: z.enum(["take", "release"]),
        serial: z.string().min(1).max(200).optional(),
        busyMs: z
            .number()
            .int()
            .nonnegative()
            .max(60 * 60_000)
            .optional(),
    })
    .strict();
export type PhoneLeaseAsk = z.infer<typeof PhoneLeaseAskSchema>;

// Lent, or another sandbox has it: for how long it has, until when at the latest (both relative, since two machines'
// clocks differ), and how many sandboxes are in line before the asker.
export const PhoneLeaseAnswerSchema = z.object({
    lent: z.boolean(),
    heldForMs: z.number().int().nonnegative().optional(),
    freeInMs: z.number().int().nonnegative().optional(),
    ahead: z.number().int().nonnegative().optional(),
});
export type PhoneLeaseAnswer = z.infer<typeof PhoneLeaseAnswerSchema>;
