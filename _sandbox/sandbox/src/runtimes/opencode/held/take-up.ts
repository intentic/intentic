import { stat } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { agentSessionName } from "@intentic/sandbox-contract/session-names";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import { adoptBackgroundJobs } from "../../../agent/tools/jobs/background-adoption.js";
import { backgroundJobSessions } from "../../../agent/tools/jobs/background-jobs.js";
import type { TakenUp, TakeUpTerms } from "../../../agent/run/held/held-attach.js";
import { connectHolder, type HolderEvents, type HolderLink } from "../../../agent/run/held/holder-client.js";
import { streamAgent } from "../../../agent/run/stream-agent.js";
import { carriedRun } from "../../../agent/run/turn/recovery/cut-turn-rows.js";
import { startConversationTurn } from "../../../agent/run/turn/turn-resume.js";
import type { TurnRun } from "../../../agent/run/turn/turn-runs.js";
import type { Services } from "../../../composition.js";
import { endHeld, heldPaths, type HeldRecord, HOLDER_FILES, present, stillRuns, writeHeldRecord } from "../../../sessions/held-files.js";
import { readMarkedRunLog, runLogPath } from "../../../sessions/run-log.js";
import { runLogDir } from "../../../sessions/turn-transcript.js";
import type { JournalledTurn } from "../../../store/journals/turn-journal.js";
import { killTmuxSession } from "../../../terminal/ending/session-kill.js";
import { paneKeyOf } from "../shell/opencode-shell.js";
import { furthest } from "./held-message.js";
import { type LeftSession, HeldSession, type SessionTakeover } from "./held-session.js";
import type { LeftSessions } from "./left-sessions.js";
import { openCodeNow } from "./server-record.js";
import { type Taped, TapePast, TapeReader, readTape } from "./session-tape.js";
import { readTurnFile, type SentMessage, type TurnFile } from "./turn-file.js";

// THE OPENCODE TURN A RESTART CUT WHOSE SESSION DID NOT STOP: gone on with where its server, its tape and its rows are all
// there (held-session.ts). Anything missing has its session's work ended first and leaves the turn to what every cut turn
// gets, as an agent of any other runtime does (agent/run/held/held-attach.ts).

// A session whose daemons keep dying under it may be why they do.
const TAKEN_MOST = 3;
const TAKEN_WITHIN_MS = 30 * 60_000;

class NotTaken extends Error {
    override readonly name = "NotTaken";
}

const refuse = (why: string): never => {
    throw new NotTaken(why);
};

// The tape's holder, connected now so one that does not answer is found out before anything of the turn starts; what it
// hears past `said` goes to whoever opens it.
const connected = async (socket: string): Promise<{ readonly said: number; readonly open: (events: HolderEvents) => HolderLink; readonly close: () => void }> => {
    let target: HolderEvents | undefined;
    let gone = false;
    const link = await connectHolder(socket, {
        output: (bytes) => target?.output(bytes),
        errors: () => undefined,
        exit: (code, signal) => target?.exit(code, signal),
        lost: () => {
            gone = true;
            target?.lost();
        },
    });
    return {
        said: link.said,
        open: (events) => {
            target = events;
            if (gone) {
                queueMicrotask(events.lost);
            } else {
                link.attach(link.said);
            }
            return link;
        },
        close: link.close,
    };
};

/** What the turn's messages were, as far as the session heard them, and what was said into the turn besides. */
export const heardOf = (turn: TurnFile, past: TapePast): { readonly turn: TurnFile; readonly steers: ReadonlySet<string> } => {
    const prompts = new Set<string>();
    const heard = turn.messages.map((message): SentMessage | undefined => {
        const said = past.saidSince(message.from);
        // A command's prompt goes under an id of OpenCode's own, and is the first thing its message says.
        const told = message.command === true ? said.slice(0, 1) : message.sent.filter((id) => said.includes(id));
        for (const id of told) {
            prompts.add(id);
        }
        return told.length === 0 && message.until === undefined ? undefined : { ...message, sent: told };
    });
    const [first] = turn.messages;
    return {
        // One written down that never got out is sent now, by the loop that comes to it.
        turn: { ...turn, messages: heard.filter((message) => message !== undefined) },
        steers: new Set((first === undefined ? [] : past.saidSince(first.from)).filter((id) => !prompts.has(id))),
    };
};

