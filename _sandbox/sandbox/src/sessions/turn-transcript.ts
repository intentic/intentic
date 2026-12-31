import { interruptTools } from "@intentic/sandbox-contract/text/transcript-interruption";
import { randomUUID } from "node:crypto";
import { type AgentTurn, withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import { cancelledRequests } from "@intentic/sandbox-contract/policy/request-status";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { isAwaitingDecision, type TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { editorContextPointer, type TranscriptEditorContext } from "@intentic/sandbox-contract/events/prompt-origins";
import { noticeCode } from "@intentic/sandbox-contract/events/sandbox-notice";
import { resumeNoticeRow } from "@intentic/sandbox-contract/events/resume";
import type { TurnErrand, TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import { unspokenPromptRow } from "@intentic/sandbox-contract/events/agent-words";
import { within } from "@intentic/base/async";
import { opt } from "../opt.js";
import { steerCapturesSettled } from "./steer-captures.js";
import { userRow } from "@intentic/sandbox-contract/transcript-fold";
import type { Services } from "../composition.js";
import type { TranscriptAgent } from "./agent-transcript.js";
import { parseQueuedPrompt } from "./vocabulary/prompt-envelope.js";
import { conversationUnit } from "../store/conversation-units.js";
import { isConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { sinceTopic } from "./topic.js";
import { NO_RUN_LOG, openRunLog, type RunLog, type RunLogHead, type RunMark, unrecordedRuns } from "./run-log.js";

// Attachment paths as a row carries them: relative to the workspace root, absolute anywhere else left alone.
export const rootRelative = (paths: readonly string[], root: string): string[] =>
    paths.map((path) => (path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path));

// The id the opening message's row carries: its sender's, or one the sandbox names, since a rewind can only name a
// message that has an id.
const messageIdOf = (turn: { readonly messageId?: string | undefined }): string => turn.messageId ?? randomUUID();

// The user's own words and root-relative attachments off `turn.prompt`, `turn.attachments` winning when the turn has them.
export const openingRows = (
    turn: {
        readonly prompt: string;
        readonly attachments?: readonly string[] | undefined;
        readonly editorContext?: TranscriptEditorContext | undefined;
        readonly messageId?: string | undefined;
        readonly speaker?: TurnSpeaker | undefined;
        readonly errand?: TurnErrand | undefined;
    },
    root: string,
    // When the turn started; the user row is stamped with this (`TranscriptRow.sentAt`).
    sentAt: number,
): TranscriptRow[] => {
    const unspoken = unspokenPromptRow(turn.prompt);
    if (unspoken !== undefined) {
        return [unspoken];
    }
    const { spoken, attachments: noted, resume } = parseQueuedPrompt(turn.prompt);
    // A re-run's repeated words are nobody's new message: the interruption stands in for the user's bubble.
    if (resume?.kind === "notice") {
        return [resumeNoticeRow(resume)];
    }
    const attachments = rootRelative(turn.attachments ?? noted, root);
    if (spoken.length === 0 && attachments.length === 0) {
        return [];
    }
    // Who spoke it and what a composed one is for ride the row, so a reader never shows the sandbox's words as the owner's.
    const row: TranscriptRow = {
        ...userRow(spoken, sentAt, attachments, messageIdOf(turn)),
        ...opt("editorContext", turn.editorContext === undefined ? undefined : editorContextPointer(turn.editorContext)),
        ...opt("speaker", turn.speaker),
        ...opt("errand", turn.errand),
    };
    // An answered-park resume's note rides the user's own row, like every other daemon note.
    return [resume?.kind === "note" ? { ...row, notes: [resume.note] } : row];
};

// Single derivation of which conversation a turn records against, so fork and append can't disagree.
const transcriptAgentOf = (turn: { readonly conversationId: string }): TranscriptAgent => ({ id: turn.conversationId });

// Opens a fork's record before its first turn, once: only a copy can supply the prefix it inherits from its source.
// Never rejects; a disk failure in this side channel must not fail the turn.
export const openTurnTranscript = async (
    services: Pick<Services, "transcripts" | "logger">,
    turn: AgentTurn & { readonly conversationId: string },
): Promise<void> => {
    const fork = turn.forkOf;
    if (fork === undefined) {
        return;
    }
    await services.transcripts
        .fork(transcriptAgentOf(turn), fork.conversationId, fork.keep)
        .catch((error: unknown) => services.logger.warn({ err: error, conversationId: turn.conversationId }, "transcript fork failed"));
};

// Index this turn starts at, read before it settles (append happens later) to avoid racing the settle hook. Never
// rejects; 0 on failure files the checkpoint at the head, which is recoverable, unlike one pointing past the end.
export const turnStartIndex = async (
    services: Pick<Services, "transcripts" | "logger">,
    turn: AgentTurn & { readonly conversationId: string },
): Promise<number> =>
    services.transcripts.count(transcriptAgentOf(turn)).catch((error: unknown) => {
        services.logger.warn({ err: error, conversationId: turn.conversationId }, "transcript count failed");
        return 0;
    });

// Reads this conversation's own record to seed a session after a provider, account, or harness switch retires the old
// one: the topic it is on (topic.ts). Empty means either nothing is recorded yet or the turn resumes and needs no seed; never rejects.
export const handoffHistory = async (
    services: Pick<Services, "transcripts" | "logger">,
    turn: AgentTurn & { readonly conversationId: string },
): Promise<readonly TranscriptRow[]> =>
    services.transcripts.read(transcriptAgentOf(turn)).then(sinceTopic, (error: unknown) => {
        services.logger.warn({ err: error, conversationId: turn.conversationId }, "transcript read for handoff failed");
        return [];
    });

// Strips `checkpointId` and `rewindIndex` before writing: they describe the daemon's current rewind points, which move,
// so a value frozen into the record would go stale. The read looks them up fresh.
export const recorded = (rows: readonly TranscriptRow[]): TranscriptRow[] =>
    rows.map((row) => {
        const { checkpointId: _checkpoint, rewindIndex: _index, ...kept } = row;
        return kept;
    });

// Writes one settled turn to the record; every path a turn can start down funnels through this one call. Never rejects;
// the returned boolean lets the restart-recovery path hold a journal entry until the write actually lands.
export const recordTurnTranscript = async (
    services: Pick<Services, "transcripts" | "turnCheckpoints" | "conversations" | "workspace" | "logger">,
    turn: AgentTurn & { readonly conversationId: string },
    rows: readonly TranscriptRow[],
    // Where the user's mid-turn messages sit among `rows`, as the fold placed them (`TranscriptFold.steerRows`).
    steerRows: readonly number[] = [],
): Promise<boolean> => {
    const agent = transcriptAgentOf(turn);
    // Read outside the try block, so a failing count doesn't take the whole transcript append down with it.
    const base = await recordedCount(services, agent);
    try {
        await services.transcripts.append(agent, recorded(rows));
        await recordSteerAnchors(services, turn.conversationId, steerRows, base);
        return true;
    } catch (error) {
        services.logger.warn({ err: error, conversationId: turn.conversationId }, "transcript append failed");
        return false;
    }
};

// How many rows this conversation's record already holds, or undefined on failure. try/catch rather than `.catch`,
// since a store missing this member throws where it's called, not as a rejected promise.
const recordedCount = async (services: Pick<Services, "transcripts">, agent: TranscriptAgent): Promise<number | undefined> => {
    try {
        return await services.transcripts.count(agent);
    } catch {
        return undefined;
    }
};

// How long a turn's record waits for its steers' captures to file their boxes: a git status and commit per repo, which
// a loaded machine queues for tens of seconds at worst.
const STEER_CAPTURE_WAIT_MS = 30_000;

// Files a steer's pinned state under the row index it landed on, computed only once the turn settles. Drains the queue
// regardless, since a leftover would be misfiled under the next turn's rows; never throws.
const recordSteerAnchors = async (
    services: Pick<Services, "turnCheckpoints" | "conversations" | "logger">,
    conversationId: string,
    positions: readonly number[],
    base: number | undefined,
): Promise<void> => {
    // Steers wait in the conversation's actor. One with none queued nothing, and a send would make one: for a conversation
    // disposed while this turn's rows were written, that brings back what the discard removed.
    if (services.conversations.state(conversationId) === undefined) {
        return;
    }
    // A steer said just before the turn ended may still be capturing its state (steerPerson no longer waits for it):
    // its box is filled before it is taken, unless the capture hangs, when the box goes empty rather than hold the record.
    await within(steerCapturesSettled(conversationId), STEER_CAPTURE_WAIT_MS, undefined, { unref: true });
    const anchors = services.conversations.send(conversationId, { kind: "steers-taken" }).reply;
    if (base === undefined) {
        return;
    }
    // A turn that outlived a daemon (agent/run/held) has lost the boxes of what was said before that one went.
    const lost = Math.max(0, positions.length - anchors.length);
    await Promise.all(
        positions.map(async (position, at) => {
            const anchor = anchors[at - lost];
            if (anchor === undefined) {
                return;
            }
            await services.turnCheckpoints
                .record(conversationId, base + position, anchor)
                .catch((error: unknown) => services.logger.warn({ err: error, conversationId }, "anchors: filing a steered message failed"));
        }),
    );
};

// Where a conversation's run log lives: its own unit on the history volume, which a purge takes with it.
export const runLogDir = (services: Pick<Services, "config">, conversationId: string): string => conversationUnit(services.config.historyRoot, conversationId);

/** Opens the log a run of this conversation some journal holds writes as it draws (run-log.ts). */
export const runLogFor =
    (services: Pick<Services, "config" | "logger">, conversationId: string) =>
    (head: RunLogHead, from?: RunMark): RunLog => {
        // A log that cannot be opened costs the log, never the turn; an id that is no conversation's has no unit for one.
        try {
            return isConversationId(conversationId)
                ? openRunLog(
                      runLogDir(services, conversationId),
                      head,
                      (message, error) => services.logger.warn({ err: error, conversationId, run: head.run }, message),
                      undefined,
                      from,
                  )
                : NO_RUN_LOG;
        } catch (error) {
            services.logger.warn({ err: error, conversationId, run: head.run }, "run log: not opened, this run goes unlogged");
            return NO_RUN_LOG;
        }
    };

/**
 * Whether run `run`'s rows are already on the record: the last turn there carries its stamp. Asked before writing a run
 * whose earlier write may have landed after all (a crash between the append and the journal's clear, a write that threw
 * after the bytes were down), so a turn is never recorded twice. A record that cannot be read answers no: a turn drawn
 * twice is better than a turn lost.
 */
export const alreadyRecorded = async (services: Pick<Services, "transcripts">, conversationId: string, run: string | undefined): Promise<boolean> => {
    if (run === undefined) {
        return false;
    }
    // an unreadable tail answers no, and the append that follows says what is wrong with the record.
    const tail = await services.transcripts.page(transcriptAgentOf({ conversationId }), { turns: 1 }).catch(() => undefined);
    return tail?.rows.some((row) => row.run === run) ?? false;
};

/**
 * Writes this conversation's runs whose settled rows never reached the record (run-log.ts keeps them), oldest first,
 * ahead of anything newer: called before every write of a turn's rows. False when one still could not be written, and
 * the caller then keeps its own rows back too, so the record never takes a later turn above an earlier one. Never throws.
 */
export const recordUnrecordedRuns = async (services: Pick<Services, "config" | "transcripts" | "logger">, conversationId: string): Promise<boolean> => {
    // A unit that cannot be listed holds nothing this can write: the turn asking goes down as it would have without it.
    const kept = await keptRuns(services, conversationId);
    for (const { head, remove } of kept) {
        if (!(await alreadyRecorded(services, conversationId, head.run))) {
            try {
                await services.transcripts.append(transcriptAgentOf({ conversationId }), recorded(head.rows));
            } catch (error) {
                services.logger.warn({ err: error, conversationId, run: head.run }, "transcript: a turn the record missed still could not be written");
                return false;
            }
        }
        await remove().catch((error: Error) => services.logger.warn({ err: error, conversationId, run: head.run }, "run log: a recorded turn's log stayed"));
    }
    return true;
};

// The runs this conversation's unit keeps for the record, or none when the unit cannot be read; never throws.
const keptRuns = async (services: Pick<Services, "config" | "logger">, conversationId: string): Promise<Awaited<ReturnType<typeof unrecordedRuns>>> => {
    try {
        return isConversationId(conversationId) ? await unrecordedRuns(runLogDir(services, conversationId)) : [];
    } catch (error) {
        services.logger.warn({ err: error, conversationId }, "run log: the runs the record missed could not be listed");
        return [];
    }
};

// Message a died-under turn's record ends with, kept beside the write it closes.
const RESTART_INTERRUPTED = `The sandbox restarted mid-turn; its background jobs ended. Continue picks it up.`;

// The row a died-under turn's record ends with: a stop's own, as its unwind would have written it (TranscriptFold.finish),
// where one had landed before the restart; none where a re-run follows, whose notice says what happened.
const closingRows = (resuming: boolean, stopped: boolean): TranscriptRow[] => {
    if (stopped) {
        return [{ role: "notice", text: "Stopped.", noticeCode: noticeCode({ code: "stopped" }) }];
    }
    return resuming ? [] : [{ role: "notice", text: RESTART_INTERRUPTED, noticeCode: noticeCode({ code: "restartInterrupted" }) }];
};

// Recovers what an interrupted turn wrote from the provider's own session store, the only place it exists once a turn
// never settles to disk. The opening row is restamped to the turn's start so its clock matches every other row's.
const interruptedTurnRows = async (
    services: Pick<Services, "sessions" | "workspace" | "logger">,
    turn: AgentTurn & { readonly conversationId: string },
    sessionId: string | undefined,
    sentAt: number,
): Promise<readonly TranscriptRow[]> => {
    // What streamAgent actually ran the turn as; absent means claude/native.
    // A journalled copy, which a turn written before the port routed it may have left unnamed.
    const { agent, harness } = withRuntimeDefaults(turn);
    if (sessionId === undefined || capabilitiesOf(agent, harness).runtime !== "claude-code") {
        return [];
    }
    const rows = await services.sessions.readTail(services.workspace.root, sessionId, sentAt).catch((error: unknown) => {
        services.logger.warn({ err: error, conversationId: turn.conversationId, sessionId }, "interrupted turn: session tail unreadable");
        return [] as TranscriptRow[];
    });
    const [opening, ...rest] = rows;
    if (opening === undefined) {
        return [];
    }
    if (opening.role !== "user") {
        return rows;
    }
    // A re-run's session opens on its resume note and the repeated request, which is nobody's new message: its notice
    // stands in, as when it settles (openingRows).
    const resume = parseQueuedPrompt(turn.prompt).resume;
    return [resume?.kind === "notice" ? resumeNoticeRow(resume) : { ...opening, sentAt, messageId: messageIdOf(turn) }, ...rest];
};

// A card on a turn that died: its waiter went with the daemon, so it is nobody's decision, as a run's own end freezes it
// (TranscriptFold.finish); left pending, the record would offer an answer that goes nowhere, for ever.
const frozenCards = (row: TranscriptRow): TranscriptRow => {
    interruptTools(row.tools ?? [], undefined);
    return isAwaitingDecision(row) ? { ...row, ...cancelledRequests(row) } : row;
};

// Writes a turn the daemon died under, at the boot that still finds its journal entry (turn-resume.ts); prefers the rows
// the run journalled while it waited on a person (`drawn`), then recovered session rows, over the prompt-alone fallback
// used when nothing is recoverable. Never throws; a failed write keeps the journal entry for the next boot. `resuming`:
// the boot re-runs it next, whose own `restart` notice says what happened, so the interruption's notice would only
// contradict it; the turn's rows are still owed, since the re-run's prompt carries a resume note and records no user
// bubble of its own (openingRows). `stopped`: a stop had landed on it, so it closes on that. Every row says which run it
// was: rows read back from the provider's store carry no stamp, and without one a window still showing that run could not
// tell its own copies were these, and kept both.
export const recordInterruptedTurn = async (
    services: Pick<Services, "transcripts" | "sessions" | "workspace" | "logger">,
    turn: AgentTurn & { readonly conversationId: string },
    // Session the dead turn last reported, off its journal entry; the registry entry may never have gotten it.
    sessionId: string | undefined,
    sentAt: number,
    {
        resuming = false,
        stopped = false,
        drawn,
        run,
    }: { readonly resuming?: boolean; readonly stopped?: boolean; readonly drawn?: readonly TranscriptRow[] | undefined; readonly run?: string | undefined } = {},
): Promise<boolean> => {
    // A crash between the record taking the run and the journal letting it go left the entry behind: written once only.
    if (await alreadyRecorded(services, turn.conversationId, run)) {
        return true;
    }
    const recovered = drawn ?? (await interruptedTurnRows(services, turn, sessionId, sentAt));
    const rows = recovered.length > 0 ? recovered : openingRows(turn, services.workspace.root, sentAt);
    const written = rows.map((row) => ({ ...opt("run", run), ...row }));
    try {
        await services.transcripts.append(transcriptAgentOf(turn), [...written.map(frozenCards), ...closingRows(resuming, stopped)]);
        return true;
    } catch (error) {
        services.logger.warn({ err: error, conversationId: turn.conversationId }, "interrupted turn: transcript append failed");
        return false;
    }
};
