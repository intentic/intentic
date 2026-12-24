import { IN_MEMORY } from "@intentic/base/sqlite";
import type { Logger } from "pino";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import type { AgentDomainPolicy } from "@intentic/sandbox-contract/schemas/settings";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { clipTitle } from "@intentic/sandbox-contract/ids/conversation-ids";
import { AgentTurnSchema } from "@intentic/sandbox-contract/schemas/agent";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../../composition.js";
import { AGENT_DOMAIN_NOT_READY } from "../../../../workload/domain/agent-domain-rollout.js";
import { createAgentExecutionService } from "../../../../workload/agent-execution.js";
import { streamAgent } from "../../stream-agent.js";
import type { BeginRefusal } from "../../../../conversations/actor/conversation-decide.js";
import type { JournalledTurn } from "../../../../store/journals/turn-journal.js";
import { type AttachEntry, type AttachHead, turnRunOf } from "../../../../conversations/actor/conversation-holdings.js";
import { createDomainEvents, type DomainEventMap } from "../../../../seams/domain-events.js";
import type { TurnInput, TurnStarter } from "../../../../seams/turn-starter.js";
import { openConversationsDb } from "../../../../store/conversations-db.js";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { fleetStoreOver, memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { commandsOf, resetCommands } from "../../../providers/agent-commands.js";
import { MAX_BACKLOG_FRAMES } from "../../../../seams/frame-backlog.js";
import { startedByOf } from "../settle/run-lines.js";
import { startTurnRun, TurnRun } from "../turn-runs.js";
import type { TranscriptPatch, TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { applyTranscriptPatch } from "@intentic/sandbox-contract/transcript-fold";
import { NO_RUN_LOG, type RunLog, type RunLogHead } from "../../../../sessions/run-log.js";

// Where every run here is filed and announced: one fleet's actors, one bus.
const deps = { conversations: memoryFleet().conversations, events: createDomainEvents(() => {}) };

// A hand-cranked turn: push events (or a failure) and the pump consumes them as they land, mirroring SteeringQueue's
// push/pull shape.
const crankedTurn = (): { turnFn: TurnStarter["stream"]; push: (event: AgentEvent) => void; fail: (error: Error) => void; close: () => void } => {
    const buffer: (AgentEvent | Error | typeof CLOSE)[] = [];
    const CLOSE = Symbol(`close`);
    let wake: (() => void) | undefined;
    const feed = (item: AgentEvent | Error | typeof CLOSE): void => {
        buffer.push(item);
        wake?.();
    };
    return {
        push: feed,
        fail: feed,
        close: () => feed(CLOSE),
        async *turnFn() {
            for (;;) {
                const next = buffer.shift();
                if (next === undefined) {
                    await new Promise<void>((resolve) => {
                        wake = resolve;
                    });
                    wake = undefined;
                    continue;
                }
                if (next === CLOSE) {
                    return;
                }
                if (next instanceof Error) {
                    throw next;
                }
                yield next;
            }
        },
    };
};

const turn = (conversationId: string): TurnInput & { conversationId: string } => ({ prompt: `do the thing`, conversationId });

// The run a start made, for a case whose start must not be refused.
const started = (run: TurnRun | BeginRefusal): TurnRun => {
    if (typeof run === `string`) {
        throw new Error(`the start was refused: ${run}`);
    }
    return run;
};
const opening = () => [{ role: `user` as const, text: `do the thing`, sentAt: 1 }];
// When the live fold dated an assistant or notice row, on the daemon's clock (TranscriptFold's `now`).
const AT = expect.any(Number) as number;
// A row's own id, minted by the run (turn-runs.ts); which one is beside the point here, that it is there is not.
const ID = expect.any(String) as string;

// Attach and drain: the head, then everything until the run finishes.
const collect = async (
    conversationId: string,
    conversations: typeof deps.conversations = deps.conversations,
): Promise<{ head: AttachHead; entries: AttachEntry[] }> => {
    const { head, entries } = turnRunOf(conversations, conversationId)!.attach(() => new Error(`fell behind`));
    const drained: AttachEntry[] = [];
    for await (const entry of entries) {
        drained.push(entry);
    }
    return { head, entries: drained };
};

describe(`turn runs`, () => {
    it(`opens with the turn's rows, streams changes to them and facts about it with 1-based seqs, and settles at the turn's end`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const run = started(startTurnRun(deps, turnFn, turn(`c-live`), { opening }));
        // Every row the run emits says which run it is, so a client redrawing it knows where it already sits.
        expect(run.rows).toEqual([{ role: `user`, text: `do the thing`, sentAt: 1, run: run.id, rowId: ID }]);

        const followed = collect(`c-live`);
        push({ kind: `session`, sessionId: `s1` });
        push({ kind: `delta`, text: `a` });
        push({ kind: `done` });
        close();

        const { head, entries } = await followed;
        expect(head).toEqual({
            kind: `attached`,
            run: run.id,
            startedAt: run.startedAt,
            seq: 0,
            rows: [{ role: `user`, text: `do the thing`, sentAt: 1, run: run.id, rowId: ID }],
            unsent: true,
        });
        expect(entries).toEqual([
            { kind: `fact`, seq: 1, fact: { kind: `session`, sessionId: `s1` } },
            { kind: `patch`, seq: 2, patch: { op: `append`, row: { role: `assistant`, text: ``, openedAt: AT, run: run.id, rowId: ID } } },
            { kind: `patch`, seq: 3, patch: { op: `text`, index: 1, rowId: ID, text: `a` } },
        ]);
        expect(run.done).toBe(true);
        expect(run.rows).toEqual([
            { role: `user`, text: `do the thing`, sentAt: 1, run: run.id, rowId: ID },
            { role: `assistant`, text: `a`, openedAt: AT, run: run.id, rowId: ID },
        ]);
    });

    it(`hands a late attach the rows so far and the facts, then only what follows`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const run = started(startTurnRun(deps, turnFn, turn(`c-replay`), { opening }));
        push({ kind: `session`, sessionId: `s1` });
        push({ kind: `delta`, text: `a` });
        push({ kind: `delta`, text: `b` });
        await waitFor(() => expect(turnRunOf(deps.conversations, `c-replay`)!.rows[1]?.text).toBe(`ab`));

        const followed = collect(`c-replay`);
        push({ kind: `delta`, text: `c` });
        close();
        const { head, entries } = await followed;
        expect(head.seq).toBe(4);
        expect(head.rows).toEqual([
            { role: `user`, text: `do the thing`, sentAt: 1, run: run.id, rowId: ID },
            { role: `assistant`, text: `ab`, openedAt: AT, run: run.id, rowId: ID },
        ]);
        expect(entries).toEqual([
            { kind: `fact`, seq: 1, fact: { kind: `session`, sessionId: `s1` } },
            { kind: `patch`, seq: 5, patch: { op: `text`, index: 1, rowId: ID, text: `c` } },
        ]);
    });

    it(`ends a follower that stopped reading, and only that one, with the error the attach named, while the run goes on`, async () => {
        const { turnFn, push, close } = crankedTurn();
        startTurnRun(deps, turnFn, turn(`c-behind`), { opening });
        const stalled = turnRunOf(deps.conversations, `c-behind`)!.attach(() => new Error(`fell behind`));
        const reading = collect(`c-behind`);
        for (let index = 0; index <= MAX_BACKLOG_FRAMES; index += 1) {
            push({ kind: `delta`, text: `x` });
        }
        await waitFor(() => expect(turnRunOf(deps.conversations, `c-behind`)!.rows[1]?.text).toHaveLength(MAX_BACKLOG_FRAMES + 1));
        expect(turnRunOf(deps.conversations, `c-behind`)!.done).toBe(false);
        close();
        // Everything reached the reader; the stalled one holds nothing past the cut, and learns why when it reads.
        expect((await reading).entries).toHaveLength(MAX_BACKLOG_FRAMES + 2);
        await expect(stalled.entries.next()).rejects.toThrow(`fell behind`);
    });

    /* A long turn gathers facts by the hundred that nothing later replaces (each file it wrote leaves one, saying its
       draft is over), and every attach replays them. Counted against the follower's bound, the replay alone
       cut it before its first frame, and the cut read the follower it was building: nothing could follow that turn again.
       The chat sat idle under a card saying it ran, a message sent there was said into it and drawn nowhere, and the
       person sent it again (PostHog session 01a18343, 2026-10-28). */
    it(`lets a window follow a run that has gathered more facts than a follower's bound, and still bounds what lands after`, async () => {
        const { turnFn, push, close } = crankedTurn();
        startTurnRun(deps, turnFn, turn(`c-long`), { opening });
        const steps = MAX_BACKLOG_FRAMES * 2;
        for (let step = 0; step < steps; step += 1) {
            push({ kind: `file_draft`, callId: `call-${step}`, path: `a.md`, op: `write`, at: 0, text: ``, done: true });
        }
        // Folded in order, so once this is drawn every fact before it is the run's.
        push({ kind: `delta`, text: `a` });
        await waitFor(() => expect(turnRunOf(deps.conversations, `c-long`)!.rows[1]?.text).toBe(`a`));

        const run = turnRunOf(deps.conversations, `c-long`)!;
        const late = run.attach(() => new Error(`fell behind`));
        expect(late.head.rows.map((row) => row.text)).toEqual([`do the thing`, `a`]);
        const replayed: AttachEntry[] = [];
        for (let index = 0; index < steps; index += 1) {
            const next = await late.entries.next();
            if (next.done === true) {
                break;
            }
            replayed.push(next.value);
        }
        expect(replayed.map((entry) => (entry.kind === `fact` ? entry.fact.kind : entry.patch.op))).toEqual(
            Array.from({ length: steps }, () => `file_draft`),
        );

        // One that attaches and then reads nothing is still let go once what lands after its replay passes the bound,
        // while the one reading goes on.
        const stalled = run.attach(() => new Error(`fell behind`));
        const following = (async (): Promise<AttachEntry[]> => {
            const drained: AttachEntry[] = [];
            for await (const entry of late.entries) {
                drained.push(entry);
            }
            return drained;
        })();
        for (let index = 0; index <= MAX_BACKLOG_FRAMES; index += 1) {
            push({ kind: `delta`, text: `x` });
        }
        await waitFor(() => expect(run.rows[1]?.text).toHaveLength(MAX_BACKLOG_FRAMES + 2));
        close();
        expect((await following).filter((entry) => entry.kind === `patch`)).toHaveLength(MAX_BACKLOG_FRAMES + 1);
        await expect(stalled.entries.next()).rejects.toThrow(`fell behind`);
    });

    it(`ends a follower when it is cut from outside, whatever it had queued`, async () => {
        const { turnFn, push, close } = crankedTurn();
        startTurnRun(deps, turnFn, turn(`c-cut`), { opening });
        const followed = turnRunOf(deps.conversations, `c-cut`)!.attach(() => new Error(`fell behind`));
        push({ kind: `delta`, text: `a` });
        await waitFor(() => expect(turnRunOf(deps.conversations, `c-cut`)!.rows[1]?.text).toBe(`a`));
        followed.cut(new Error(`authorization revoked`));
        await expect(followed.entries.next()).rejects.toThrow(`authorization revoked`);
        expect(turnRunOf(deps.conversations, `c-cut`)!.metrics().followers).toBe(0);
        close();
    });

    it(`serves several concurrent followers: each gets every change from its own head on`, async () => {
        const { turnFn, push, close } = crankedTurn();
        startTurnRun(deps, turnFn, turn(`c-multi`), { opening });

        const first = collect(`c-multi`);
        push({ kind: `delta`, text: `a` });
        await waitFor(() => expect(turnRunOf(deps.conversations, `c-multi`)!.rows).toHaveLength(2));
        const second = collect(`c-multi`);
        push({ kind: `delta`, text: `b` });
        close();

        expect((await first).entries.map((entry) => entry.seq)).toEqual([1, 2, 3]);
        const late = await second;
        expect(late.head.rows[1]?.text).toBe(`a`);
        expect(late.entries.map((entry) => entry.seq)).toEqual([3]);
    });

    it(`lets a follower go when its connection aborts, while the run goes on`, async () => {
        const { turnFn, push, close } = crankedTurn();
        startTurnRun(deps, turnFn, turn(`c-abort`), { opening });
        const connection = new AbortController();
        const { entries } = turnRunOf(deps.conversations, `c-abort`)!.attach(() => new Error(`fell behind`), connection.signal);
        push({ kind: `delta`, text: `a` });
        await waitFor(() => expect(turnRunOf(deps.conversations, `c-abort`)!.rows).toHaveLength(2));
        connection.abort();
        const drained: AttachEntry[] = [];
        for await (const entry of entries) {
            drained.push(entry);
        }
        expect(drained.map((entry) => entry.seq)).toEqual([1, 2]);
        expect(turnRunOf(deps.conversations, `c-abort`)!.done).toBe(false);
        close();
    });

    it(`hands its raw frames to a listener from the moment it subscribes`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const run = started(startTurnRun(deps, turnFn, turn(`c-frames`)));
        const frames: AgentEvent[] = [];
        const listening = (async () => {
            for await (const event of run.frames()) {
                frames.push(event);
            }
        })();
        push({ kind: `delta`, text: `a` });
        push({ kind: `done` });
        close();
        await listening;
        expect(frames).toEqual([{ kind: `delta`, text: `a` }, { kind: `done` }]);
    });

    it(`exposes a settlement barrier that does not resolve on an intermediate frame`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const run = started(startTurnRun(deps, turnFn, turn(`c-wait`)));
        let settled = false;
        const waiting = run.waitUntilFinished().then(() => {
            settled = true;
        });

        push({ kind: `delta`, text: `still unwinding` });
        await waitFor(() => expect(run.rows).toHaveLength(1));
        expect(settled).toBe(false);

        close();
        await waiting;
        expect(settled).toBe(true);
    });

    it(`refuses a second start while the run is live, allows one after it settles`, async () => {
        const { turnFn, close } = crankedTurn();
        const first = started(startTurnRun(deps, turnFn, turn(`c-busy`)));
        expect(startTurnRun(deps, turnFn, turn(`c-busy`))).toBe(`busy`);

        close();
        await waitFor(() => expect(first.done).toBe(true));
        const { turnFn: nextTurnFn, close: closeNext } = crankedTurn();
        const second = started(startTurnRun(deps, nextTurnFn, turn(`c-busy`)));
        expect(second.id).not.toBe(first.id);
        expect(turnRunOf(deps.conversations, `c-busy`)!.id).toBe(second.id);
        closeNext();
    });

    it(`folds a thrown turn into a failure line and an abort into a stop`, async () => {
        const { turnFn, fail } = crankedTurn();
        startTurnRun(deps, turnFn, turn(`c-throw`), { opening });
        fail(new Error(`adapter exploded`));
        await waitFor(() => expect(turnRunOf(deps.conversations, `c-throw`)!.done).toBe(true));
        expect(turnRunOf(deps.conversations, `c-throw`)!.rows.at(-1)).toEqual({
            role: `notice`,
            text: `adapter exploded`,
            // A harness's own words, which nothing named: the unclassified kind, coded as a failure all the same.
            noticeCode: { code: `failed`, params: { message: `adapter exploded` } },
            openedAt: AT,
            run: turnRunOf(deps.conversations, `c-throw`)!.id,
            rowId: ID,
        });
        expect((await collect(`c-throw`)).entries).toEqual([{ kind: `fact`, seq: 2, fact: { kind: `error`, message: `adapter exploded` } }]);

        const { turnFn: abortFn, fail: abort } = crankedTurn();
        startTurnRun(deps, abortFn, turn(`c-abort`), { opening });
        abort(new DOMException(`aborted`, `AbortError`) as unknown as Error);
        await waitFor(() => expect(turnRunOf(deps.conversations, `c-abort`)!.done).toBe(true));
        expect(turnRunOf(deps.conversations, `c-abort`)!.rows.at(-1)).toEqual({
            role: `notice`,
            text: `Stopped.`,
            noticeCode: { code: `stopped` },
            openedAt: AT,
            run: turnRunOf(deps.conversations, `c-abort`)!.id,
            rowId: ID,
        });
        expect((await collect(`c-abort`)).entries).toEqual([]);
    });

    it(`freezes a card the stop caught pending, before the stop's own line`, async () => {
        const { turnFn, push, fail } = crankedTurn();
        startTurnRun(deps, turnFn, turn(`c-park-stop`), { opening });
        push({ kind: `question`, requestId: `q1`, questions: [] });
        await waitFor(() => expect(turnRunOf(deps.conversations, `c-park-stop`)!.rows).toHaveLength(2));
        fail(new DOMException(`aborted`, `AbortError`) as unknown as Error);
        await waitFor(() => expect(turnRunOf(deps.conversations, `c-park-stop`)!.done).toBe(true));
        const parkStop = turnRunOf(deps.conversations, `c-park-stop`)!;
        expect(parkStop.rows.slice(1)).toEqual([
            { role: `assistant`, text: ``, openedAt: AT, question: { requestId: `q1`, questions: [], status: `cancelled` }, run: parkStop.id, rowId: ID },
            { role: `notice`, text: `Stopped.`, noticeCode: { code: `stopped` }, openedAt: AT, run: parkStop.id, rowId: ID },
        ]);
    });

    it(`takes a note the daemon writes, as a row every follower sees`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const run = started(startTurnRun(deps, turnFn, turn(`c-note`), { opening }));
        const followed = collect(`c-note`);
        push({ kind: `plan`, requestId: `p1`, text: `the plan` });
        await waitFor(() => expect(run.rows).toHaveLength(2));
        push({ kind: `resolved`, requestId: `p1`, reply: { kind: `plan`, requestId: `p1`, approve: true } });
        await waitFor(() => expect(run.rows[1]?.plan?.status).toBe(`approved`));
        run.note({ role: `notice`, text: `The turn resumed.` });
        close();
        expect((await followed).entries.slice(-3)).toEqual([
            {
                kind: `patch`,
                seq: 3,
                patch: {
                    op: `replace`,
                    index: 1,
                    rowId: ID,
                    row: { role: `assistant`, text: ``, openedAt: AT, plan: { requestId: `p1`, text: `the plan`, status: `approved` }, run: run.id, rowId: ID },
                },
            },
            {
                kind: `patch`,
                seq: 4,
                patch: { op: `append`, row: { role: `notice`, text: `Plan approved.`, noticeCode: { code: `planApproved` }, openedAt: AT, run: run.id, rowId: ID } },
            },
            { kind: `patch`, seq: 5, patch: { op: `append`, row: { role: `notice`, text: `The turn resumed.`, openedAt: AT, run: run.id, rowId: ID } } },
        ]);
    });

    it(`records plan feedback once, with no answer invented for an unmatched or cancelled card`, async () => {
        const { turnFn, close } = crankedTurn();
        const run = started(startTurnRun(deps, turnFn, turn(`c-plan-feedback`), { opening }));
        run.push({ kind: `plan`, requestId: `p1`, text: `the plan` });
        const answer: AgentEvent = {
            kind: `resolved`,
            requestId: `p1`,
            reply: { kind: `plan`, requestId: `p1`, approve: false, feedback: `smaller steps` },
        };
        run.push(answer);
        run.push(answer);
        run.push({ kind: `resolved`, requestId: `missing`, reply: { kind: `plan`, requestId: `missing`, approve: false, feedback: `not sent` } });
        run.push({ kind: `plan`, requestId: `p2`, text: `another plan` });
        run.push({ kind: `resolved`, requestId: `p2` });
        close();
        await run.waitUntilFinished();

        expect(run.rows).toEqual([
            { role: `user`, text: `do the thing`, sentAt: 1, run: run.id, rowId: ID },
            { role: `assistant`, text: ``, openedAt: AT, plan: { requestId: `p1`, text: `the plan`, status: `rejected` }, run: run.id, rowId: ID },
            { role: `notice`, text: `Kept planning.`, noticeCode: { code: `keptPlanning` }, openedAt: AT, run: run.id, rowId: ID },
            { role: `user`, text: `smaller steps`, sentAt: AT, run: run.id, rowId: ID },
            { role: `assistant`, text: ``, openedAt: AT, plan: { requestId: `p2`, text: `another plan`, status: `cancelled` }, run: run.id, rowId: ID },
        ]);
    });

    it(`drops a finished run after retention: attach then finds nothing`, async () => {
        jest.useFakeTimers();
        try {
            const { turnFn, close } = crankedTurn();
            startTurnRun(deps, turnFn, turn(`c-retain`));
            close();
            await waitFor(() => expect(turnRunOf(deps.conversations, `c-retain`)!.done).toBe(true));

            jest.advanceTimersByTime(45_000);
            expect(turnRunOf(deps.conversations, `c-retain`)).toEqual(expect.any(Object));
            jest.advanceTimersByTime(20_000);
            expect(turnRunOf(deps.conversations, `c-retain`)).toBeUndefined();
        } finally {
            jest.useRealTimers();
        }
    });

    it(`finishes transcript preparation before invoking the provider`, async () => {
        let release!: () => void;
        const before = new Promise<void>((resolve) => {
            release = resolve;
        });
        let invoked = false;
        const run = started(
            startTurnRun(
                deps,
                async function* () {
                    invoked = true;
                    yield { kind: `done` };
                },
                turn(`c-before`),
                { before },
            ),
        );

        await Promise.resolve();
        expect(invoked).toBe(false);
        release();
        await waitFor(() => expect(run.done).toBe(true));
        expect(invoked).toBe(true);
    });

    it(`hands the settled rows and the steered positions to the transcript sink`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const transcript = jest.fn(async () => true);
        const run = started(startTurnRun(deps, turnFn, turn(`c-sink`), { opening, transcript }));
        push({ kind: `delta`, text: `a` });
        push({ kind: `steer`, text: `and`, sentAt: 2 });
        close();
        await waitFor(() => expect(transcript).toHaveBeenCalledTimes(1));
        // The run rides into the record with its rows: a run stays attachable for a while after it settles, and a
        // window that redrew from the record has to recognise those rows when its head arrives.
        expect(transcript).toHaveBeenCalledWith(
            [
                { role: `user`, text: `do the thing`, sentAt: 1, run: run.id, rowId: ID },
                { role: `assistant`, text: `a`, openedAt: AT, run: run.id, rowId: ID },
                { role: `user`, text: `and`, sentAt: 2, run: run.id, rowId: ID },
            ],
            [2],
        );
    });

    // A turn refused before it ran is not a turn: its message is back in the composer, so writing the pair down would
    // put those same words in the conversation once per press. Nothing at all reaches the record.
    it(`writes no record for a turn that was refused before it ran`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const transcript = jest.fn(async () => true);
        const run = started(startTurnRun(deps, turnFn, turn(`c-unrun`), { opening, transcript }));
        push({ kind: `error`, code: `sandbox-memory-low`, message: `Not enough sandbox memory to start this turn.` });
        close();

        await waitFor(() => expect(run.done).toBe(true));
        expect(transcript).not.toHaveBeenCalled();
        // The refusal still stands on the live run, so the press that failed says why; only the message is gone.
        expect(run.rows.map((row) => row.role)).toEqual([`notice`]);
    });

    // The bug this exists for: a fix press the sandbox started itself was turned away for memory, and its prompt went
    // with the refusal, because no composer anywhere held a copy to hand back. Whoever keeps the turn keeps the words.
    describe(`a turn turned away at the door that no sender keeps`, () => {
        const REFUSAL = { kind: `error`, code: `sandbox-memory-low`, message: `Sandbox memory is low.` } as const satisfies AgentEvent;

        it(`keeps its message, records it, and hands the turn over to be held`, async () => {
            const { turnFn, push, close } = crankedTurn();
            const transcript = jest.fn(async () => true);
            const held: { conversationId: string; run: string }[] = [];
            const run = started(
                startTurnRun(deps, turnFn, turn(`c-kept`), {
                    opening,
                    transcript,
                    holdTurnedAway: ({ input, run: refused }) => void held.push({ conversationId: input.conversationId, run: refused }),
                }),
            );
            const followed = collect(`c-kept`);
            push(REFUSAL);
            close();

            const { entries } = await followed;
            expect(held).toEqual([{ conversationId: `c-kept`, run: run.id }]);
            // Said on the fact itself, so an attached window knows the sandbox, not its composer, has the words.
            expect(entries).toContainEqual(expect.objectContaining({ kind: `fact`, fact: { ...REFUSAL, held: { ran: false } } }));
            await waitFor(() => expect(transcript).toHaveBeenCalledTimes(1));
            expect(run.rows).toEqual([
                { role: `user`, text: `do the thing`, sentAt: 1, run: run.id, rowId: ID },
                expect.objectContaining({ role: `notice`, noticeAction: `sendAnyway`, sandboxHeld: true, run: run.id }),
            ]);

            // A refusal after the turn had spoken ended a turn that happened: there is nothing to hold for a press.
            const spoke = crankedTurn();
            const late = started(
                startTurnRun(deps, spoke.turnFn, turn(`c-spoke`), {
                    opening,
                    holdTurnedAway: ({ input }) => void held.push({ conversationId: input.conversationId, run: `` }),
                }),
            );
            spoke.push({ kind: `delta`, text: `on it` });
            spoke.push(REFUSAL);
            spoke.close();
            await waitFor(() => expect(late.done).toBe(true));
            expect(held.map((entry) => entry.conversationId)).toEqual([`c-kept`]);
        });
    });

    // A fleet whose journal rows are recorded as they are written, over the real store on an in-memory database, and
    // the turn body as streamAgent opens one: `begin` claims the conversation before any frame goes out.
    const journalledFleet = (putTurn: (entry: JournalledTurn) => void = () => undefined) => {
        const store = fleetStoreOver(openConversationsDb(IN_MEMORY));
        const writes: string[] = [];
        const entries: JournalledTurn[] = [];
        const fleet = memoryFleet({
            ...store,
            journal: {
                putTurn: (entry) => {
                    putTurn(entry);
                    store.journal.putTurn(entry);
                    entries.push(entry);
                    writes.push(entry.sessionId === undefined ? `record` : `record:${entry.sessionId}`);
                },
                deleteTurn: (conversationId) => {
                    store.journal.deleteTurn(conversationId);
                    writes.push(`clear:${conversationId}`);
                },
            },
        });
        const journalDeps = { conversations: fleet.conversations, events: createDomainEvents(() => {}) };
        const beginning = (body: TurnStarter["stream"]): TurnStarter["stream"] =>
            async function* (input, signal) {
                const conversationId = input.conversationId ?? ``;
                await fleet.conversations.send(conversationId, {
                    kind: `begin`,
                    turn: { conversationId, isolated: false, prompt: input.prompt, profile: {} },
                }).settled;
                yield* body(input, signal);
                await fleet.conversations.send(conversationId, { kind: `settle` }).settled;
            };
        return { store, writes, entries, journalDeps, beginning, conversations: fleet.conversations };
    };

    it(`journals the in-flight turn with the entry that opens it, folds in its session, and clears it last`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const { writes, journalDeps, beginning, conversations } = journalledFleet();
        startTurnRun(journalDeps, beginning(turnFn), turn(`c-journal`), { journalled: true });

        push({ kind: `session`, sessionId: `sess-7` });
        push({ kind: `done` });
        close();
        await waitFor(() => expect(turnRunOf(conversations, `c-journal`)!.done).toBe(true));

        await waitFor(() => expect(writes).toEqual([`record`, `record:sess-7`, `clear:c-journal`]));
    });

    // 2026-12-22: an approved action's one-line summary (up to 200 characters) was its turn's title, and the journal's
    // reader refuses a title past 80, so those turns were the ones a restart would have lost.
    it(`journals a turn the daemon named at length as one the next boot can read`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const { entries, journalDeps, beginning, conversations } = journalledFleet();
        const title = `Message @noiceninja on X: invite to a Shinobi Society fight Short against @lopez_gillopez`;
        startTurnRun(journalDeps, beginning(turnFn), { ...turn(`c-long-title`), title }, { journalled: true });
        push({ kind: `done` });
        close();
        await waitFor(() => expect(turnRunOf(conversations, `c-long-title`)!.done).toBe(true));

        const [entry] = entries;
        expect(AgentTurnSchema.safeParse(entry?.turn).error).toBeUndefined();
        expect(entry?.turn.title).toBe(clipTitle(title));
    });

    it(`clears the entry for a FAILED turn too: only a turn nobody saw the end of deserves resuming`, async () => {
        const { turnFn, fail } = crankedTurn();
        const { writes, journalDeps, beginning, conversations } = journalledFleet();
        startTurnRun(journalDeps, beginning(turnFn), turn(`c-journal-fail`), { journalled: true });
        fail(new Error(`adapter exploded`));
        await waitFor(() => expect(turnRunOf(conversations, `c-journal-fail`)!.done).toBe(true));

        await waitFor(() => expect(writes).toEqual([`record`, `clear:c-journal-fail`]));
    });

    it(`does not clear the recovery journal until the transcript append has committed`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const { writes, journalDeps, beginning } = journalledFleet();
        let commit!: () => void;
        const transcript = jest.fn(
            () =>
                new Promise<boolean>((resolve) => {
                    commit = () => resolve(true);
                }),
        );
        startTurnRun(journalDeps, beginning(turnFn), turn(`c-transcript-commit`), { journalled: true, transcript });
        push({ kind: `done` });
        close();

        await waitFor(() => expect(transcript).toHaveBeenCalledTimes(1));
        expect(writes).toEqual([`record`]);
        commit();
        await waitFor(() => expect(writes).toEqual([`record`, `clear:c-transcript-commit`]));
    });

    it(`a turn started while the one before it still writes its transcript keeps its journal row: an ended run clears only its own`, async () => {
        const first = crankedTurn();
        const { writes, journalDeps, beginning } = journalledFleet();
        let commit!: () => void;
        const transcript = jest.fn(
            () =>
                new Promise<boolean>((resolve) => {
                    commit = () => resolve(true);
                }),
        );
        const settled: string[] = [];
        journalDeps.events.subscribe(`run.settled`, ({ conversationId }) => void settled.push(conversationId));
        startTurnRun(journalDeps, beginning(first.turnFn), turn(`c-next`), { journalled: true, transcript });
        first.push({ kind: `done` });
        first.close();
        await waitFor(() => expect(transcript).toHaveBeenCalledTimes(1));

        // The first run is over and its transcript not yet down: the conversation's next turn may start, and files its row.
        const second = crankedTurn();
        started(startTurnRun(journalDeps, beginning(second.turnFn), turn(`c-next`), { journalled: true }));
        await waitFor(() => expect(writes).toEqual([`record`, `record`]));
        commit();
        await waitFor(() => expect(settled).toEqual([`c-next`]));

        // The first run's clear came and went; the second's row stands, and keeps being written through.
        second.push({ kind: `session`, sessionId: `sess-2` });
        await waitFor(() => expect(writes).toEqual([`record`, `record`, `record:sess-2`]));
        second.push({ kind: `done` });
        second.close();
        await waitFor(() => expect(writes).toEqual([`record`, `record`, `record:sess-2`, `clear:c-next`]));
    });

    // A run's log as it is opened, written and closed, held in memory (sessions/run-log.ts writes the real one).
    interface HeardLog {
        head: RunLogHead | undefined;
        readonly patches: TranscriptPatch[];
        flushes: number;
        closed: boolean | undefined;
    }
    const heardLog = () => {
        const heard: HeardLog = { head: undefined, patches: [], flushes: 0, closed: undefined };
        const log = (head: RunLogHead): RunLog => {
            heard.head = head;
            return {
                append: (patches) => void heard.patches.push(...patches),
                flush: async () => void (heard.flushes += 1),
                close: async (recorded) => void (heard.closed = recorded),
            };
        };
        return { heard, log };
    };

    // The rows a run draws go to disk as it draws them, so a death mid-turn leaves them for the boot to record.
    it(`writes a journalled run's rows to its log as it draws them, and takes the log away once the record has them`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const { journalDeps, beginning, conversations } = journalledFleet();
        const { heard, log } = heardLog();
        const transcript = jest.fn(async () => true);
        startTurnRun(journalDeps, beginning(turnFn), turn(`c-logged`), { journalled: true, transcript, log });
        push({ kind: `delta`, text: `halfway` });
        const run = turnRunOf(conversations, `c-logged`)!;
        await waitFor(() => expect(heard.patches.some((patch) => patch.op === `text` && patch.text === `halfway`)).toBe(true));
        expect(heard.head).toMatchObject({ run: run.id, startedAt: run.startedAt });
        // A card parks the turn: what it drew goes to disk at once rather than on the next tick.
        push({ kind: `question`, requestId: `r-q`, questions: [{ question: `which?`, header: `Pick`, multiSelect: false, options: [] }] });
        await waitFor(() => expect(heard.flushes).toBeGreaterThan(0));
        push({ kind: `resolved`, requestId: `r-q` });
        push({ kind: `done` });
        close();
        await waitFor(() => expect(heard.closed).toBe(true));
    });

    it(`keeps no log for a run the journal does not hold`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const { journalDeps, beginning, conversations } = journalledFleet();
        const log = jest.fn(() => NO_RUN_LOG);
        startTurnRun(journalDeps, beginning(turnFn), turn(`c-unlogged`), { journalled: false, log });
        push({ kind: `done` });
        close();
        await waitFor(() => expect(turnRunOf(conversations, `c-unlogged`)!.done).toBe(true));
        expect(log).not.toHaveBeenCalled();
    });

    // A record that refused the settled rows used to cost the turn: the journal let it go all the same.
    it(`keeps a turn whose record refused it journalled as settled, and its log for whoever writes the record next`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const { entries, writes, journalDeps, beginning } = journalledFleet();
        const { heard, log } = heardLog();
        const transcript = jest.fn(async () => false);
        startTurnRun(journalDeps, beginning(turnFn), turn(`c-refused`), { journalled: true, transcript, log });
        push({ kind: `delta`, text: `shipped` });
        push({ kind: `done` });
        close();
        await waitFor(() => expect(entries.at(-1)).toMatchObject({ run: { rows: expect.any(Array), settled: true } }));
        expect(writes).not.toContain(`clear:c-refused`);
        // Kept, not taken away: the next writer of this conversation's record writes these rows first.
        expect(heard.closed).toBe(false);
    });

    // A card can be raised outside the turn generator, onto the run itself; a restart must find it all the same. A gate's
    // ask is a need, which outlives a restart by its own record: its card is drawn from there and never journalled.
    it(`journals a card pushed onto the run and takes it off when it resolves, and leaves a need's card to the need`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const { entries, journalDeps, beginning, conversations } = journalledFleet();
        startTurnRun(journalDeps, beginning(turnFn), turn(`c-gated`), { journalled: true });
        push({ kind: `session`, sessionId: `sess-g` });
        await waitFor(() => expect(entries.at(-1)?.sessionId).toBe(`sess-g`));
        const run = turnRunOf(conversations, `c-gated`)!;
        const card = { kind: `permission`, toolName: `Bash`, title: `Run it?` } as const;
        run.push({ ...card, requestId: `r-child` });
        expect(entries.at(-1)?.parked?.map((parked) => parked.requestId)).toEqual([`r-child`]);
        run.push({ ...card, requestId: `need-a1b2c` });
        expect(entries.at(-1)?.parked?.map((parked) => parked.requestId)).toEqual([`r-child`]);
        run.push({ kind: `resolved`, requestId: `r-child` });
        expect(entries.at(-1)?.parked).toBeUndefined();
        push({ kind: `done` });
        close();
        await waitFor(() => expect(run.done).toBe(true));
    });

    it(`journals a raised card, keeps the session beside it, and takes the card back off when it resolves`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const { entries, journalDeps, beginning, conversations } = journalledFleet();
        startTurnRun(journalDeps, beginning(turnFn), turn(`c-parked`), { journalled: true });

        push({ kind: `session`, sessionId: `sess-3` });
        push({ kind: `plan`, requestId: `r-plan`, text: `the plan` });
        push({ kind: `question`, requestId: `r-q`, questions: [{ question: `which?`, header: `Pick`, multiSelect: false, options: [] }] });
        // Handover cards are never journalled: both die with the container, so there is nothing to restore them to.
        push({ kind: `browser_help`, requestId: `r-b`, session: `b-1`, account: `acc`, message: `captcha` });
        push({ kind: `terminal_help`, requestId: `r-t`, session: `agent-t1`, message: `type the one-time password` });
        push({ kind: `resolved`, requestId: `r-plan` });
        push({ kind: `done` });
        close();
        await waitFor(() => expect(turnRunOf(conversations, `c-parked`)!.done).toBe(true));

        const parked = entries.map((entry) => ({ session: entry.sessionId, cards: (entry.parked ?? []).map((card) => card.requestId) }));
        expect(parked).toEqual([
            { session: undefined, cards: [] }, // opening write, with the entry
            { session: `sess-3`, cards: [] },
            { session: `sess-3`, cards: [`r-plan`] },
            { session: `sess-3`, cards: [`r-plan`, `r-q`] },
            { session: `sess-3`, cards: [`r-q`] }, // the plan resolved; the question still stands
        ]);
    });

    it(`a journal rewrite that throws cannot break the turn`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const { journalDeps, beginning } = journalledFleet((entry) => {
            if (entry.sessionId !== undefined) {
                throw new Error(`disk full`);
            }
        });
        startTurnRun(journalDeps, beginning(turnFn), turn(`c-journal-broken`), { journalled: true });

        const followed = collect(`c-journal-broken`, journalDeps.conversations);
        push({ kind: `session`, sessionId: `sess-9` });
        push({ kind: `done` });
        close();
        expect((await followed).entries).toEqual([{ kind: `fact`, seq: 1, fact: { kind: `session`, sessionId: `sess-9` } }]);
    });

    it(`a turn that never began writes no journal row, and leaves none held for the next begin`, async () => {
        const { turnFn, close } = crankedTurn();
        const { writes, journalDeps, conversations } = journalledFleet();
        startTurnRun(journalDeps, turnFn, turn(`c-never`), { journalled: true });
        close();
        await waitFor(() => expect(turnRunOf(conversations, `c-never`)!.done).toBe(true));

        await conversations.send(`c-never`, { kind: `begin`, turn: { conversationId: `c-never`, isolated: false, prompt: `later`, profile: {} } })
            .settled;
        expect(writes).toEqual([]);
    });

    const domainRefusals = [
        ["unprivileged", async (): Promise<AgentDomainPolicy> => ({ agentDomain: "unprivileged" }), AGENT_DOMAIN_NOT_READY],
        ["unreadable protected", async (): Promise<AgentDomainPolicy> => { throw new Error("protected policy is unreadable"); }, "protected policy is unreadable"],
    ] as const;

    it.each(domainRefusals)("the real %s domain-policy refusal retracts an unexecuted run instead of recording a failure", async (name, get, message) => {
        const { writes, journalDeps, conversations } = journalledFleet();
        const policyRead = jest.fn(get);
        // No placement, provider, runtime, title helper or resource seam is supplied: reaching any of them throws.
        const services = unstubbed<Services>("services", {
            agentDomainPolicy: unstubbed<Services["agentDomainPolicy"]>("agentDomainPolicy", { get: policyRead }),
            // The daemon's own issuer over the same protected read, as composition.ts builds it.
            agentExecution: createAgentExecutionService(policyRead),
        });
        const conversationId = `c-domain-${name}`;
        const transcript = jest.fn(async () => true);
        const settled: DomainEventMap["run.settled"][] = [];
        journalDeps.events.subscribe("run.settled", (event) => void settled.push(event));
        const run = started(startTurnRun(
            journalDeps,
            (input, signal) => streamAgent(services, input, signal),
            { ...turn(conversationId), isolated: true, attachments: ["draft.txt", "diagram.png"] },
            {
                journalled: true,
                opening: () => [{ role: "user", text: "do the thing", sentAt: 1, attachments: ["draft.txt", "diagram.png"] }],
                transcript,
            },
        ));
        const frames: AgentEvent[] = [];
        for await (const frame of run.frames()) {
            frames.push(frame);
        }
        await waitFor(() => expect(settled).toHaveLength(1));

        expect(frames).toEqual([
            { kind: "error", code: "agent-domain-refused", message },
            { kind: "done" },
        ]);
        expect(policyRead).toHaveBeenCalledTimes(1);
        expect(run.done).toBe(true);
        expect(run.ranNothing).toBe(true);
        expect(run.rows).toEqual([{
            role: "notice",
            text: `${message} Not delivered: held for you to send again.`,
            noticeCode: { code: "undelivered", params: { message, error: "agent-domain-refused" } },
            openedAt: AT,
            run: run.id,
            rowId: ID,
        }]);
        expect(transcript).not.toHaveBeenCalled();
        expect(writes).toEqual([]);
        // Even opening this conversation later cannot flush an unseen refusal into its execution journal.
        await conversations.send(conversationId, { kind: "begin", turn: { conversationId, isolated: false, prompt: "later", profile: {} } }).settled;
        expect(writes).toEqual([]);
    });

    it(`caches each provider's published commands so a conversation that hasn't run a turn can read them`, async () => {
        resetCommands();
        const { turnFn, push, close } = crankedTurn();
        startTurnRun(deps, turnFn, { ...turn(`c-commands`), agent: `codex`, harness: `native` });

        const followed = collect(`c-commands`);
        push({ kind: `commands`, items: [{ name: `review`, description: `Review a PR` }] });
        // Later commands list replaces the earlier one wholesale.
        push({ kind: `commands`, items: [{ name: `deploy`, description: `Ship it` }] });
        push({ kind: `done` });
        close();
        await followed;

        expect(commandsOf(`codex`)).toEqual([{ name: `deploy`, description: `Ship it` }]);
        // Keyed by the loop's own list: native Codex keeps its own, and nothing landed under Claude Code's.
        expect(commandsOf(`claude`)).toEqual([]);
    });

    // It is the Claude Code CLI that reads the slash, whichever provider it serves, so its list is filed as its own.
    it(`files a Claude Code loop's commands as Claude Code's, whichever provider the turn serves`, async () => {
        resetCommands();
        const { turnFn, push, close } = crankedTurn();
        startTurnRun(deps, turnFn, { ...turn(`c-routed`), agent: `codex`, harness: `claude-code` });

        const followed = collect(`c-routed`);
        push({ kind: `commands`, items: [{ name: `code-review`, description: `Review the diff` }] });
        push({ kind: `done` });
        close();
        await followed;

        expect(commandsOf(`claude`)).toEqual([{ name: `code-review`, description: `Review the diff` }]);
        expect(commandsOf(`codex`)).toEqual([]);
    });
});

