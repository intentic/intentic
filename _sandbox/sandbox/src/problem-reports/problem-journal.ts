import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type SandboxTrouble, SandboxTroubleSchema, TROUBLES_MAX } from "@intentic/api-contract/ingress";
import { z } from "zod";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";

/* WHAT WENT WRONG HERE, FOR THE PLATFORM (historyRoot/problem-reports.json, 2027-01-01). One row per problem rather than
   per failure: the same one again moves its count and its last moment. Kept on disk because the moment something breaks is
   often the moment nothing can be sent. A row holds exactly what a report may say (api-contract trouble-schemas.ts), so
   nothing a person wrote is ever written here either, and `sent` is whether the platform has it as it stands. */

const DAY_MS = 24 * 3_600_000;
// A problem not seen for this long is a new one when it comes back.
const KEPT_MS = 30 * DAY_MS;

const HeldSchema = SandboxTroubleSchema.extend({ sent: z.boolean() });
type Held = z.infer<typeof HeldSchema>;
const JournalSchema = z.object({ troubles: z.array(HeldSchema).default([]) });

export const problemReportsDocument = defineDocument({
    root: "history",
    path: "problem-reports.json",
    // What went wrong on this machine, told to the platform under this sandbox's own name.
    portability: "derived",
    schema: JournalSchema,
});

const journalFile = (historyRoot: string) =>
    openDocument(problemReportsDocument, join(historyRoot, problemReportsDocument.path), { fallback: (): z.infer<typeof JournalSchema> => ({ troubles: [] }) });

export type Problem = Pick<SandboxTrouble, "kind" | "code" | "words" | "version" | "provider" | "runtime">;

const sameProblem = (held: Held, problem: Problem): boolean => held.kind === problem.kind && held.code === problem.code && held.words === problem.words;

/** Writes a problem down, as one more of the same when it is held already. Nobody has got past it now. */
export const noteProblem = async (historyRoot: string, problem: Problem, now: number): Promise<void> => {
    await journalFile(historyRoot).update(({ troubles }) => {
        const kept = troubles.filter((held) => now - held.lastAt < KEPT_MS);
        const before = kept.find((held) => sameProblem(held, problem));
        const row: Held = { ...problem, id: before?.id ?? randomUUID(), count: (before?.count ?? 0) + 1, firstAt: before?.firstAt ?? now, lastAt: now, sent: false };
        // The oldest go first, so the newest is never what a full journal drops.
        return { troubles: [...kept.filter((held) => held !== before), row].slice(-TROUBLES_MAX) };
    });
};

/** A turn of a person's finished well: whatever stood before it, they got past. Answers whether anything did. */
export const notePast = async (historyRoot: string, now: number): Promise<boolean> => {
    let stood = false;
    await journalFile(historyRoot).update((journal) => {
        stood = journal.troubles.some((held) => held.pastAt === undefined);
        return stood ? { troubles: journal.troubles.map((held) => (held.pastAt === undefined ? { ...held, pastAt: now, sent: false } : held)) } : journal;
    });
    return stood;
};

/** What the platform has not taken yet, oldest first. */
export const unsentProblems = async (historyRoot: string): Promise<SandboxTrouble[]> =>
    (await journalFile(historyRoot).read()).troubles.filter((held) => !held.sent).map(({ sent: _sent, ...trouble }) => trouble);

const asSent = (held: Held, taken: readonly SandboxTrouble[]): boolean =>
    taken.some((trouble) => trouble.id === held.id && trouble.count === held.count && trouble.lastAt === held.lastAt && trouble.pastAt === held.pastAt);

/** Marks what the platform took. One that moved while it was being sent is still owed. */
export const markSent = async (historyRoot: string, taken: readonly SandboxTrouble[]): Promise<void> => {
    await journalFile(historyRoot).update(({ troubles }) => ({ troubles: troubles.map((held) => (asSent(held, taken) ? { ...held, sent: true } : held)) }));
};

/** Forgets everything held: what was written down while reports were on is not sent once they are off. */
export const forgetProblems = async (historyRoot: string): Promise<void> => {
    await journalFile(historyRoot).update((journal) => (journal.troubles.length === 0 ? journal : { troubles: [] }));
};
