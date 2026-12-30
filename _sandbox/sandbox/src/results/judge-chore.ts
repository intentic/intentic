import { mapPool } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { SkillTrial, SkillTrialReading } from "@intentic/sandbox-contract/schemas/results";
import type { Services } from "../composition.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import { type Chore, DAY_MS, HOUR_MS } from "../system/chore-clock.js";
import { dossierOf } from "./dossier.js";
import { type JudgedWork, judgePrompt } from "./judge.js";
import { typedByPerson, workOf } from "./persons-work.js";
import { readResultLedger, recordEnded, recordJudged, type ResultRow, trialKey } from "./result-ledger.js";
import { trialReading } from "./result-tally.js";

/* EVERY HOUR, THE CONVERSATIONS A RUNNING TEST COUNTS ARE JUDGED ONCE THEY WENT QUIET, and a test that just got its answer
   says so.

   ONLY WHAT A RUNNING TEST COUNTS, so judging costs what a test costs and nothing between tests (the owner, 2026-12-30: no
   "continuous token burning tax"). Judging everything a person started would be 50 readings a day here, 4,700 tokens each,
   for as long as the sandbox lives; a test ends at TRIAL_SIDE told on each side, some 1.4 million tokens in all, and one
   conversation in several tests is read once for all of them. No test starts, or starts again, but by a person.

   Quiet is two days without an answer: of the owner's messages into a conversation here, 99.8% came within two days of its
   last reply, and a complaint made elsewhere the next morning is inside them too (2026-12-30, 955 conversations). One
   somebody comes back to later is judged again after that. */

const QUIET_MS = 2 * DAY_MS;
// Judged at most this many an hour, a few at a time: a day of conversations takes two passes, and a sandbox that slept
// through a week catches up in a few hours rather than at once.
const PER_PASS = 20;
const AT_ONCE = 3;
// A reading that failed waits this long: one the model never answers would otherwise be paid for every hour.
const RETRY_MS = DAY_MS;
// What they opened after it, as the judge is shown it: enough of each to tell it is about the same work.
const LATER_MAX = 70;
const OPENING_CHARS = 260;

export type JudgeDeps = Pick<Services, "activity" | "agents" | "config" | "conversations" | "logger" | "sandboxSettings" | "transcripts"> & {
    /** Puts one conversation to the judging job's model (bootstrap/judge-wiring.ts); undefined while the job is on none, which leaves it for
     *  the pass after somebody puts it on one. */
    readonly ask: (conversationId: string, prompt: string) => Promise<JudgedWork | undefined>;
};

const lastAnswered = (entry: Pick<PersistedAgent, "answeredAt" | "updatedAt">): number => entry.answeredAt ?? entry.updatedAt;

const due = (deps: JudgeDeps, id: string, row: ResultRow, now: number): PersistedAgent | undefined => {
    const entry = deps.agents.entry(id);
    if (entry === undefined || workOf(entry) === undefined || now - lastAnswered(entry) < QUIET_MS || deps.conversations.state(id)?.phase.kind === "running") {
        return undefined;
    }
    return row.judged === undefined || lastAnswered(entry) > row.judged.at ? entry : undefined;
};

// How a conversation opened, in one line; "" where no person's words did. One read per conversation and pass.
const openingsOf = (deps: JudgeDeps): ((entry: PersistedAgent) => Promise<string>) => {
    const read = new Map<string, Promise<string>>();
    return (entry) => {
        const held =
            read.get(entry.id) ??
            deps.transcripts
                .page(entry, { before: 1 })
                .then(({ rows }) => (rows.find(typedByPerson)?.text ?? "").replaceAll(/\s+/gu, " ").trim().slice(0, OPENING_CHARS))
                .catch(() => "");
        read.set(entry.id, held);
        return held;
    };
};

// What the same person opened from the start of this work until two days past its end.
const openedAfter = (deps: JudgeDeps, entry: PersistedAgent): PersistedAgent[] => {
    const who = workOf(entry)?.email.toLowerCase();
    return deps.agents
        .list()
        .flatMap(({ id }) => deps.agents.entry(id) ?? [])
        .filter((other) => other.id !== entry.id && other.createdAt > entry.createdAt && other.createdAt < lastAnswered(entry) + QUIET_MS && workOf(other)?.email.toLowerCase() === who)
        .toSorted((a, b) => a.createdAt - b.createdAt)
        .slice(-LATER_MAX);
};