// Every row a run draws has one id, the same on the attach head, on every patch that changes it, on the rows the record
// takes, and on a run carried on after a restart: what lets a reader update the row it holds instead of guessing.
describe(`a run's row ids`, () => {
    const replayed = (head: AttachHead, entries: readonly AttachEntry[]): TranscriptRow[] =>
        entries.reduce<TranscriptRow[]>((rows, entry) => (entry.kind === `patch` ? applyTranscriptPatch(rows, entry.patch) : rows), [...head.rows]);
    const patchesOf = (entries: readonly AttachEntry[]): TranscriptPatch[] => entries.flatMap((entry) => (entry.kind === `patch` ? [entry.patch] : []));

    it(`names each row once, the same on the head, every patch and the settled rows, and lets a dropped row's id go`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const run = started(startTurnRun(deps, turnFn, turn(`c-ids`), { opening }));
        const followed = collect(`c-ids`);
        push({ kind: `delta`, text: `a` });
        push({ kind: `plan`, requestId: `p1`, text: `the plan` });
        push({ kind: `resolved`, requestId: `p1`, reply: { kind: `plan`, requestId: `p1`, approve: true } });
        push({ kind: `done` });
        close();
        const { head, entries } = await followed;
        const patches = patchesOf(entries);
        // Every patch names its row: an append on the row it brings, every other change beside its index.
        for (const patch of patches) {
            expect(patch.op === `append` ? patch.row.rowId : patch.rowId).toEqual(expect.any(String));
        }
        expect(patches.some((patch) => patch.op === `replace`)).toBe(true);
        const ids = run.rows.map((row) => row.rowId);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids[0]).toBe(head.rows[0]?.rowId);
        // The head and the patches folded by a reader's own reducer give the run's rows, ids and all: the ids stayed
        // aligned with the rows through every change.
        expect(replayed(head, entries)).toEqual([...run.rows]);
        // Each change names the very row its index points at as it lands, so a reader finding rows by id finds the same one.
        patches.reduce<TranscriptRow[]>((rows, patch) => {
            if (patch.op !== `append`) {
                expect(patch.rowId).toBe(rows[patch.index]?.rowId);
            }
            return applyTranscriptPatch(rows, patch);
        }, [...head.rows]);
    });

    it(`lets a dropped row's id go with it, and names the rows after it rightly`, async () => {
        const run = new TurnRun(opening());
        const [opened] = run.rows;
        const { entries } = run.attach(() => new Error(`fell behind`));
        // Turned away at the door: the fold takes the user's bubble back (its queue keeps the words) and says why.
        run.push({ kind: `error`, code: `sandbox-memory-low`, message: `Not enough sandbox memory to start this turn.` });
        run.finish();
        run.recordedNow();
        const patches: TranscriptPatch[] = [];
        for await (const entry of entries) {
            if (entry.kind === `patch`) {
                patches.push(entry.patch);
            }
        }
        expect(patches[0]).toEqual({ op: `drop`, index: 0, rowId: opened?.rowId });
        expect(run.rows).toHaveLength(1);
        expect(run.rows[0]?.rowId).toEqual(expect.any(String));
        expect(run.rows[0]?.rowId).not.toBe(opened?.rowId);
    });

    it(`keeps the ids a run carried on after a restart drew under, and names an opening row that had none`, () => {
        const { turnFn } = crankedTurn();
        const continues = {
            id: `run-carried`,
            startedAt: 1,
            rows: [{ role: `user` as const, text: `do the thing`, sentAt: 1, rowId: `kept-user` }, { role: `assistant` as const, text: `half`, rowId: `kept-reply` }],
        };
        const run = started(startTurnRun(deps, turnFn, turn(`c-ids-carried`), { continues }));
        expect(run.rows.map((row) => row.rowId)).toEqual([`kept-user`, `kept-reply`]);
        const fresh = started(startTurnRun(deps, crankedTurn().turnFn, turn(`c-ids-fresh`), { opening }));
        expect(fresh.rows[0]?.rowId).toEqual(expect.any(String));
    });
});

