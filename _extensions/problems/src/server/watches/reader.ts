import { errorMessage } from "@intentic/base/errors";
import type { ExtensionServerApi } from "@intentic/extension-api";
import { owedOf, stepLeft } from "../../owed.js";
import type { Watch } from "../../wire.js";
import { noted, STEP_MOVED } from "../attempts.js";
import type { ProblemsDaemon } from "../daemon.js";
import type { Reader } from "../reader.js";
import { briefOf, PRODUCTION_FIX, problemOf } from "./brief.js";
import type { Declarations } from "./declared.js";
import { earlierOn, findingsOf } from "./findings.js";
import { after, type Open, PROBLEM_PREFIX, type State, type StateDocument } from "./state.js";
import { readDue, type Source, sourcesOf, watchesOf } from "./watches.js";

/* WHAT RUNS AS A PLACE PROBLEMS ARE READ FROM: a round a minute over the checks the repositories declare and the problem
   feeds connected. After a round that moved something the sandbox is told, and starts an agent at once on what is critical while
   the owner keeps this job on the model ladder. */

const ROUND_MS = 60_000;
const FIRST_MS = 5_000;

export interface WatchDeps {
    readonly daemon: Pick<ProblemsDaemon, "feeds" | "roster">;
    readonly problems: ExtensionServerApi["problems"];
    readonly state: StateDocument;
    readonly declarations: Declarations;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

export interface WatchReader extends Reader {
    // Every check and feed, and how it stands.
    readonly watches: () => Promise<readonly Watch[]>;
}

export const createWatchReader = ({ daemon, problems, state, declarations, now, log }: WatchDeps): WatchReader => {
    let failed: string | undefined;
    let begun = false;
    let sources: readonly Source[] = [];
    let running: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const openOne = async (id: string): Promise<{ readonly held: State; readonly open: Open }> => {
        const held = await state.read();
        const open = held.open.find((each) => each.id === id);
        if (open === undefined) {
            throw new Error(`that problem is no longer open`);
        }
        return { held, open };
    };

    const desk = problems.source({
        job: PRODUCTION_FIX,
        owed: async () => {
            const held = await state.read();
            const unowned = new Set(findingsOf(held, await daemon.roster()).flatMap((finding) => (finding.severity === `critical` && owedOf(finding, now()) === `unowned` ? [finding.id] : [])));
            return held.open
                .filter(({ id }) => unowned.has(id))
                // What runs is down: this one does not wait for the night.
                .map((open) => ({ id: open.id, since: open.since, title: open.title, url: open.url, urgent: true, problem: async () => problemOf(open, { earlier: earlierOn(held, open) }) }));
        },
    });

    const round = async (all: boolean): Promise<void> => {
        sources = sourcesOf(await declarations.read(), await daemon.feeds(), declarations.lastCommit);
        const held = await state.read();
        const readings = await readDue(sources, held, now(), all);
        const live = new Set(sources.map(({ watched }) => watched.key));
        const before = new Set(held.open.map(({ id }) => id));
        const { open } = await state.update((current) => after(current, readings, live, now()));
        if (!begun || open.some(({ id }) => !before.has(id))) {
            desk.owedChanged();
        }
        begun = true;
    };

    const again = (delay: number): void => {
        if (stopped) {
            return;
        }
        // allow(product-polling): the point of a check is to notice what tells nobody; each is one small GET.
        timer = setTimeout(() => void run(false), delay);
    };
    const run = async (all: boolean): Promise<void> => {
        if (running !== undefined) {
            await running;
            return all ? run(true) : undefined;
        }
        clearTimeout(timer);
        running = round(all)
            .then(() => {
                failed = undefined;
            })
            .catch((error: Error) => {
                failed = errorMessage(error);
                log(`a round of checks failed: ${failed}`);
            })
            .finally(() => {
                running = undefined;
                again(ROUND_MS);
            });
        return running;
    };

    const findings: Reader["findings"] = async (roster) => findingsOf(await state.read(), roster);

    return {
        findings,
        finding: async (id, roster) => (await findings(roster)).find((finding) => finding.id === id),
        watches: async () => watchesOf(sources, await state.read()),
        brief: async ({ id }) => {
            const { held, open } = await openOne(id);
            return briefOf(open, { earlier: earlierOn(held, open) });
        },
        fix: async (finding, { step, ...press }, caller) => {
            // The yes is to the words the owner read, never to whatever stands there by now.
            if (step !== undefined && stepLeft(finding) !== step) {
                return { kind: `refused`, reason: STEP_MOVED };
            }
            const { held, open } = await openOne(finding.id);
            return desk.start(problemOf(open, { earlier: earlierOn(held, open), step }), { as: caller, ...press });
        },
        press: async ({ id }, press) => {
            await state.update((current) => {
                const rest = current.hidden.filter((each) => each !== id);
                return { ...current, hidden: press === `hide` ? [...rest, id] : rest };
            });
            desk.owedChanged();
        },
        refresh: () => run(true),
        settled: async (ended) => {
            if (ended.conversationId.startsWith(PROBLEM_PREFIX)) {
                await state.update((current) => noted(current, ended, now()));
            }
        },
        start: () => again(FIRST_MS),
        stop: () => {
            stopped = true;
            clearTimeout(timer);
            desk.dispose();
        },
        health: () => (failed === undefined ? { state: begun ? `ok` : `starting` } : { state: `degraded`, detail: failed }),
    };
};
