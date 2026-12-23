import { Delayer, keyedLock, serialLock } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { clipTitle } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { ExtensionAttempt, ExtensionProblem } from "@intentic/sandbox-contract/protocol/raw/extension-problems";
import type { MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import { type FixAttemptPlan, type FixResume, planFixAttempt } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { extensionConversations, noteUnasked } from "../runtime/extension-conversations.js";
import { startable, type UnaskedRoom, unaskedRoom } from "./unasked-rule.js";

/* A PROBLEM WAS FOUND: PUT AN AGENT ON IT (2026-12-21), once for every extension that finds problems (`api.problems`).
   The source says what the problem is and what its agent is told; what is here is everything that must be the same
   whoever found it, which Issues & PRs, Product health and Pipelines each carried a copy of until then:

   - One problem, many attempts, one live answer, on the contract's plan (state/fix-attempt-plan.ts): a second press
     continues the attempt in play rather than opening a rival, and "Start over" files the last one away first.
   - The starts nobody pressed for, by one rule and one set of bounds over every source together (unasked-rule.ts). The
     day's count is read off the record of who started which conversation, so a restart forgets nothing.

   How an attempt goes is heard as any conversation of the extension's is: its runs end on `api.events.onRunSettled`. */

// A source of problems, as its extension last named itself: its routing id (the backend's door), its identity
// (publisher.name, which the record of its conversations is keyed by), and the job its agents run as. An extension with
// several jobs is a source for each.
export interface ProblemSource {
    readonly id: string;
    readonly extension: string;
    readonly job: string;
}
const keyOf = ({ id, job }: ProblemSource): string => `${id}\n${job}`;

/** The turn an attempt opens or carries on with. Never `unattended`: whoever pressed is watching the board it started
 *  from, and what an unasked one asks shows there too. */
export interface AttemptTurn {
    readonly conversationId: string;
    readonly prompt: string;
    readonly title?: string;
    readonly isolated: true;
    readonly job: string;
    readonly outsideWake?: string;
}
type Say = (turn: AttemptTurn) => Promise<MessageReceipt>;

export interface ProblemsDeps {
    readonly services: Pick<Services, "agents" | "config" | "events" | "logger">;
    // Hard-stops whatever turn runs there: the archive refuses a conversation still running.
    readonly stop: (conversationId: string) => Promise<void>;
    // Files the attempt away, branch and transcript intact; answers why it would not.
    readonly archive: (conversationId: string) => Promise<string | undefined>;
    // Whether the owner keeps the job on a rung of the model ladder.
    readonly onLadder: (job: string) => Promise<boolean>;
    // What the source's backend says is owed an agent (undefined: it serves none), and the one about to be started on
    // (undefined: it needs no agent after all).
    readonly owed: (source: ProblemSource) => Promise<readonly { readonly id: string; readonly since: number }[] | undefined>;
    readonly open: (source: ProblemSource, id: string) => Promise<ExtensionProblem | undefined>;
    // Says a turn as the source's extension, with nobody pressing.
    readonly say: (source: ProblemSource, turn: AttemptTurn) => Promise<MessageReceipt>;
    // How long a pass waits for a burst to end.
    readonly passDelayMs?: number;
}

export interface Problems {
    /** Starts, continues or declines an attempt at a problem; `say` carries whoever is behind it. */
    readonly start: (problem: ExtensionProblem, job: string, mode: FixResume | undefined, say: Say) => Promise<ExtensionAttempt>;
    /** What a source is owed agents on may have moved: a pass soon, one for a burst of reasons. */
    readonly owedChanged: (source: ProblemSource) => void;
    /** One pass over what every source is owed, now, after any already running. */
    readonly pass: () => Promise<void>;
}

// One push sets off several workflows, each ending in its own frame, and three sources read their rounds side by side at
// boot; the ceiling is for a feed that never goes quiet.
const PASS_DELAY_MS = 10_000;
const PASS_CEILING_MS = 60_000;

// What the plan's turn says: a continued attempt the nudge under the title it has; one turned away before it began the
// whole brief under the title it has, since it never saw a word of it; a fresh one the brief under a title numbered past
// attempt 1.
const openingOf = (plan: Exclude<FixAttemptPlan, { readonly kind: "busy" }>, problem: ExtensionProblem): Pick<AttemptTurn, "prompt" | "title"> => {
    if (plan.kind === "continue") {
        return { prompt: problem.nudge };
    }
    if (plan.kind === "resend") {
        return { prompt: problem.brief };
    }
    return { prompt: problem.brief, title: clipTitle(plan.attempt > 1 ? `${problem.title} (attempt ${plan.attempt})` : problem.title) };
};

const startAttempt = async ({ services, stop, archive }: ProblemsDeps, problem: ExtensionProblem, job: string, mode: FixResume | undefined, say: Say): Promise<ExtensionAttempt> => {
    const plan = planFixAttempt(problem.id, services.agents.list(), services.agents.ids(), mode);
    if (plan.kind === "busy") {
        return { kind: "busy", conversationId: plan.conversationId, reason: plan.stance.hint };
    }
    const { conversationId, attempt } = plan;
    try {
        if (plan.kind === "start-over") {
            if (plan.stopFirst) {
                await stop(plan.retire);
            }
            const kept = await archive(plan.retire);
            if (kept !== undefined) {
                return { kind: "refused", reason: `The earlier attempt could not be set aside: ${kept}` };
            }
        }
        const { delivered } = await say({ ...openingOf(plan, problem), conversationId, isolated: true, job, ...opt("outsideWake", problem.outside) });
        // A turn took the conversation between the plan and the start: the words went into it.
        return delivered === "steered"
            ? { kind: "busy", conversationId, reason: "An agent is already working on this." }
            : { kind: "started", conversationId, attempt };
    } catch (error) {
        return { kind: "refused", reason: errorMessage(error) };
    }
};

// Reads what is owed and starts on it: one source, the room there is over all of them, and one start.
const unaskedWork = (deps: ProblemsDeps, sources: Map<string, ProblemSource>, start: Problems["start"]) => {
    const { agents, config, logger } = deps.services;

    // What one source is owed agents on; nothing from a backend that cannot say now, which its next word brings back.
    const owedBy = async (source: ProblemSource) => {
        try {
            const owed = (await deps.onLadder(source.job)) ? await deps.owed(source) : [];
            if (owed === undefined) {
                sources.delete(keyOf(source));
            }
            return (owed ?? []).map((problem) => ({ ...problem, source }));
        } catch (error) {
            logger.warn({ extension: source.extension, err: errorMessage(error) }, "problems: the ones owed an agent could not be read");
            return [];
        }
    };

    const room = async (): Promise<UnaskedRoom> => {
        const extensions = new Set([...sources.values()].map(({ extension }) => extension));
        const conversations = await extensionConversations(config.historyRoot);
        const onProblems = agents.list().filter((agent) => extensions.has(conversations[agent.id]?.extension ?? ""));
        return unaskedRoom(onProblems, Object.values(conversations).flatMap(({ unasked, at }) => (unasked === true ? [at] : [])), Date.now());
    };

    // The press itself, with nobody pressing: whether an agent started.
    const startUnasked = async (source: ProblemSource, id: string): Promise<boolean> => {
        const where = { extension: source.extension, conversationId: id };
        try {
            const problem = await deps.open(source, id);
            if (problem === undefined) {
                return false;
            }
            const outcome = await start({ ...problem, id }, source.job, undefined, (turn) => deps.say(source, turn));
            if (outcome.kind !== "started") {
                // Somebody pressed in between, no model can serve, the sandbox is full: the problem stays the reader's.
                logger.info({ ...where, reason: outcome.reason }, "problems: no agent was started without a press");
                return false;
            }
            await noteUnasked(config.historyRoot, outcome.conversationId);
            logger.info({ ...where, title: problem.title }, "problems: an agent was started without a press");
            return true;
        } catch (error) {
            logger.warn({ ...where, err: errorMessage(error) }, "problems: an agent could not be started without a press");
            return false;
        }
    };

    return { owedBy, room, startUnasked };
};

export const createProblems = (deps: ProblemsDeps): Problems => {
    const { agents, events, logger } = deps.services;
    const sources = new Map<string, ProblemSource>();
    // Presses on one problem one after another, so two at once never both read it as nobody's.
    const perProblem = keyedLock<string>();
    const start: Problems["start"] = (problem, job, mode, say) => perProblem(problem.id, () => startAttempt(deps, problem, job, mode, say));
    const { owedBy, room, startUnasked } = unaskedWork(deps, sources, start);
    // Never two passes at once: each reads the roster the one before it wrote to.
    const serially = serialLock();
    const soon = new Delayer<void>(deps.passDelayMs ?? PASS_DELAY_MS, { maxWaitMs: PASS_CEILING_MS, unref: true });
    // The last pass left a problem waiting for an agent on another to end.
    let short = false;
    // An agent ended since the last pass began: that pass may have counted the room before it did.
    let ended = false;
    let hearing = false;

    const pass: Problems["pass"] = () =>
        serially(async () => {
            short = false;
            ended = false;
            const owed = startable((await Promise.all([...sources.values()].map(owedBy))).flat(), agents.ids(), Date.now());
            if (owed.length === 0) {
                return;
            }
            const { atOnce, today } = await room();
            let begun = 0;
            for (const { source, id } of owed) {
                if (begun >= Math.min(atOnce, today)) {
                    // A day's starts spent wait for the sources' next word, not for the next agent to end.
                    short = begun < today;
                    if (short && ended) {
                        passSoon();
                    }
                    return;
                }
                begun += (await startUnasked(source, id)) ? 1 : 0;
            }
        });

    const passSoon = (): void =>
        void soon.trigger(async () => {
            try {
                await pass();
            } catch (error) {
                logger.warn({ err: errorMessage(error) }, "problems: a pass of starting agents without a press failed");
            }
        });

    return {
        start,
        pass,
        owedChanged: (source) => {
            if (!hearing) {
                hearing = true;
                events.subscribe("run.settled", () => {
                    ended = true;
                    if (short) {
                        passSoon();
                    }
                });
            }
            sources.set(keyOf(source), source);
            passSoon();
        },
    };
};