describe(`a run on an archived conversation`, () => {
    // Every run is refused before it exists, so no row, record or transcript is left; a person's door reopens the
    // conversation first (clearArchived), and then it starts.
    it(`is refused before it exists, and starts once a person's door has reopened it`, async () => {
        const fleet = memoryFleet();
        const filedDeps = { conversations: fleet.conversations, events: createDomainEvents(() => {}) };
        await beginTurn(fleet.conversations, { conversationId: `c-filed`, isolated: false, prompt: `go`, profile: {} }, 1_000);
        await fleet.conversations.send(`c-filed`, { kind: `settle` }, 2_000).settled;
        await fleet.agents.setArchived([`c-filed`], 3_000);
        const transcript = jest.fn(async () => true);
        let invoked = 0;
        const body: TurnStarter["stream"] = async function* () {
            invoked += 1;
            yield { kind: `done` };
        };

        expect(startTurnRun(filedDeps, body, { ...turn(`c-filed`) }, { opening, transcript })).toBe(`archived`);
        expect(turnRunOf(fleet.conversations, `c-filed`)).toBeUndefined();

        await fleet.agents.clearArchived([`c-filed`]);
        const run = started(startTurnRun(filedDeps, body, turn(`c-filed`), { opening, transcript }));
        await waitFor(() => expect(run.done).toBe(true));
        expect(invoked).toBe(1);
        expect(transcript).toHaveBeenCalledTimes(1);
    });
});

