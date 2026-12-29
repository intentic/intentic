import type { Log } from "@intentic/local-agent";
import { z } from "zod";
import { type IcRun, lastLine, newRoundState, type RoundState, type Rounds, runRound, startRounds, ticksToSkip } from "./ic-rounds.js";
import { jsonLines } from "../tools/json-lines.js";
import { readSwaps } from "./ic-swaps.js";
import type { LinkView } from "./keeper.js";
import { pairingSlugs } from "../../sync/config.js";
import type { SwapRecord } from "./swap-records.js";
import { runIc } from "../tools/ic-run.js";
import { icInFlight } from "../tools/sandboxes.js";

// THE PROBATION WATCH: `ic sandbox watch` finishes or undoes a swap that was interrupted (the agent restarted, the
// machine rebooted between parking the old container and starting the new one) and judges a new version on probation,
// going back to the previous one by itself when the new one keeps crashing. ic decides all of it; this keeps the clock.
// Every minute it asks about the sandboxes whose record says a swap is in flight or on probation and may need it (`rests`
// says which do not); once, shortly after start (a reboot mid-swap leaves exactly that), and every ten minutes regardless,
// it asks about every sandbox.

// A swap's outcome matters within minutes: the sandbox is down until the watch acts.
const WATCH_EVERY_MS = 60_000;
// Soon after start, when an interrupted swap is most likely waiting, but after the machine's docker has come up.
const SWEEP_FIRST_MS = 30_000;
const SWEEP_EVERY_MS = 10 * 60_000;

const watchArgs = (slug?: string): string[] => ["sandbox", "watch", ...(slug === undefined ? [] : [slug]), "--json"];

// What the last look at a sandbox found: when it began, and whether it held nothing against the new version.
interface Look {
    readonly at: number;
    readonly clean: boolean;
}

/* (2026-12-29) A LOOK EVERY MINUTE IS FOR A NEW VERSION THAT MAY STILL FAIL. One look is a dozen `docker` programs, a
   probation lasts a day and releases come daily, so a computer with one sandbox ran 780 of them an hour for as long as it
   was up, asleep or not. A sandbox on probation rests until the ten-minute sweep in two cases. It is stopped: nothing runs
   that could be judged. Or ic calls its new version settled, the last look was clean, and this agent's own link to it has
   been open since before that look: a daemon that crashed, hung or restarted would have dropped the link. A link that
   drops, or that opened after the last look, has the sandbox looked at every minute again until a look is clean. A cutover
   never rests. An ic that does not say `settled` keeps the old pace. */
const rests = (record: SwapRecord, last: Look | undefined, openSince: number | undefined): boolean =>
    record.phase === "probation" &&
    (record.stopped === true || (record.settled === true && last?.clean === true && openSince !== undefined && openSince <= last.at));

// The sandboxes this minute's watch asks about: each whose record names a phase, except one that rests, and one a flow of
// this process is touching, which is that flow's to finish. `openSince` is since when this agent's link to a sandbox has
// been open without a break, undefined while it is not.
export const watchTargets = (
    records: readonly SwapRecord[],
    busy: ReadonlySet<string>,
    looks: ReadonlyMap<string, Look> = new Map(),
    openSince: (slug: string) => number | undefined = () => undefined,
): string[] =>
    records
        .filter((record) => record.phase !== undefined && !busy.has(record.slug) && !rests(record, looks.get(record.slug), openSince(record.slug)))
        .map((record) => record.slug);

// One line of `ic sandbox watch --json`. `action` is ic's word (none, watching, restored, rolled-back, kept, busy), read
// as a string so one a newer ic adds is still reported.
const WatchAnswerSchema = z.object({ slug: z.string(), action: z.string(), reason: z.string().optional() });
type WatchAnswer = z.infer<typeof WatchAnswerSchema>;

const watchAnswers = (output: string): WatchAnswer[] => jsonLines(output, WatchAnswerSchema);

// The two answers that describe a standing state rather than something the watch did: said when they begin, not every
// minute they last.
const STANDING = new Set(["watching", "busy"]);

