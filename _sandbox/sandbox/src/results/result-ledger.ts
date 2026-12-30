import { join } from "node:path";
import { z } from "zod";
import { ConversationResultSchema, type SkillTrial, SkillTrialReadingSchema } from "@intentic/sandbox-contract/schemas/results";
import { DAY_MS } from "../system/chore-clock.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";

/* WHAT EACH CONVERSATION A PERSON STARTED GOT THEM, AND WHICH SKILLS IT HAD FOR IT (historyRoot/conversation-results.json,
   2026-12-30). A skill's worth is what its conversations' people got, so this keeps the two things that says: the skills a
   conversation loaded, its subagents' among them, and how it turned out, judged only while a test
   counts it, once it has gone quiet (judge-chore.ts).
   For a skill under test it also keeps which half the conversation fell in, written the moment it first reached for the
   skill (skill-trials.ts), before anybody could know how it would end.

   Keyed by the conversation a person started, never a subagent's: that is where a result is had. Every such conversation
   is kept, those that loaded nothing too, since what one skill's conversations are set beside is all of them. */

const TrialReachSchema = z.object({
    // Epoch ms the conversation first reached for the skill while it was under test.
    at: z.number(),
    // Told it was held out, rather than given it.
    held: z.boolean(),
});
export type TrialReach = z.infer<typeof TrialReachSchema>;

const JudgedSchema = z.object({
    // Epoch ms it was judged: an answer after this is judged again.
    at: z.number(),
    result: ConversationResultSchema,
    corrections: z.number().int().nonnegative(),
    why: z.string(),
});
export type Judged = z.infer<typeof JudgedSchema>;

const ResultRowSchema = z.object({
    // Epoch ms the first turn seen of it settled.
    at: z.number(),
    skills: z.array(z.string()),
    // By trialKey.
    trials: z.record(z.string(), TrialReachSchema).optional(),
    judged: JudgedSchema.optional(),
});
export type ResultRow = z.infer<typeof ResultRowSchema>;

const ResultLedgerSchema = z.object({
    conversations: z.record(z.string(), ResultRowSchema),
    // What each test that ended said, by trialKey, kept as it stood: later judgements never move an answer already given.
    ended: z.record(z.string(), SkillTrialReadingSchema),
});
export type ResultLedger = z.infer<typeof ResultLedgerSchema>;

export const resultLedgerDocument = defineDocument({
    root: "history",
    path: "conversation-results.json",
    // Goes with the conversations it speaks of, and a test half done would otherwise start over on the other machine.
    portability: "carry",
    schema: ResultLedgerSchema,
});

// A quarter of a year of everybody's conversations, about a megabyte here (38 a day); the ones a test counts stay a year,
// since a skill reached for twice a week needs that long.
const KEPT_MS = 90 * DAY_MS;
const TRIAL_KEPT_MS = 365 * DAY_MS;

/** One test of one skill: a test started again is another. */
export const trialKey = ({ skill, since }: SkillTrial): string => `${skill}@${since}`;

const ledgerFile = (historyRoot: string) =>
    openDocument(resultLedgerDocument, join(historyRoot, resultLedgerDocument.path), { fallback: (): ResultLedger => ({ conversations: {}, ended: {} }) });

export const readResultLedger = async (historyRoot: string): Promise<ResultLedger> =>
    historyRoot === "" ? { conversations: {}, ended: {} } : ledgerFile(historyRoot).read();

const pruned = (conversations: ResultLedger["conversations"], now: number): ResultLedger["conversations"] =>
    Object.fromEntries(Object.entries(conversations).filter(([, row]) => row.at > now - (row.trials === undefined ? KEPT_MS : TRIAL_KEPT_MS)));

const change = async (historyRoot: string, id: string, now: number, to: (row: ResultRow) => ResultRow): Promise<void> => {
    await ledgerFile(historyRoot).update((ledger) => {
        const row = ledger.conversations[id];
        return { ...ledger, conversations: { ...(row === undefined ? pruned(ledger.conversations, now) : ledger.conversations), [id]: to(row ?? { at: now, skills: [] }) } };
    });
};

/** A turn of the conversation settled, having loaded these. Most turns load nothing new and write nothing. */
export const recordSkillsHad = async (historyRoot: string, id: string, skills: readonly string[], now: number = Date.now()): Promise<void> => {
    if (historyRoot === "") {
        return;
    }
    const known = (await readResultLedger(historyRoot)).conversations[id];
    if (known !== undefined && skills.every((skill) => known.skills.includes(skill))) {
        return;
    }
    await change(historyRoot, id, now, (row) => ({ ...row, skills: [...new Set([...row.skills, ...skills])] }));
};

/** Files which half a conversation fell in, unless an earlier reach already did; answers the one that stands. */
export const recordReach = async (historyRoot: string, id: string, trial: SkillTrial, held: boolean, now: number = Date.now()): Promise<TrialReach> => {
    const key = trialKey(trial);
    let stands: TrialReach = { at: now, held };
    await change(historyRoot, id, now, (row) => {
        stands = row.trials?.[key] ?? stands;
        return { ...row, trials: { ...row.trials, [key]: stands } };
    });
    return stands;
};

export const recordJudged = async (historyRoot: string, id: string, judged: Judged): Promise<void> =>
    change(historyRoot, id, judged.at, (row) => ({ ...row, judged }));

export const recordEnded = async (historyRoot: string, trial: SkillTrial, reading: ResultLedger["ended"][string]): Promise<void> => {
    await ledgerFile(historyRoot).update((ledger) => ({ ...ledger, ended: { ...ledger.ended, [trialKey(trial)]: reading } }));
};