describe(`the record`, () => {
    it(`is written before what waits on it goes on, though the run finished before it`, async () => {
        const { turnFn, push, close } = crankedTurn();
        let write: (() => void) | undefined;
        const writing = new Promise<void>((resolve) => {
            write = resolve;
        });
        const run = started(startTurnRun(deps, turnFn, turn(`c-record`), { opening, transcript: () => writing }));
        const order: string[] = [];
        void run.waitUntilFinished().then(() => order.push(`finished`));
        void run.waitUntilRecorded().then(() => order.push(`recorded`));
        push({ kind: `done` });
        close();
        await waitFor(() => expect(order).toEqual([`finished`]));
        write?.();
        await waitFor(() => expect(order).toEqual([`finished`, `recorded`]));
    });

    it(`keeps which artifacts its words name and which it left, looked up as the turn ends and told to whoever is watching`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const artifacts = [{ name: `plan.md`, path: `${ARTIFACTS_DIR}plan/plan.md` }];
        const left = [`${ARTIFACTS_DIR}plan/plan.md`, `${ARTIFACTS_DIR}plan/talk.mp4`];
        const recorded: (readonly TranscriptRow[])[] = [];
        const run = started(
            startTurnRun(deps, turnFn, turn(`c-names`), {
                opening,
                artifacts: {
                    named: async (rows) => rows.map((row) => (row.role === `assistant` && row.text !== `` ? artifacts : [])),
                    made: async () => left,
                },
                transcript: async (rows) => void recorded.push(rows),
            }),
        );
        const { head, entries } = run.attach(() => new Error(`fell behind`));
        push({ kind: `delta`, text: `See \`plan.md\`.` });
        push({ kind: `done` });
        close();
        let watched: TranscriptRow[] = [...head.rows];
        for await (const entry of entries) {
            watched = entry.kind === `patch` ? applyTranscriptPatch(watched, entry.patch) : watched;
        }
        expect(recorded[0]?.map((row) => row.artifacts)).toEqual([undefined, artifacts]);
        expect(recorded[0]?.map((row) => row.made)).toEqual([undefined, left]);
        expect(watched).toEqual([...(recorded[0] ?? [])]);
    });

    it(`is written with the names as they stand when looking them up fails`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const transcript = jest.fn(async () => {});
        const gone = (): Promise<never> => Promise.reject(new Error(`no folder`));
        const run = started(startTurnRun(deps, turnFn, turn(`c-names-fail`), { opening, artifacts: { named: gone, made: gone }, transcript }));
        push({ kind: `done` });
        close();
        await run.waitUntilRecorded();
        expect(transcript).toHaveBeenCalledTimes(1);
    });

    // A reader that asks the record for the run as its stream ends must find it there: `end` waits for the write.
    it(`ends its streams only once the run is on the record, a follower that came between included`, async () => {
        const { turnFn, push, close } = crankedTurn();
        let write: (() => void) | undefined;
        let written = false;
        const writing = new Promise<void>((resolve) => {
            write = () => {
                written = true;
                resolve();
            };
        });
        const run = started(startTurnRun(deps, turnFn, turn(`c-end-recorded`), { opening, transcript: () => writing }));
        const order: string[] = [];
        const early = collect(`c-end-recorded`).then((followed) => {
            order.push(written ? `ended, recorded` : `ended before the record`);
            return followed;
        });
        const frames = Array.fromAsync(run.frames()).then(() => order.push(written ? `frames ended, recorded` : `frames ended before the record`));
        push({ kind: `delta`, text: `done it` });
        push({ kind: `done` });
        close();
        // The stop barrier is the run's finish, as before: it does not wait on the record.
        await run.waitUntilFinished();
        expect(run.done).toBe(true);
        // Between the finish and the record: a follower that attaches now gets the whole run, then its end with the rest.
        const late = collect(`c-end-recorded`);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(order).toEqual([]);
        // What a transcript read names as still live: the record does not hold it yet.
        expect(run.onRecord).toBe(false);
        write?.();
        const [{ head: lateHead, entries: lateEntries }, { entries }] = await Promise.all([late, early, frames]);
        expect(order).toEqual([`ended, recorded`, `frames ended, recorded`]);
        expect(run.onRecord).toBe(true);
        expect(lateHead.rows.map((row) => row.text)).toEqual([`do the thing`, `done it`]);
        expect(lateEntries).toEqual([]);
        expect(entries.filter((entry) => entry.kind === `patch`)).toHaveLength(2);
        // Once recorded, an attach ends at once.
        expect((await collect(`c-end-recorded`)).entries).toEqual([]);
    });

    it(`ends its streams even when the record refused the run`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const run = started(startTurnRun(deps, turnFn, turn(`c-end-refused`), { opening, transcript: () => Promise.reject(new Error(`disk full`)) }));
        const followed = collect(`c-end-refused`);
        push({ kind: `done` });
        close();
        await followed;
        expect(run.done).toBe(true);
    });

    it(`is on it at once for a run that wrote nothing down`, async () => {
        const { turnFn, push, close } = crankedTurn();
        const run = started(startTurnRun(deps, turnFn, turn(`c-unrecorded`), { opening }));
        push({ kind: `done` });
        close();
        await run.waitUntilRecorded();
        expect(run.done).toBe(true);
    });
});