// What is worth a line: everything but "none", a standing answer only when it is news for that sandbox. `last` is the
// previous answer per slug, updated here.
export const watchNews = (answers: readonly WatchAnswer[], last: Map<string, string>): string[] =>
    answers.flatMap((answer) => {
        const before = last.get(answer.slug);
        last.set(answer.slug, answer.action);
        if (answer.action === "none" || (STANDING.has(answer.action) && before === answer.action)) {
            return [];
        }
        return [`probation watch ${answer.slug}: ${answer.action}${answer.reason === undefined ? "" : ` — ${answer.reason}`}`];
    });

// The sweep over every sandbox, when it is due and nothing of this process holds a sandbox (ic would wait for that
// flow's lock and hold the minute's watch with it). Pure, so the cadence is asserted without a clock.
const sweepDue = (dueAt: number, now: number, busy: ReadonlySet<string>): boolean => now >= dueAt && busy.size === 0;

interface WatchState {
    readonly slugs: RoundState;
    readonly last: Map<string, string>;
    readonly looks: Map<string, Look>;
    sweepDueAt: number;
    // Sweeps failed in a row: each one waits longer for the next, as a failing slug does (an ic without `watch` would
    // otherwise say so every ten minutes for good).
    sweepFailures: number;
}

// What a run of ic said, as lines worth logging, with each sandbox it looked at remembered (`rests`).
const heard = (state: WatchState, run: IcRun, at: number): string[] => {
    const answers = watchAnswers(run.output);
    for (const { slug, action, reason } of answers) {
        state.looks.set(slug, { at, clean: action === "watching" && reason === undefined });
    }
    return watchNews(answers, state.last);
};

// One minute's watch.
export const runWatchRound = async (
    state: WatchState,
    records: readonly SwapRecord[],
    watch: (slug: string | undefined) => Promise<IcRun>,
    log: Log,
    { now, busy = icInFlight, openSince }: { readonly now: number; readonly busy?: ReadonlySet<string>; readonly openSince?: (slug: string) => number | undefined },
): Promise<void> => {
    if (sweepDue(state.sweepDueAt, now, busy)) {
        const run = await watch(undefined);
        state.sweepFailures = run.code === 0 ? 0 : state.sweepFailures + 1;
        state.sweepDueAt = now + SWEEP_EVERY_MS * (1 + ticksToSkip(state.sweepFailures));
        if (run.code !== 0) {
            log(
                `probation watch: the sweep over every sandbox failed (attempt ${state.sweepFailures}, next in ${(SWEEP_EVERY_MS * (1 + ticksToSkip(state.sweepFailures))) / 60_000} minutes) — ${lastLine(run.output) ?? "no output"}`,
            );
        }
        for (const line of heard(state, run, now)) {
            log(line);
        }
        return;
    }
    const said = (_slug: string, run: IcRun): string | undefined => {
        const lines = heard(state, run, now);
        return lines.length === 0 ? undefined : lines.join("\n");
    };
    await runRound(state.slugs, watchTargets(records, busy, state.looks, openSince), { name: "probation watch", run: watch, said }, log, busy);
};

export const newWatchState = (now: number): WatchState => ({ slugs: newRoundState(), last: new Map(), looks: new Map(), sweepDueAt: now + SWEEP_FIRST_MS, sweepFailures: 0 });

// Since when the link to the sandbox known under this slug has been open, when one of these is. Pure.
export const linkOpenSince = (links: readonly LinkView[], slug: string): number | undefined =>
    links.find(({ url, reading }) => reading.state === "open" && pairingSlugs(url).includes(slug))?.reading.openSince;

// Every minute, the first one half a minute after start so the first sweep lands then.
export const startProbationWatch = (log: Log, links: () => readonly LinkView[]): Rounds => {
    const state = newWatchState(Date.now());
    return startRounds(
        "probation watch",
        log,
        SWEEP_FIRST_MS,
        () => WATCH_EVERY_MS,
        async () =>
            await runWatchRound(
                state,
                await readSwaps(),
                async (slug) => await runIc(watchArgs(slug), () => undefined),
                log,
                { now: Date.now(), openSince: (slug) => linkOpenSince(links(), slug) },
            ),
    );
};
