import { z } from "zod";

/* WHAT WENT WRONG IN A SANDBOX (`POST /sandbox/troubles`, 2027-01-01). A sandbox whose owner leaves `problemReports` on
   tells its platform, within a minute, of each turn of a person's that failed, each land that broke and each time its own
   daemon died (the daemon's problem-reports/). The platform keeps them with the account (api people/troubles.ts), so a
   problem one person had reaches the people who run it without that person writing in.

   A REPORT HOLDS NOTHING A PERSON WROTE: a code out of Intentic's own tables, the provider and the runtime by the names
   Intentic gives them (`other` for one its owner added), and for a failure nothing coded its message with every word that
   is not on a fixed list starred out (sandbox-contract policy/failure-words.ts). No path, no title, no conversation.

   ONE ROW PER PROBLEM, SENT WHOLE EACH TIME. The same problem again moves its count and its last moment, so a report sent
   twice, or after an outage, says nothing twice. The kinds and codes are slugs rather than the sets themselves, so a
   sandbox newer than its platform is still heard. */

const SlugSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u);
const MomentSchema = z.number().int().positive().max(8_640_000_000_000_000);

// The kinds a sandbox of this build reports: a person's turn that ended in a failure, a land that broke rather than being
// refused, the daemon dying.
export const TROUBLE_KINDS = ["turn", "land", "crash"] as const;
export type TroubleKind = (typeof TROUBLE_KINDS)[number];
// The code of a failure nothing coded: told apart by its words.
export const UNCODED = "uncoded";

export const SandboxTroubleSchema = z.object({
    // The sandbox's own id for the problem, minted when it first happened.
    id: z.string().regex(/^[a-zA-Z0-9-]{8,64}$/u),
    kind: SlugSchema,
    code: SlugSchema,
    words: z
        .string()
        .regex(/^[a-zA-Z0-9_'* ]+$/u)
        .max(200)
        .optional(),
    // The daemon's build when it last happened.
    version: z.string().max(64),
    provider: SlugSchema.optional(),
    runtime: SlugSchema.optional(),
    count: z.number().int().positive().max(1_000_000),
    firstAt: MomentSchema,
    lastAt: MomentSchema,
    // When a turn of a person's next finished well: they got past it. Absent while nobody has.
    pastAt: MomentSchema.optional(),
});
export type SandboxTrouble = z.infer<typeof SandboxTroubleSchema>;

// The most one report carries, which is also the most a sandbox holds unsent.
export const TROUBLES_MAX = 50;
export const SandboxTroublesSchema = z.object({ troubles: z.array(SandboxTroubleSchema).min(1).max(TROUBLES_MAX) });