describe(`the settle notice`, () => {
    it(`carries the turn's run, its actor, its failure and its last words`, async () => {
        const heard: DomainEventMap["run.settled"][] = [];
        const stop = deps.events.subscribe("run.settled", (settled) => heard.push(settled));
        const { turnFn, push, close } = crankedTurn();
        const run = startTurnRun(
            deps,
            turnFn,
            { ...turn(`c-settle`), actor: `agent:parent-1`, speaker: { kind: `agent`, conversationId: `parent-1` } },
            { opening },
        );
        push({ kind: `delta`, text: `first thought` });
        push({ kind: `text_end` });
        push({ kind: `delta`, text: `Ported all 12 tests.` });
        push({ kind: `error`, message: `usage limit reached` });
        close();
        await waitFor(() => expect(heard).toHaveLength(1));
        stop();
        expect(heard[0]).toEqual({
            conversationId: `c-settle`,
            run: started(run).id,
            actor: `agent:parent-1`,
            speaker: { kind: `agent`, conversationId: `parent-1` },
            failure: `usage limit reached`,
            closing: `Ported all 12 tests.`,
        });
    });
});

// Every run says when it was accepted and when it ended, one line each: a Stop pressed before a turn was acknowledged
// once left nothing in the log to find under its conversation (2026-10-11).
describe(`a run's lifecycle lines`, () => {
    const logged = (): { lines: { fields: Record<string, unknown>; message: string }[]; logger: Pick<Logger, "info" | "warn"> } => {
        const lines: { fields: Record<string, unknown>; message: string }[] = [];
        const info = (fields: Record<string, unknown>, message: string): void => void lines.push({ fields, message });
        return { lines, logger: { info, warn: info } as unknown as Pick<Logger, "info" | "warn"> };
    };

    it(`says who started it as it is accepted, and how it ended with how long it took`, async () => {
        const { lines, logger } = logged();
        const { turnFn, push, close } = crankedTurn();
        const run = started(
            startTurnRun({ ...deps, logger }, turnFn, { ...turn(`c-lines`), agent: `codex`, harness: `native`, model: `gpt-x`, resume: `restart` }, { opening, attempts: 1 }),
        );
        expect(lines).toEqual([
            {
                message: `turn accepted`,
                fields: { conversationId: `c-lines`, run: run.id, startedBy: `auto-resume`, provider: `codex`, harness: `native`, model: `gpt-x`, attempts: 1, journalled: false },
            },
        ]);
        push({ kind: `error`, message: `usage limit reached` });
        push({ kind: `done` });
        close();
        await run.waitUntilRecorded();
        await waitFor(() => expect(lines.map((line) => line.message)).toContain(`turn ended`));
        expect(lines.at(-1)?.fields).toMatchObject({ conversationId: `c-lines`, run: run.id, outcome: `failed`, failure: `usage limit reached`, durationMs: expect.any(Number) });
    });

    it(`names a stop as a stop`, async () => {
        const { lines, logger } = logged();
        const turnFn: TurnStarter["stream"] = async function* () {
            yield* [];
            const aborted = new Error(`aborted`);
            aborted.name = `AbortError`;
            throw aborted;
        };
        const run = started(startTurnRun({ ...deps, logger }, turnFn, turn(`c-stop`), { opening }));
        await run.waitUntilRecorded();
        await waitFor(() => expect(lines.at(-1)?.fields).toMatchObject({ run: run.id, outcome: `stopped` }));
    });
});

describe(`who started a turn`, () => {
    it(`reads a re-run by its kind and anything else by who is speaking`, () => {
        expect(startedByOf({}, true)).toBe(`rehydrate`);
        expect(startedByOf({ resume: `restart` }, false)).toBe(`auto-resume`);
        expect(startedByOf({ resume: `limit` }, false)).toBe(`rerun:limit`);
        expect(startedByOf({ resume: `answered` }, false)).toBe(`answer`);
        expect(startedByOf({ speaker: { kind: `person`, email: `ada@example.com` } }, false)).toBe(`person`);
        expect(startedByOf({ speaker: { kind: `sandbox`, source: `watch` } }, false)).toBe(`sandbox:watch`);
        expect(startedByOf({}, false)).toBe(`sandbox`);
    });
});