const takeoverOf = async (
    services: Services,
    entry: JournalledTurn,
    record: HeldRecord,
    sessions: LeftSessions | undefined,
    now: number,
): Promise<{ readonly takeover: SessionTakeover; readonly rows: Parameters<typeof carriedRun>[2]; readonly said: number; readonly close: () => void }> => {
    const { logs } = record;
    if (record.taken.filter((at) => at > now - TAKEN_WITHIN_MS).length >= TAKEN_MOST) {
        refuse(`it was taken over ${String(TAKEN_MOST)} times in half an hour already`);
    }
    if ((await openCodeNow()) !== record.engine) {
        refuse("OpenCode moved to another version meanwhile");
    }
    if (record.anchor !== undefined && !stillRuns(record.anchor)) {
        refuse("its namespace is gone");
    }
    if (!(await present(join(logs, HOLDER_FILES.whole)))) {
        refuse("its recording does not hold everything it said");
    }
    const rowsIn = runLogDir(services, entry.turn.conversationId);
    const drawn = (await readMarkedRunLog(rowsIn, record.run)) ?? refuse("its rows say nothing of how far they go");
    const written = (await readTurnFile(logs)) ?? refuse("what it told its session cannot be read");
    const session = written.messages.at(-1)?.sessionId ?? refuse("it had not been told its prompt yet");
    const left: LeftSession = sessions?.takeUp(session) ?? refuse("its server is not there to go on with");
    if (!stillRuns(record.holder)) {
        refuse("the recording of what it said has ended");
    }
    const tape = await connected(heldPaths(record.run).socket);
    try {
        const reader = new TapeReader();
        const past = new TapePast(session);
        const taped: Taped[] = [];
        for (const { sessionId } of written.messages) {
            reader.follow(sessionId);
        }
        await readTape(logs, tape.said, (bytes) => {
            for (const event of reader.take(bytes)) {
                past.note(event);
                taped.push(event);
            }
        });
        const { turn, steers } = heardOf(written, past);
        if (turn.messages.length === 0) {
            refuse("it had not been told its prompt yet");
        }
        if (drawn.mark.at > furthest(tape.said)) {
            refuse("its rows hold more than it said");
        }
        if (past.gaveUpUnheard(drawn.mark.at / 2)) {
            refuse("it gave up on its model while no daemon was there to reach it through");
        }
        const cutAt = (await stat(runLogPath(rowsIn, record.run))).mtimeMs;
        const taken = { ...record, taken: [...record.taken, now] };
        await writeHeldRecord(taken);
        return {
            takeover: { record: taken, turn, reader, past: taped, last: past.last, steers, open: tape.open, left, mark: drawn.mark, parked: entry.parked ?? [], cutAt },
            rows: drawn.rows,
            said: tape.said,
            close: tape.close,
        };
    } catch (error) {
        tape.close();
        throw error;
    }
};

// Ends what a turn's session is doing, with its recording and the terminal its commands ran in, where the same session's
// next turn would find them. A terminal that also holds a job put in the background stays, as it does over any restart.
const endForGood = async ({ conversations, logger }: Pick<Services, "conversations" | "logger">, record: HeldRecord, sessions: LeftSessions | undefined): Promise<void> => {
    const turn = await readTurnFile(record.logs).catch(() => undefined);
    const own = new Set(turn?.messages.map(({ sessionId }) => sessionId));
    await Promise.all([...own].map((session) => sessions?.end(session)));
    await endHeld(record.run, record);
    for (const session of own) {
        const terminal = agentSessionName(paneKeyOf(session));
        if (terminal !== undefined && !backgroundJobSessions(conversations).has(terminal)) {
            await killTmuxSession(terminal, logger);
        }
    }
    void adoptBackgroundJobs(conversations, record.conversationId, logger, { cut: true });
};

/**
 * Goes on with a cut OpenCode turn, as `takeUpHeld` does with any other; undefined for one that was not held, which is then
 * anybody's cut turn. Either way nothing the last daemon started on the server is still at
 * work for it by then.
 */
export const takeUpSession = async (
    services: Services,
    entry: JournalledTurn,
    record: HeldRecord | undefined,
    { not, again }: TakeUpTerms,
    now: number,
): Promise<TakenUp | undefined> => {
    if (services.openCode.left === undefined) {
        return undefined;
    }
    const { conversationId } = entry.turn;
    // Ends the work of every session no turn is expected to go on with, a turn's that was not held among them.
    const sessions = await services.openCode.left().catch((error: Error) => {
        services.logger.warn({ err: error, conversationId }, "opencode: the server an earlier daemon left could not be looked at");
        return undefined;
    });
    if (record === undefined) {
        return undefined;
    }
    const { run } = record;
    const notTaken = async (why: string): Promise<TakenUp> => {
        services.logger.info({ conversationId, run, why }, "held agents: a cut turn's agent was not gone on with, so it is ended and the turn is recovered as before");
        await endForGood(services, record, sessions).catch((error: Error) =>
            services.logger.warn({ err: error, conversationId, run }, "held agents: what a cut turn's agent left could not be read or removed"),
        );
        return "not-held";
    };
    if (not !== undefined) {
        return notTaken(not);
    }
    let made: Awaited<ReturnType<typeof takeoverOf>>;
    try {
        made = await takeoverOf(services, entry, record, sessions, now);
    } catch (error) {
        return notTaken(errorMessage(error));
    }
    const { takeover, rows, said, close } = made;
    let held: HeldSession | undefined;
    const started = await startConversationTurn(services, (input, signal) => streamAgent(services, input, signal), withRuntimeDefaults(entry.turn), {
        attempts: entry.attempts,
        continues: { ...carriedRun(services, entry, rows), mark: takeover.mark, parked: takeover.parked, sessionId: entry.sessionId },
        hold: () => (held = new HeldSession({ conversations: services.conversations, logger: services.logger, conversationId, run, logs: record.logs }, takeover)),
    });
    if (typeof started === "string") {
        close();
        return notTaken(`the conversation refused it (${started})`);
    }
    services.logger.info(
        { conversationId, run, at: takeover.mark.at, said, rows: takeover.mark.rows, parked: takeover.parked.length },
        "held agents: a turn goes on with its OpenCode session, which outlived the restart",
    );
    void runAgainIfGivenUp(services, record, sessions, started, () => held?.givenUp === true, again).catch((error: unknown) =>
        services.logger.error({ err: error, conversationId, run }, "held agents: a turn whose takeover failed could not be run again"),
    );
    return "goes-on";
};

const runAgainIfGivenUp = async (services: Services, record: HeldRecord, sessions: LeftSessions | undefined, run: TurnRun, givenUp: () => boolean, again: () => Promise<void>): Promise<void> => {
    await run.waitUntilRecorded();
    if (!givenUp()) {
        return;
    }
    services.logger.warn({ conversationId: record.conversationId, run: run.id }, "held agents: a takeover did not hold, so the turn runs again as every cut turn does");
    await endForGood(services, record, sessions);
    await again();
};