const judge = async (deps: JudgeDeps, entry: PersistedAgent, skills: readonly string[], openingOf: (entry: PersistedAgent) => Promise<string>): Promise<boolean> => {
    const { historyRoot } = deps.config;
    const at = Date.now();
    const work = dossierOf(await deps.transcripts.rows(entry), skills);
    if (work === undefined) {
        await recordJudged(historyRoot, entry.id, { at, result: "unclear", corrections: 0, why: "" });
        return true;
    }
    const later = (await Promise.all(openedAfter(deps, entry).map(openingOf))).filter((opening) => opening !== "");
    const answer = await deps.ask(entry.id, judgePrompt(work, later));
    if (answer === undefined) {
        return false;
    }
    await recordJudged(historyRoot, entry.id, { at, ...answer });
    return true;
};

const saidOf = ({ skill }: SkillTrial, reading: SkillTrialReading): string => {
    const share = ({ right, judged }: SkillTrialReading["with"]): string => `${Math.round((right / judged) * 100)}%`;
    const found = { helps: "helps", hurts: "makes the work worse", same: "makes no difference that could be measured", running: "" }[reading.outcome];
    return `The test of the ${skill} skill is over: it ${found}. Conversations with it came out right the first time in ${share(reading.with)} of ${reading.with.judged}, the ones without in ${share(reading.without)} of ${reading.without.judged}.`;
};

// The tests whose two halves are full now: the answer is written down as it stands, and said once.
const settleTrials = async (deps: JudgeDeps): Promise<void> => {
    const { historyRoot } = deps.config;
    const [{ skillTrials }, ledger] = await Promise.all([deps.sandboxSettings.get(), readResultLedger(historyRoot)]);
    for (const trial of skillTrials) {
        const reading = trialReading(ledger, trial);
        if (reading.outcome !== "running" && ledger.ended[trialKey(trial)] === undefined) {
            await recordEnded(historyRoot, trial, reading);
            await deps.activity.append({ direction: "system", type: "skills.trial_ended", content: saidOf(trial, reading), extra: { skill: trial.skill, outcome: reading.outcome } });
        }
    }
};

/** Judges what went quiet in a running test; answers how many it did. `failedAt` is when a reading of each last failed, kept by
 *  the caller from pass to pass. */
export const judgeQuietConversations = async (deps: JudgeDeps, failedAt: Map<string, number>, now: number = Date.now()): Promise<number> => {
    const [{ skillTrials }, ledger] = await Promise.all([deps.sandboxSettings.get(), readResultLedger(deps.config.historyRoot)]);
    const running = skillTrials.filter((trial) => trialReading(ledger, trial).outcome === "running").map(trialKey);
    const quiet = Object.entries(ledger.conversations)
        .filter(([id, { trials }]) => running.some((key) => trials?.[key] !== undefined) && now - (failedAt.get(id) ?? 0) >= RETRY_MS)
        .flatMap(([id, row]) => {
            const entry = due(deps, id, row, now);
            return entry === undefined ? [] : [{ entry, skills: Object.keys(row.trials ?? {}).map((key) => key.slice(0, key.indexOf("@"))) }];
        })
        .toSorted((a, b) => lastAnswered(a.entry) - lastAnswered(b.entry))
        .slice(0, PER_PASS);
    const openingOf = openingsOf(deps);
    let judged = 0;
    await mapPool(quiet, AT_ONCE, async ({ entry, skills }) => {
        try {
            judged += (await judge(deps, entry, skills, openingOf)) ? 1 : 0;
            failedAt.delete(entry.id);
        } catch (error) {
            failedAt.set(entry.id, now);
            deps.logger.warn({ conversationId: entry.id, err: errorMessage(error) }, "results: a conversation was not judged; it is tried again in a day");
        }
    });
    await settleTrials(deps);
    return judged;
};

export const judgeChore = (deps: JudgeDeps): Chore => {
    const failedAt = new Map<string, number>();
    return { name: "conversation-results", everyMs: HOUR_MS, run: async () => void (await judgeQuietConversations(deps, failedAt)) };
};
