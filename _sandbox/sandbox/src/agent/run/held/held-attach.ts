import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import { errorMessage } from "@intentic/base/errors";
import type { Services } from "../../../composition.js";
import { rebuilt } from "../../../seams/rebuilt-parts.js";
import { readMarkedRunLog } from "../../../sessions/run-log.js";
import { runLogDir } from "../../../sessions/turn-transcript.js";
import type { JournalledTurn } from "../../../store/journals/turn-journal.js";
import { killTmuxSession } from "../../../terminal/ending/session-kill.js";
import { adoptBackgroundJobs } from "../../tools/jobs/background-adoption.js";
import { backgroundJobSessions } from "../../tools/jobs/background-jobs.js";
import { streamAgent } from "../stream-agent.js";
import { carriedRun } from "../turn/recovery/cut-turn-rows.js";
import { startConversationTurn } from "../turn/turn-resume.js";
import type { TurnRun } from "../turn/turn-runs.js";
import { endHeld, heldPaths, type HeldRecord, HOLDER_FILES, present, readHeldRecord, readNotes, removeOrphanLogs, stillRuns, writeHeldRecord } from "../../../sessions/held-files.js";
import type { HeldEngine } from "./held-engine.js";
import { HeldRun, type HeldTakeover, sourceOfHolder, sourceOfLogs } from "./held-run.js";
import { heldEngineOf, heldSessionsOf, heldTerminalOf } from "./held-turn.js";

// THE TURN A RESTART CUT WHOSE AGENT DID NOT STOP. A boot goes on with it where everything of it is there: the record, the
// holder or the logs it left, the run's rows with a mark in them, and the CLI this daemon would start being the one that
// runs. What else a runtime cannot go on from is its engine's to say (held-engine.ts). Anything missing ends the agent and leaves the turn to what every cut turn gets (turn-resume.ts).

// An agent whose daemons keep dying under it may be why they do: taken over this often in this long, it is run again
// instead, under the bars that stop a turn which kills the daemon.
const TAKEN_MOST = 3;
const TAKEN_WITHIN_MS = 30 * 60_000;

class NotTaken extends Error {
    override readonly name = "NotTaken";
}

const refuse = (why: string): never => {
    throw new NotTaken(why);
};

const sizeOf = async (path: string): Promise<number> => (await stat(path)).size;

/** What is left of the run in `rowsIn`'s log to go on with; throws why not. `parked`: the cards that were up. */
export const takeoverOf = async (
    { rowsIn, parked }: { readonly rowsIn: string; readonly parked: HeldTakeover["parked"] },
    record: HeldRecord,
    engine: HeldEngine,
    now: number,
): Promise<{ readonly takeover: HeldTakeover; readonly rows: Parameters<typeof carriedRun>[2] }> => {
    const { logs } = record;
    if (record.taken.filter((at) => at > now - TAKEN_WITHIN_MS).length >= TAKEN_MOST) {
        refuse(`it was taken over ${String(TAKEN_MOST)} times in half an hour already`);
    }
    if ((await engine.now()) !== record.engine) {
        refuse(`${engine.name} moved to another version meanwhile`);
    }
    if (record.anchor !== undefined && !stillRuns(record.anchor)) {
        refuse("its namespace is gone");
    }
    if (!(await present(join(logs, HOLDER_FILES.whole)))) {
        refuse("its logs do not hold everything it said");
    }
    const drawn = (await readMarkedRunLog(rowsIn, record.run)) ?? refuse("its rows say nothing of how far they go");
    const notes = await readNotes(logs);
    const ended = await present(join(logs, HOLDER_FILES.exit));
    const past = engine.past({ notes, ended, input: await readFile(join(logs, HOLDER_FILES.input), "utf8"), output: await readFile(join(logs, HOLDER_FILES.output)) });
    if ("not" in past) {
        return refuse(past.not);
    }
    const cutAt = (await stat(join(logs, HOLDER_FILES.input))).mtimeMs;
    if (record.relay !== undefined && stillRuns(record.holder) && !stillRuns(record.relay)) {
        refuse("what it reaches the daemon through is gone");
    }
    // The holder first: one that ends in between has written its last to the logs.
    const source = stillRuns(record.holder)
        ? await sourceOfHolder(heldPaths(record.run).socket)
        : (await present(join(logs, HOLDER_FILES.exit)))
          ? sourceOfLogs(logs, await sizeOf(join(logs, HOLDER_FILES.output)))
          : refuse("its holder is gone and left no word of how it ended");
    if (drawn.mark.at > source.said) {
        source.close();
        refuse("its rows hold more than it said");
    }
    const taken = { ...record, taken: [...record.taken, now] };
    await writeHeldRecord(taken);
    return { takeover: { record: taken, engine, past, notes, mark: drawn.mark, source, parked, cutAt }, rows: drawn.rows };
};

/** What `takeUpHeld` did: the turn goes on, or its agent is ended and the turn is anybody's cut turn. */
export type TakenUp = "goes-on" | "not-held";

