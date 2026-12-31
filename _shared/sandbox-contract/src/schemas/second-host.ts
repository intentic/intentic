import { z } from "zod";

/* THE COMPUTER THAT WOULD TAKE THIS SANDBOX OVER (2026-12-31), named by its owner while all is well. The daemon carries three
 * steps between the two computers' agents, each one `ic sandbox second` run there (_hosts/ic sandbox/second/): the second
 * makes a key (`key`), the first seals to it what a restore there needs, the backups' key among it (`give`), and the
 * second opens that, looks whether it can read the backups, and from then on asks the platform whether to take over
 * (`take`). What is sealed passes through here unread. */

// A step as an agent is asked for it, and the fields it carries.
export const SecondStepSchema = z.strictObject({
    step: z.enum(["key", "give", "take"]),
    // `give`: the second computer's public key, as its `key` step said it.
    peer: z.string().min(1).max(4_000).optional(),
    // `take`: what the first computer sealed.
    sealed: z.string().min(1).max(60_000).optional(),
    // `take`: where the backups are as that computer spells it, for a folder it reaches under another path.
    place: z.string().min(1).max(4_096).optional(),
});
export type SecondStep = z.infer<typeof SecondStepSchema>;

// What `ic` says of each step, its last line. Read leniently: a newer ic's extra field must not fail an older reader.
export const SecondKeySchema = z.object({ slug: z.string(), key: z.string() });
export const SecondGivenSchema = z.object({ slug: z.string(), sealed: z.string(), place: z.string() });
export const SecondTakenSchema = z.object({
    slug: z.string(),
    host: z.string(),
    // Epoch ms of the newest backup it can restore, and why there is none it can.
    backupAt: z.number().optional(),
    problem: z.string().optional(),
});

// `secondHost.name`: `to` is the computer's connection, as the Devices list keys it.
export const NameSecondHostSchema = z.strictObject({ to: z.string().min(1), place: z.string().min(1).max(4_096).optional() });
export type NameSecondHost = z.infer<typeof NameSecondHostSchema>;

export const NamedSecondHostSchema = z.discriminatedUnion("ok", [
    // `problem`: named, but it cannot restore a backup as things stand; `place` is where the first computer keeps them.
    z.object({ ok: z.literal(true), host: z.string(), place: z.string(), backupAt: z.number().optional(), problem: z.string().optional() }),
    // Nothing was changed, and why, in the words of whichever computer refused.
    z.object({ ok: z.literal(false), message: z.string() }),
]);
export type NamedSecondHost = z.infer<typeof NamedSecondHostSchema>;
