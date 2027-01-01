import { join } from "node:path";
import type { Logger } from "pino";
import { startPeriodic } from "@intentic/base/async";
import { spokenByPerson } from "@intentic/sandbox-contract/schemas/speaker";
import { z } from "zod";
import type { DomainEventMap } from "../../seams/domain-events.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";
import { readJsonMarker } from "../../store/plain-files/json-marker.js";
import { whilePresent } from "../presence.js";

/* THE FIRST TURN A PERSON GOT DONE HERE (2026-11-26). The platform's funnel counted a sandbox as activated once its
 * daemon announced, which says a container came up, not that anybody got anything done in it, and product analytics
 * only sees the editor: a turn left to run hands-off finishes with no browser open. So the daemon records, once, the
 * moment the first turn a person started finished without failing, and every announce carries it (announce.ts), which
 * the platform keeps as the sandbox's `firstTurnAt` and counts as its activation (api admin-funnel.ts).
 *
 * Which settled runs count (seams/domain-events.ts, `run.settled`):
 *   - a person speaking: a member signed in at a door (spokenByPerson). Not a program holding a token a person minted,
 *     not the sandbox (an automation, a watch, a carry-on after a context or turn-cap stop), not an agent (a child's
 *     turn from its parent, a peer's message).
 *   - in their own words: no errand, so not the land-conflict brief the editor composes under their name.
 *   - finished: no failure, and not stopped.
 * A re-run the sandbox sent after a failure (a spent allowance, a restart) keeps the person as its speaker and carries
 * their own request, so its success counts: what they asked for got done. Recorded once and never moved, on the history
 * volume, so a restart or an update keeps it. A move to another sandbox leaves it behind: the target is another row on
 * the platform, and its first turn is its own.
 *
 * THE TWO STEPS BEFORE IT (2027-01-01), recorded and carried the same way: when a model was first connected here, and when
 * a person first sent a message. Most people who leave do so at one of them with nothing having failed, and the platform
 * could only say they had a sandbox that was up (api people/journey.ts). */

const FirstTurnSchema = z.object({
    // Epoch ms the run settled at. Every file written carries it; optional only so the store's stand-in for a file not
    // yet written is a value of the document's own shape.
    at: z.number().optional(),
    modelAt: z.number().optional(),
    messageAt: z.number().optional(),
});
type Steps = z.infer<typeof FirstTurnSchema>;
export const firstTurnDocument = defineDocument({
    root: "history",
    path: "first-turn.json",
    // When the first turn a person started here finished without failing: this sandbox's own record with the platform,
    // which a moved sandbox starts again at its own first turn.
    portability: "identity",
    schema: FirstTurnSchema,
});

// Whether a settled run is the kind whose first success activates a sandbox (above).
export const firstTurnCounts = (settled: DomainEventMap["run.settled"]): boolean =>
    spokenByPerson(settled.speaker) && settled.errand === undefined && settled.failure === undefined && settled.stopped !== true;

// Whether a run that began is a person's own message: in their own words, and not the sandbox sending it again.
const firstMessageCounts = (started: DomainEventMap["run.started"]): boolean =>
    spokenByPerson(started.speaker) && started.errand === undefined && started.resume === undefined;

// The recorded moments, for the announce: read through the document's own schema, as the takeover marker beside it is.
// Empty before one is recorded, for a daemon with no history volume (a headless run's), and for a file that cannot
// be read.
export const readFirstSteps = async (historyRoot: string): Promise<Steps> =>
    historyRoot === "" ? {} : ((await readJsonMarker(join(historyRoot, firstTurnDocument.path), firstTurnDocument.schema)) ?? {});

// Records `at` unless that moment is already recorded; answers whether this call recorded it.
const recordStep = async (historyRoot: string, step: keyof Steps, at: number): Promise<boolean> => {
    const file = openDocument(firstTurnDocument, join(historyRoot, firstTurnDocument.path), { fallback: () => ({}) });
    let recorded = false;
    await file.update((current) => {
        if (current[step] !== undefined) {
            return current;
        }
        recorded = true;
        return { ...current, [step]: at };
    });
    return recorded;
};

interface FirstTurnDeps {
    readonly historyRoot: string;
    readonly logger: Pick<Logger, "info" | "warn">;
    // Told once, as the moment is recorded, so the platform can hear of it now rather than at the next heartbeat.
    readonly recorded: () => void;
    readonly now?: () => number;
}

const SAID: Readonly<Record<keyof Steps, string>> = {
    at: "first turn: the first turn a person started here finished",
    modelAt: "first steps: a model was connected here for the first time",
    messageAt: "first steps: a person sent the first message here",
};

// Records one step the first time it is taken. Once it is known, found on file or recorded since, every later call costs
// a flag. One that could not be written is tried again at the next call.
const stepRecorder = (deps: FirstTurnDeps, step: keyof Steps) => {
    const now = deps.now ?? Date.now;
    let known = deps.historyRoot === "";
    return {
        known: (): boolean => known,
        taken: async (facts: { readonly conversationId?: string } = {}): Promise<void> => {
            if (known) {
                return;
            }
            const at = now();
            // Before the write, so two runs settling together do not both write; the update keeps a recorded moment anyway.
            known = true;
            try {
                if (await recordStep(deps.historyRoot, step, at)) {
                    deps.logger.info({ ...facts, at }, `${SAID[step]}, recorded for the platform`);
                    deps.recorded();
                }
            } catch (error) {
                known = false;
                deps.logger.warn({ err: error }, "first turn: the moment could not be recorded; the next one tries again");
            }
        },
    };
};

/** The `run.settled` listener that records the first run that counts. */
export const firstTurnRecorder = (deps: FirstTurnDeps): ((settled: DomainEventMap["run.settled"]) => Promise<void>) => {
    const step = stepRecorder(deps, "at");
    return async (settled) => {
        if (!step.known() && firstTurnCounts(settled)) {
            await step.taken({ conversationId: settled.conversationId });
        }
    };
};

/** The `run.started` listener that records a person's first message. */
export const firstMessageRecorder = (deps: FirstTurnDeps): ((started: DomainEventMap["run.started"]) => Promise<void>) => {
    const step = stepRecorder(deps, "messageAt");
    return async (started) => {
        if (!step.known() && firstMessageCounts(started)) {
            await step.taken({ conversationId: started.conversationId });
        }
    };
};

// How often a new sandbox with its editor open is asked whether a model is connected yet.
const MODEL_EVERY_MS = 60_000;

/**
 * Records the moment a model is first connected; answers the stop. Nothing announces one: a dozen sign-ins each write a
 * store of their own. So it is asked as the editor opens and each minute while it is, which is when one is connected,
 * until the first; with nobody there it asks nothing.
 */
export const watchFirstModel = ({
    connected,
    present = whilePresent,
    ...deps
}: FirstTurnDeps & { readonly connected: () => Promise<boolean>; readonly present?: typeof whilePresent }): (() => void) => {
    const step = stepRecorder(deps, "modelAt");
    return present(() => {
        if (step.known()) {
            return () => undefined;
        }
        const asking = startPeriodic({
            warmupMs: 0,
            everyMs: MODEL_EVERY_MS,
            run: async () => {
                if (await connected()) {
                    await step.taken();
                }
                if (step.known()) {
                    asking.dispose();
                }
            },
            onError: (error) => deps.logger.warn({ err: error }, "first steps: whether a model is connected could not be read"),
        });
        return () => asking.dispose();
    });
};
