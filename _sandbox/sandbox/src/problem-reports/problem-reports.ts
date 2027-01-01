import type { Services } from "../composition.js";
import type { DomainEventMap } from "../seams/domain-events.js";
import { previousRun } from "../system/boot/restarts/boot-marker.js";
import { reportToPlatform } from "../system/platform-client.js";
import { nudgedPass } from "../workload/nudged-pass.js";
import { forgetProblems, markSent, noteProblem, notePast, type Problem, unsentProblems } from "./problem-journal.js";
import { gotPast, problemOfEnd, problemOfLand, problemOfRun } from "./problem-of.js";

/* WHAT WENT WRONG HERE, TOLD TO THE PLATFORM WITHIN A MINUTE (2027-01-01). Until then a failed turn reached the people who
   make Intentic as a number in the next day's summary, and only from the third of sandboxes that send one: failures
   nothing had named hit 17 people in eight weeks, and nobody was told. Each problem is written down as it happens
   (problem-journal.ts) and sent at once (`POST /sandbox/troubles`), by code and never in anybody's words.

   Nothing is written down and nothing sent while the owner has `problemReports` off, and switching it off forgets what was
   waiting. A platform that cannot be reached is asked again until it can; one from before the route answers 404, which
   drops what was waiting for it. */

// A turn settling can say several things in a row; they go together.
const SETTLE_MS = 2_000;
const RETRY_MS = 2 * 60_000;

type Delivery = "taken" | "dropped" | "retry";

interface ProblemReportDeps {
    readonly historyRoot: string;
    // The owner's `problemReports` setting, read fresh each time.
    readonly allowed: () => Promise<boolean>;
    readonly registered: () => boolean;
    readonly deliver: (problems: Awaited<ReturnType<typeof unsentProblems>>) => Promise<Delivery>;
    readonly failed: (error: Error) => void;
}

/** The reporter: what it is told of, and the pass that sends what is written down. */
export const createProblemReports = ({ historyRoot, allowed, registered, deliver, failed }: ProblemReportDeps) => {
    const passes = nudgedPass(
        async (now, due) => {
            if (!(await allowed())) {
                await forgetProblems(historyRoot);
                return;
            }
            const unsent = await unsentProblems(historyRoot);
            // An unregistered sandbox's platform would refuse it; the announce it takes next asks again.
            if (unsent.length === 0 || !registered()) {
                return;
            }
            if ((await deliver(unsent)) === "retry") {
                due(now + RETRY_MS);
            } else {
                await markSent(historyRoot, unsent);
            }
        },
        { settleMs: SETTLE_MS, failed },
    );
    // Whether anything written down has not been got past, so a turn that finishes well costs nothing when nothing is.
    let standing = true;
    const note = async (problem: Problem | undefined): Promise<void> => {
        if (problem !== undefined && (await allowed())) {
            standing = true;
            await noteProblem(historyRoot, problem, Date.now());
            passes.nudge();
        }
    };
    return {
        passes,
        note,
        settled: async (run: DomainEventMap["run.settled"]): Promise<void> => {
            await note(problemOfRun(run));
            if (standing && gotPast(run)) {
                standing = false;
                if (await notePast(historyRoot, Date.now())) {
                    passes.nudge();
                }
            }
        },
    };
};

// The platform's answer as the pass reads it: taken, refused for good, or to be asked again.
const deliveryOf = (answer: Awaited<ReturnType<typeof reportToPlatform>>): Delivery => {
    if ("error" in answer || answer.status === 429 || answer.status >= 500) {
        return "retry";
    }
    return answer.status >= 200 && answer.status < 300 ? "taken" : "dropped";
};

/** Starts reporting for this sandbox; answers the stop. */
export const startProblemReports = (services: Services): (() => void) => {
    const { config, logger } = services;
    const failed = (error: Error): void => logger.warn({ err: error }, "problem reports: a problem could not be written down or sent");
    const reports = createProblemReports({
        historyRoot: config.historyRoot,
        allowed: async () => (await services.sandboxSettings.get()).problemReports,
        registered: () => services.announcer.status().state === "registered",
        deliver: async (troubles) => {
            const delivery = deliveryOf(await reportToPlatform(config, "sandboxTroubles", { troubles }));
            if (delivery === "dropped") {
                logger.info({ problems: troubles.length }, "problem reports: the platform did not take these; they are not sent again");
            }
            return delivery;
        },
        failed,
    });
    reports.passes.start();
    // A daemon that came back says how the one before it ended, once.
    void reports.note(problemOfEnd(previousRun())).catch(failed);
    const stops = [
        services.events.subscribe("run.settled", reports.settled),
        services.events.subscribe("land.broke", (land) => reports.note(problemOfLand(land))),
        services.announcer.onAccepted(reports.passes.nudge),
        // A save that switches it off forgets what was waiting at once.
        services.sandboxSettings.onSet(reports.passes.nudge),
        reports.passes.stop,
    ];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