/** `not`: why this boot goes on with none. `again` runs the turn again, for a takeover that turns out not to hold once its turn has begun. */
export interface TakeUpTerms {
    readonly not: string | undefined;
    readonly again: () => Promise<void>;
}

/** How a runtime whose turns are sessions on one server goes on with one (HeldSessions, held-engine.ts). */
export type TakeUpSession = (services: Services, entry: JournalledTurn, record: HeldRecord | undefined, terms: TakeUpTerms, now: number) => Promise<TakenUp | undefined>;

/**
 * Goes on with a cut turn's agent where it is still at work, or ended by itself while no daemon was there.
 */
export const takeUpHeld = async (services: Services, entry: JournalledTurn, { not, again }: TakeUpTerms, now: number = Date.now()): Promise<TakenUp> => {
    const { conversationId } = entry.turn;
    const run = entry.run?.id;
    // Whatever fails here fails the takeover alone: the turn is recovered as before.
    const unheld = (error: Error): undefined => {
        services.logger.warn({ err: error, conversationId, run }, "held agents: what a cut turn's agent left could not be read or removed");
        return undefined;
    };
    const record = run === undefined ? undefined : await readHeldRecord(run).catch(unheld);
    const { agent, harness } = withRuntimeDefaults(entry.turn);
    const onServer = await heldSessionsOf(services, record === undefined ? capabilitiesOf(agent, harness).runtime : record.runtime)?.takeUp(services, entry, record, { not, again }, now);
    if (onServer !== undefined) {
        return onServer;
    }
    if (run === undefined || record === undefined) {
        await removeOrphanLogs(runLogDir(services, conversationId)).catch(unheld);
        return "not-held";
    }
    const notTaken = async (why: string): Promise<TakenUp> => {
        services.logger.info({ conversationId, run, why }, "held agents: a cut turn's agent was not gone on with, so it is ended and the turn is recovered as before");
        await endForGood(services, entry, record).catch(unheld);
        return "not-held";
    };
    if (!rebuilt("held-agents")) {
        return notTaken("held agents are switched off");
    }
    if (not !== undefined) {
        return notTaken(not);
    }
    const engine = heldEngineOf(services, record.runtime);
    if (engine === undefined) {
        return notTaken(`held agents of its runtime (${String(record.runtime)}) are switched off`);
    }
    let made: Awaited<ReturnType<typeof takeoverOf>>;
    try {
        made = await takeoverOf({ rowsIn: runLogDir(services, conversationId), parked: entry.parked ?? [] }, record, engine, now);
    } catch (error) {
        return notTaken(errorMessage(error));
    }
    const { takeover, rows } = made;
    let held: HeldRun | undefined;
    const started = await startConversationTurn(services, (input, signal) => streamAgent(services, input, signal), withRuntimeDefaults(entry.turn), {
        attempts: entry.attempts,
        continues: { ...carriedRun(services, entry, rows), mark: takeover.mark, parked: takeover.parked, sessionId: entry.sessionId },
        hold: () => (held = new HeldRun({ conversations: services.conversations, logger: services.logger, conversationId, run, logs: record.logs }, takeover)),
    });
    if (typeof started === "string") {
        takeover.source.close();
        return notTaken(`the conversation refused it (${started})`);
    }
    services.logger.info(
        { conversationId, run, at: takeover.mark.at, said: takeover.source.said, rows: takeover.mark.rows, live: stillRuns(record.holder), parked: takeover.parked.length },
        "held agents: a turn goes on with its agent, which outlived the restart",
    );
    void runAgainIfGivenUp(services, entry, record, started, () => held?.givenUp === true, again).catch((error: unknown) =>
        services.logger.error({ err: error, conversationId, run }, "held agents: a turn whose takeover failed could not be run again"),
    );
    return "goes-on";
};

const runAgainIfGivenUp = async (services: Services, entry: JournalledTurn, record: HeldRecord, run: TurnRun, givenUp: () => boolean, again: () => Promise<void>): Promise<void> => {
    await run.waitUntilRecorded();
    if (!givenUp()) {
        return;
    }
    services.logger.warn({ conversationId: entry.turn.conversationId, run: run.id }, "held agents: a takeover did not hold, so the turn runs again as every cut turn does");
    await endForGood(services, entry, record);
    await again();
};

const endForGood = async (services: Pick<Services, "adapters" | "conversations" | "logger">, entry: JournalledTurn, record: HeldRecord): Promise<void> => {
    const { conversations, logger } = services;
    await endHeld(record.run, record);
    // The command it waited on runs in a terminal of its session, where the same session's next agent would find it. One
    // that also holds a job it had put in the background stays, as it does over any restart.
    const terminal = heldTerminalOf(services, record.runtime, entry.sessionId);
    if (terminal !== undefined && !backgroundJobSessions(conversations).has(terminal)) {
        await killTmuxSession(terminal, logger);
    }
    void adoptBackgroundJobs(conversations, record.conversationId, logger, { cut: true });
};
