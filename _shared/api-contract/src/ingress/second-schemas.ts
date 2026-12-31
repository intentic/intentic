import { SANDBOX_ID } from "@intentic/sandbox-contract/ids/sandbox-id";
import { z } from "zod";

/* THE COMPUTER THAT WOULD TAKE OVER (2026-12-31). An owner can name a second computer for a sandbox while all is well: the
 * first hands it the key and the address of the sandbox's backups outside itself (`ic`, sandbox/second/), sealed to it,
 * with the report key it asks here under. The platform learns who is named from those asks and nothing else, and keeps no
 * key and no address of a backup.
 *
 * `POST /host-report/second`: that computer says it is there, which backup it could restore, and hears whether its owner
 * pressed for it to take over. Nothing takes over by itself. */

const MomentSchema = z.number().int().nonnegative().max(8_640_000_000_000_000);

export const HostSecondAskSchema = z.object({
    asks: z
        .array(
            z.object({
                sandbox: z.string().regex(SANDBOX_ID),
                key: z.string().min(1).max(128),
                // When its owner named this computer: a later "no longer" from them, or another computer named since, ends it.
                namedAt: MomentSchema,
                // The newest backup it can restore, and why there is none it can.
                backupAt: MomentSchema.optional(),
                problem: z.string().max(500).optional().catch(undefined),
                // While it restores one to take over, since when; and why the last try failed.
                takingSince: MomentSchema.optional().catch(undefined),
                failed: z.string().max(500).optional().catch(undefined),
            }),
        )
        .min(1)
        .max(64),
    // The computer's own name, the side of it that asks and its `ic` machine id, as a takeover spells them.
    host: z.string().trim().min(1).max(120),
    os: z.string().max(40).optional().catch(undefined),
    env: z.string().max(80).optional().catch(undefined),
    machineId: z.string().trim().max(120).optional().catch(undefined),
});
export type HostSecondAsk = z.infer<typeof HostSecondAskSchema>;

// `take`: the ones its owner pressed for just now, each handed out once. `forget`: the ones it is no longer named for, or
// runs itself by now, so it drops the key it was given. `held`: the ones that can be reached where they are, or could until
// a moment ago, which nobody takes over.
export const HostSecondAnswerSchema = z.object({ take: z.array(z.string()), forget: z.array(z.string()), held: z.array(z.string()).default([]) });

// What an accepted announce says of it to the copy that runs the sandbox: who is named, or when that was taken back.
export const SecondStandingSchema = z.object({ host: z.string().optional(), droppedAt: MomentSchema.optional() });
export type SecondStanding = z.infer<typeof SecondStandingSchema>;

// How often it asks, which is the longest a press waits to be heard.
export const SECOND_ASK_EVERY_MS = 30_000;
// Heard within this, it is there and would hear a press.
export const SECOND_FRESH_MS = 10 * 60_000;

/* No press is carried out within this of the last word the platform had from the sandbox, and the first computer's copy
 * starts without that word only while it is younger than SECOND_CONFIRMED_MS (daemon standby/second.ts): between the two, a
 * computer that comes back without a network never starts a sandbox that runs elsewhere by now. */
export const SECOND_LEASE_MS = 10 * 60_000;
export const SECOND_CONFIRMED_MS = 8 * 60_000;

// A takeover that happened, as the sandbox's owner sees it: where it ran, where it runs, and how old the backup was.
export const TakenOverSchema = z.object({
    from: z.string().optional(),
    host: z.string(),
    at: z.string(),
    backupAt: z.string().optional(),
});
export type TakenOver = z.infer<typeof TakenOverSchema>;

// As the sandbox's owner sees it.
export const SecondHostSchema = z.object({
    host: z.string(),
    os: z.string().optional(),
    heardAt: z.string(),
    // Whether it was heard lately enough to take over now.
    here: z.boolean(),
    backupAt: z.string().optional(),
    problem: z.string().optional(),
    // Set from its owner's press until that computer has it; then while it restores the sandbox to run it; and why the last
    // try did not.
    askedAt: z.string().optional(),
    takingSince: z.string().optional(),
    failed: z.string().optional(),
});
export type SecondHost = z.infer<typeof SecondHostSchema>;
