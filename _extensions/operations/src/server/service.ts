import { errorMessage } from "@intentic/base/errors";
import type { ExtensionCaller, ExtensionHealth, ExtensionServerApi, ProblemAttempt, RunSettled } from "@intentic/extension-api";
import { latestFixAttempt } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { fixCameTo, fixClosingOf } from "@intentic/sandbox-contract/state/fix-closing";
import { fixStance } from "@intentic/sandbox-contract/state/fix-stance";
import { CLEARS_WITHIN_MS, stepLeft } from "../owed.js";
import type { FixRequest, Problem, Snapshot } from "../wire.js";
import { briefOf, type Earlier, OPERATIONS_FIX, problemOf, titleOf } from "./brief.js";
import type { OperationsDaemon } from "./daemon.js";
import type { Declarations } from "./declared.js";
import { after, beforeOf, closingsOn, type Open, PROBLEM_PREFIX, type State, type StateDocument } from "./state.js";
import { readDue, type Source, sourcesOf, watchesOf } from "./watches.js";

/* THE BACKEND'S ONE SERVICE: a round of reading a minute, the snapshot the view, the badge and the agent's tools read, and
   the presses. After a round that moved something the sandbox is told, and starts an agent on what is urgent while the
   owner keeps this job on the model ladder. */

const ROUND_MS = 60_000;
const FIRST_MS = 5_000;

export interface ServiceDeps {
    readonly daemon: OperationsDaemon;
    readonly problems: ExtensionServerApi["problems"];
    readonly state: StateDocument;
    readonly declarations: Declarations;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

export interface Service {
    readonly snapshot: () => Promise<Snapshot>;
    // A round now, reading everything, answered when it ends.
    readonly refresh: () => Promise<void>;
    readonly fix: (id: string, request: FixRequest, caller: ExtensionCaller | undefined) => Promise<ProblemAttempt | undefined>;
    readonly brief: (id: string) => Promise<string | undefined>;
    // Out of sight until it happens again, or back in it. False when it is no longer open.
    readonly hide: (id: string, hidden: boolean) => Promise<boolean>;
    readonly settled: (run: RunSettled) => Promise<void>;
    readonly start: () => void;
    readonly stop: () => void;
    readonly health: () => ExtensionHealth;
}

const SEVERITY_ORDER = { danger: 0, warning: 1 } as const;

const agentOf = (problem: Open, roster: readonly AgentSummary[], state: State): Problem["agent"] => {
    const agent = latestFixAttempt(problem.id, roster)?.agent;
    if (agent === undefined) {
        return undefined;
    }
    const { kind, label, hint, said, failure, files } = fixStance(agent);
    return {
        conversationId: agent.id,
        stance: kind,
        label,
        hint,
        said,
        failure,
        files,
        ...fixCameTo(state.closings[agent.id], agent.updatedAt, CLEARS_WITHIN_MS),
        landedAt: kind === `landed` ? agent.updatedAt : undefined,
    };
};

// The step it was left with the last time, which may well be this time's too: the website's build stopped twice in two days
// for one reason, and the second agent was paid to find it again.
const stepBefore = (state: State, open: Open): Problem["before"] => {
    const { conversationId, closedAt, closing } = beforeOf(state, open) ?? {};
    return conversationId === undefined || closing?.step === undefined ? undefined : { conversationId, step: closing.step, why: closing.why, at: closing.at ?? closedAt ?? 0 };
};

const earlierOn = (state: State, open: Open): Earlier[] => {
    const before = beforeOf(state, open);
    return [...(before === undefined ? [] : [{ ...before, at: before.closing.at }]), ...closingsOn(state, open.id).map((each) => ({ ...each, at: each.closing.at }))];
};

const problemsOf = (state: State, roster: readonly AgentSummary[]): Problem[] =>
    state.open
        .map((open) => ({ open, agent: agentOf(open, roster, state) }))
        .map(({ open, agent }) => ({
            id: open.id,
            where: open.where,
            from: open.told === undefined ? (`check` as const) : (`feed` as const),
            severity: open.severity,
            title: open.title,
            detail: open.detail,
            url: open.url,
            since: open.since,
            hidden: state.hidden.includes(open.id),
            agent,
            before: agent === undefined ? stepBefore(state, open) : undefined,
        }))
        .toSorted((left, right) => SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity] || right.since - left.since);

// What one of its agents ended on, in place of what its turn before said. A turn somebody stopped has not said its last word,
// and one that failed said none: its failure is the reason.
const noted = (state: State, run: RunSettled, at: number): State => {
    if (!run.conversationId.startsWith(PROBLEM_PREFIX) || run.outcome === `stopped`) {
        return state;
    }
    const { [run.conversationId]: _before, ...rest } = state.closings;
    const closing = run.outcome === `done` ? fixClosingOf(run.closing) : undefined;
    return { ...state, closings: closing === undefined ? rest : { ...rest, [run.conversationId]: { ...closing, at } } };
};

const STEP_MOVED = `that step has changed since you read it`;

export const createService = ({ daemon, problems, state, declarations, now, log }: ServiceDeps): Service => {
    let failed: string | undefined;
    let begun = false;
    let sources: readonly Source[] = [];
    let running: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const openOne = async (id: string): Promise<{ readonly held: State; readonly open: Open } | undefined> => {
        const held = await state.read();
        const open = held.open.find((each) => each.id === id);
        return open === undefined ? undefined : { held, open };
    };
    const snapshot = async (): Promise<Snapshot> => {
        const held = await state.read();
        return { problems: problemsOf(held, await daemon.roster()), watches: [...watchesOf(sources, held)] };
    };

    const desk = problems.source({
        job: OPERATIONS_FIX,
        owed: async () => {
            const held = await state.read();
            const urgent = problemsOf(held, await daemon.roster()).filter((problem) => problem.severity === `danger` && !problem.hidden && problem.agent === undefined);
            const unowned = new Set(urgent.map(({ id }) => id));
            return held.open
                .filter(({ id }) => unowned.has(id))
                .map((open) => ({ id: open.id, since: open.since, title: titleOf(open), url: open.url, problem: async () => problemOf(open, { earlier: earlierOn(held, open) }) }));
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

    return {
        snapshot,
        refresh: () => run(true),
        fix: async (id, { step, ...press }, caller) => {
            const found = await openOne(id);
            if (found === undefined) {
                return undefined;
            }
            const { held, open } = found;
            // The yes is to the words the owner read, never to whatever stands there by now.
            if (step !== undefined && problemsOf({ ...held, open: [open] }, await daemon.roster()).every((problem) => stepLeft(problem) !== step)) {
                return { kind: `refused`, reason: STEP_MOVED };
            }
            return desk.start(problemOf(open, { earlier: earlierOn(held, open), step }), { as: caller, ...press });
        },
        brief: async (id) => {
            const found = await openOne(id);
            return found === undefined ? undefined : briefOf(found.open, { earlier: earlierOn(found.held, found.open) });
        },
        hide: async (id, hidden) => {
            const held = await state.update((current) => {
                const rest = current.hidden.filter((each) => each !== id);
                return { ...current, hidden: hidden ? [...rest, id] : rest };
            });
            desk.owedChanged();
            return held.open.some((open) => open.id === id);
        },
        settled: async (ended) => {
            await state.update((current) => noted(current, ended, now()));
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
