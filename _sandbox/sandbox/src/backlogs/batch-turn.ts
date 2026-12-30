import type { DomainEventMap } from "../seams/domain-events.js";
import type { Services } from "../composition.js";
import { roundsMarked } from "../loops/loop-runner.js";
import { runIteration } from "../loops/loop-round.js";
import { opt } from "../opt.js";
import type { BatchEnd } from "./backlog-rules.js";
import type { BatchTurn } from "./backlogs-service.js";

// One batch as a turn of the backlog's chat: a loop's round (loops/loop-round.ts), which sees a held turn through to its
// re-run, so a spent allowance is waited out rather than counted as a batch that did nothing.

const BACKLOG_JOB = "backlog-batch";

// Its close, its land among them, runs after the last frame: how long that is waited for before the batch is over anyway.
const CLOSE_MS = 5 * 60_000;
// How long the chat reads as going on after a batch another one follows; the next one's start ends it sooner.
const BETWEEN_MS = 30_000;

export const runBatch = async (services: Services, { backlog, conversationId, prompt, signal, goesOn }: BatchTurn): Promise<BatchEnd> => {
    let open = 0;
    let last: DomainEventMap["run.settled"] | undefined;
    const closed = Promise.withResolvers<void>();
    let over = false;
    const hears = [
        services.events.subscribe("run.began", (began) => {
            open += began.conversationId === conversationId ? 1 : 0;
        }),
        services.events.subscribe("run.settled", (settled) => {
            if (settled.conversationId === conversationId) {
                open -= 1;
                last = settled;
                if (over && open <= 0) {
                    closed.resolve();
                }
            }
        }),
    ];
    const unmarked = roundsMarked(services.conversations, conversationId, "backlog", goesOn);
    try {
        const outcome = await runIteration(
            services,
            { prompt, conversationId, title: backlog.title, isolated: true, unattended: true, job: BACKLOG_JOB, ...opt("actsAs", backlog.actsAs) },
            false,
            signal,
        );
        if (outcome === "archived") {
            return { kind: "failed", detail: "Its chat was filed away." };
        }
        over = true;
        if (open > 0) {
            const late = setTimeout(closed.resolve, CLOSE_MS);
            await closed.promise;
            clearTimeout(late);
        }
        if (last?.stopped === true) {
            return { kind: "stopped" };
        }
        return outcome.failure === undefined ? { kind: "ended" } : { kind: "failed", detail: outcome.failure };
    } finally {
        for (const stop of hears) {
            stop();
        }
        unmarked(goesOn() ? BETWEEN_MS : 0);
    }
};
