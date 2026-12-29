import { STATE_DIR } from "@intentic/constants";
import { type AgentEvent, type AttachFrame, isTurnFact } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { isAwaitingDecision, type TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { mentionPaths } from "@intentic/sandbox-contract/text/mentions";
import { RESUME_NOTES, resumeDisclosure, withoutResumeNote, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import type { MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import { TranscriptFold, userRow } from "@intentic/sandbox-contract/transcript-fold";
import { watch } from "vue";
import { advanceTimersByTimeAsync, waitFor, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import type { SandboxCallContext } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { Conversation } from "./conversation";
import { applyTurnEntry } from "./turnFacts";
import type { TurnContext, AttachHead } from "../../../client/sandbox/streams/turnStream";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { mirrorKey, mirrorKeyOf, persistable } from "../transcript/transcriptCache";
import { setRecordsSwitches } from "../../../client/sandbox/daemon/recordedSwitches";
import { snapshotTab } from "../tabs/tabSnapshot";
import type { PressedOn } from "../endings/pickUp";
import { providerAccounts } from "../../providers/providerAccounts";
import { turnDefaults } from "../run/turnDefaults";
import { resolvePrompt } from "../review/conflictResolution";
import { errands } from "../run/errands";
import {
    type ChatMessage,
    CONTINUATIONS,
    continuationFor,
    cutsAboveOf,
    dayMarksOf,
    foldsIntoTurn,
    forkCutsOf,
    isAcknowledgment,
    turnsOf,
} from "../transcript/transcript";

// How a call was aimed and paced, as the typed client hands it to a procedure.
interface CallOptions {
    readonly signal?: AbortSignal;
    readonly context?: SandboxCallContext;
}

// The daemon as this suite models it: one handler over each procedure's route name, since a turn's protocol spans
// several (start, attach, stop, reply) and a test swaps the whole of it at once. The box a call went to rides its context.
const { daemon } = { daemon: jest.fn<(procedure: string, input: unknown, options?: CallOptions) => Promise<unknown>>() };
// Each procedure a conversation calls, served by the model above; the answer is the model's to shape, so the client's
// own answer type is waived here and nowhere else.
const procedureOf =
    (name: string) =>
    (input: unknown, options?: CallOptions): never =>
        daemon(name, input, options) as never;
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({
        agent: {
            run: procedureOf(`agent.run`),
            attach: procedureOf(`agent.attach`),
            reply: procedureOf(`agent.reply`),
            stop: procedureOf(`agent.stop`),
            resume: procedureOf(`agent.resume`),
            queueResume: procedureOf(`agent.queueResume`),
            pick: procedureOf(`agent.pick`),
            switchAccount: procedureOf(`agent.switchAccount`),
            chooseHandoff: procedureOf(`agent.chooseHandoff`),
            rewind: procedureOf(`agent.rewind`),
        },
        agents: { place: procedureOf(`agents.place`), transcript: procedureOf(`agents.transcript`) },
    }),
}));
// Every procedure this conversation called at a given box, in order.
const proceduresAimedAt = (at: string | undefined): string[] =>
    daemon.mock.calls.filter(([, , options]) => options?.context?.at === at).map(([procedure]) => procedure);
// A refusal, in the daemon's words: the status's own fallback when it said none.
const daemonRefusal = (status: number, message = `Request failed (${status}).`): SandboxHttpError => new SandboxHttpError(status, message);
// A call's input as the daemon receives it: JSON, so nothing undefined arrives.
const wire = (input: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(input)) as Record<string, unknown>;

// Stubs useChat-catalog's reload so a model-invalid error doesn't pull in the whole chat store.
const loadProviderModelsMock = jest.fn(async () => {});
jest.doMock("../accounts/useChat-catalog", () => ({ loadProviderModels: loadProviderModelsMock }));

// turnDefaults is a module singleton; reseed before each test.
const seedTurnDefaults = (): void => {
    turnDefaults.models.value = { claude: `opus`, codex: ``, grok: `` };
    turnDefaults.provider.value = `claude`;
};

// The typewriter drains via requestAnimationFrame; run frames synchronously so deltas land immediately.
// Sends words nothing answers, through the resends' own waits.
const sendUnheard = async (conversation: Conversation, ...words: Parameters<Conversation["turn"]["send"]>): Promise<void> => {
    jest.useFakeTimers();
    try {
        const sending = conversation.turn.send(...words);
        await advanceTimersByTimeAsync(2_000);
        await sending;
    } finally {
        jest.useRealTimers();
    }
};

beforeEach(() => {
    runsMinted = 0;
    seedTurnDefaults();
    stubGlobal(`requestAnimationFrame`, (callback: FrameRequestCallback): number => {
        callback(0);
        return 0;
    });
    stubGlobal(`cancelAnimationFrame`, () => {});
});

afterEach(() => {
    unstubAllGlobals();
    jest.clearAllMocks();
    seedTurnDefaults();
    activeSandboxId.value = undefined;
});

// One attach frame as it comes off the wire: parsed afresh, never an object the fixture still holds.
const frameOf = (payload: unknown): AttachFrame => JSON.parse(JSON.stringify(payload)) as AttachFrame;

// Run id counter shared across every fake daemon in a test, so runs from different fakes get different ids; reset
// each test.
let runsMinted = 0;

// Models the daemon's turn protocol (ack, attach replay via TranscriptFold, stop/reply) behind the procedures above.
// `head`, a thunk read per attach, overrides a resumed run's id, prompt and start time.
interface LiveRun {
    readonly controller: ReadableStreamDefaultController<AttachFrame>;
    readonly fold: TranscriptFold;
    seq: number;
    readonly queue: AgentEvent[];
    // Stamped onto every row this run emits, head and patches alike, as TurnRun does (turn-runs.ts).
    readonly run: string;
}
const turnDaemon = (
    events: AgentEvent[],
    options?: {
        stayOpen?: boolean;
        head?: () => Partial<{ run: string; prompt: string; rows: TranscriptRow[]; startedAt: number }>;
        // What the daemon does with a message said while a run is live: into it, or into the queue behind it.
        midTurn?: `steered` | `queued`;
    },
): ((procedure: string, input: unknown, call?: CallOptions) => Promise<unknown>) => {
    // The turn the last `agent.run` asked for: the head's opening row is built from it.
    let requested: { readonly prompt: string; readonly attachments: readonly string[]; readonly messageId: string | undefined } | undefined;
    // A stop that landed after the ack and before the attach: the run is over by the time its head goes out.
    let stopRequested = false;
    let live: LiveRun | undefined;
    // One run per turn started, each under its own id: a turn served under a prior run's id would rebase onto its
    // rows and replace them.
    let runId = `r1`;
    // The run's fold once served: a second attach to the same run gets its accumulated rows, not the events replayed
    // again.
    let served: TranscriptFold | undefined;
    const startTurn = (): void => {
        runsMinted += 1;
        runId = `r${runsMinted}`;
        served = undefined;
        stopRequested = false;
    };
    const ok = (): Promise<{ ok: true }> => Promise.resolve({ ok: true });
    const started = (): Promise<MessageReceipt> => Promise.resolve({ delivered: `started`, run: runId });
    const emit = (state: LiveRun, patches: ReturnType<TranscriptFold[`apply`]>): void => {
        for (const patch of patches) {
            const stamped = patch.op === `append` || patch.op === `replace` ? { ...patch, row: { ...patch.row, run: state.run } } : patch;
            state.controller.enqueue(frameOf({ kind: `patch`, seq: (state.seq += 1), patch: stamped }));
        }
    };
    const end = (state: LiveRun, ending: `settled` | `stopped`): void => {
        live = undefined;
        emit(state, state.fold.finish(ending));
        state.controller.enqueue(frameOf({ kind: `end` }));
        state.controller.close();
    };
    // A stop names its turn: by run, by a message it carries, or whatever is live for a caller naming neither. A run
    // taken and not attached to yet is over by the time its head goes out.
    const stopNamed = (body: Record<string, unknown>): boolean => {
        const names = (run: string, messages: readonly (string | undefined)[]): boolean =>
            body[`live`] === true || body[`run`] === run || (typeof body[`messageId`] === `string` && messages.includes(body[`messageId`]));
        if (live !== undefined) {
            const named = names(
                live.run,
                live.fold.rows.map((row) => row.messageId),
            );
            if (named) {
                end(live, `stopped`);
            }
            return named;
        }
        stopRequested = requested !== undefined && names(runId, [requested.messageId]);
        return stopRequested;
    };
    // Stream the queued events until they run out, or a card parks the turn on the user.
    const serve = (state: LiveRun): void => {
        while (state.queue.length > 0) {
            const event = state.queue.shift()!;
            emit(state, state.fold.apply(event));
            if (isTurnFact(event)) {
                state.controller.enqueue(frameOf({ kind: `fact`, seq: (state.seq += 1), fact: event }));
            }
            const last = state.fold.rows.at(-1);
            if (last !== undefined && isAwaitingDecision(last) && !state.queue.some((next) => next.kind === `resolved`)) {
                return;
            }
        }
        if (stopRequested) {
            end(state, `stopped`);
        } else if (options?.stayOpen !== true) {
            end(state, `settled`);
        }
    };
    // A message said while a run is live goes into it, or waits in the queue behind it; otherwise it starts a turn.
    const said = (body: Record<string, unknown>): Promise<MessageReceipt> => {
        if (live !== undefined) {
            return Promise.resolve(options?.midTurn === `queued` ? { delivered: `queued` } : { delivered: `steered`, run: live.run });
        }
        startTurn();
        requested = {
            // A Continue carries no words: the daemon's own note opens the run (agent.routes, carryOnTurn).
            prompt: body[`continues`] === true ? RESUME_NOTES.continued : String(body[`prompt`] ?? ``),
            attachments: (body[`attachments`] as string[] | undefined) ?? [],
            messageId: body[`messageId`] as string | undefined,
        };
        return started();
    };
    return (procedure, input, call) => {
        const body = input === undefined ? undefined : wire(input);
        if (procedure === `agent.run`) {
            return said(body ?? {});
        }
        // Resume runs the held turn as a new turn on its own prompt copy, as letting a held queue go does with its
        // words; the head that follows opens its own run rather than replacing the refused attempt's rows.
        if (procedure === `agent.resume` || procedure === `agent.queueResume`) {
            startTurn();
            return Promise.resolve({ run: runId });
        }
        if (procedure === `agent.stop`) {
            return Promise.resolve({ stopped: stopNamed(body ?? {}) });
        }
        if (procedure === `agent.reply` && live !== undefined) {
            const state = live;
            const reply = body as unknown as AgentReply;
            const dismissed = reply.kind === `question` && reply.cancelled === true;
            if (dismissed) {
                emit(state, state.fold.note({ role: `notice`, text: `Question dismissed.` }));
            }
            emit(state, state.fold.apply({ kind: `resolved`, requestId: reply.requestId, reply }));
            if (reply.kind === `plan`) {
                emit(state, state.fold.note({ role: `notice`, text: reply.approve ? `Plan approved.` : `Kept planning.` }));
                if (!reply.approve && reply.feedback !== undefined && reply.feedback.trim().length > 0) {
                    emit(state, state.fold.note(userRow(reply.feedback, Date.now(), mentionPaths(reply.feedback))));
                }
            }
            if (dismissed) {
                end(state, `stopped`);
            } else {
                serve(state);
            }
            return ok();
        }
        if (procedure !== `agent.attach`) {
            return ok();
        }
        const overrides = options?.head?.() ?? {};
        const run = overrides.run ?? runId;
        const startedAt = overrides.startedAt ?? Date.now();
        const opening =
            overrides.rows ??
            (overrides.prompt === undefined
                ? openingOf(requested?.prompt ?? `hi`, startedAt, requested?.attachments ?? [], requested?.messageId)
                : openingOf(overrides.prompt, startedAt));
        const stream = new ReadableStream<AttachFrame>({
            start(controller) {
                // Re-attach to a served run: the head already carries its rows, so nothing is left to fold in.
                const replay = served === undefined;
                const fold = served ?? new TranscriptFold(opening);
                served = fold;
                controller.enqueue(
                    frameOf({ kind: `attached`, run, startedAt, seq: 0, rows: structuredClone(fold.rows).map((row) => ({ ...row, run })) }),
                );
                const state: LiveRun = { controller, fold, seq: 0, queue: replay ? [...events] : [], run };
                live = state;
                call?.signal?.addEventListener(`abort`, () => {
                    if (live === state) {
                        live = undefined;
                    }
                    controller.error(new DOMException(`aborted`, `AbortError`));
                });
                serve(state);
            },
        });
        return Promise.resolve(stream);
    };
};

// A run's opening rows, matching the daemon's openingRows (turn-transcript.ts): a resumed run opens on its notice,
// an answered park opens on the answer under a note, otherwise the prompt itself, under the id its sender gave it or
// one the daemon names.
const openingOf = (prompt: string, sentAt: number, attachments: readonly string[] = [], messageId = `m-daemon`): TranscriptRow[] => {
    const resume = resumeDisclosure(prompt);
    if (resume?.kind === `notice`) {
        return [{ role: `notice`, text: resume.text }];
    }
    const row = userRow(withoutResumeNote(prompt), sentAt, attachments, messageId);
    return [resume?.kind === `note` ? { ...row, notes: [resume.note] } : row];
};

// The head frame of an attach stream: the run's identity and its rows so far, each row carrying that identity.
const head = (overrides?: Partial<{ run: string; prompt: string; startedAt: number; seq: number; rows: TranscriptRow[] }>): AttachHead => {
    const run = overrides?.run ?? `r1`;
    const rows = overrides?.rows ?? openingOf(overrides?.prompt ?? `hi`, overrides?.startedAt ?? 0);
    return { kind: `attached`, run, startedAt: overrides?.startedAt ?? 0, seq: overrides?.seq ?? 0, rows: rows.map((row) => ({ ...row, run })) };
};

// Serves a run one frame at a time for tests that hold the stream open and feed it by hand; `head()` gives the
// rows at that moment, as a re-attach would be handed.
const liveRun = (
    overrides?: Parameters<typeof head>[0],
): { head: () => AttachHead; frames: (event: AgentEvent) => AttachFrame[]; ending: (ending: `settled` | `stopped`) => AttachFrame[] } => {
    const opening = head(overrides);
    const fold = new TranscriptFold(opening.rows);
    let seq = opening.seq;
    const patches = (changed: ReturnType<TranscriptFold[`apply`]>): AttachFrame[] =>
        changed.map((patch) => ({ kind: `patch`, seq: (seq += 1), patch }));
    return {
        head: () => ({ ...opening, seq, rows: [...structuredClone(fold.rows)] }),
        frames: (event) => {
            const frames = patches(fold.apply(event));
            if (isTurnFact(event)) {
                frames.push({ kind: `fact`, seq: (seq += 1), fact: event });
            }
            return frames;
        },
        // Mirrors how the daemon unwinds a run: the open bubble closed and pending cards frozen as nobody's decision.
        ending: (ending) => patches(fold.finish(ending)),
    };
};

// Delivers one chunk per pull, then closes or errors, modeling a drop after the chunks arrived (erroring in
// `start()` would discard queued chunks).
const chunkStream = (chunks: unknown[], end: `close` | `error`): ReadableStream<AttachFrame> => {
    let next = 0;
    return new ReadableStream<AttachFrame>({
        pull(controller) {
            if (next < chunks.length) {
                controller.enqueue(frameOf(chunks[next]));
                next += 1;
                return;
            }
            if (end === `close`) {
                controller.close();
            } else {
                controller.error(new TypeError(`network error`));
            }
        },
    });
};

// Inputs of the turn-start (`agent.run`) calls, as the daemon receives them; attach/control calls interleave, so assert
// through this rather than raw call indexes.
const turnBodies = (): Record<string, unknown>[] =>
    daemon.mock.calls.filter(([procedure]) => procedure === `agent.run`).map(([, input]) => wire(input));

// A Continue press on a turn the sandbox holds behind a spent allowance, as its card offered it (AgentSummary.chat).
const HELD: PressedOn = { pickUp: { reason: `limit`, held: { ran: true } }, offer: `r1` };

const settings = {
    agent: `claude`,
    harness: `native`,
    account: undefined,
    actsAs: undefined,
    startIn: undefined,
    model: `opus`,
    effort: `high`,
    thinking: false,
    fast: false,
} as const;

// A failure is said on its own notice row, never on the error line (that line holds only this window's own words,
// failure-rows.ts and TurnFailures): the newest notice's text, where a test reads what the daemon said.
const lastNotice = (conversation: Conversation): string | undefined =>
    conversation.transcript.messages.value.findLast((message) => message.role === `notice`)?.text;

describe(`Conversation`, () => {
    it(`streams deltas into the assistant bubble and captures session, model, and title`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(
            turnDaemon([
                { kind: `session`, sessionId: `s-1` },
                { kind: `init`, model: `claude-opus` },
                { kind: `delta`, text: `Hello ` },
                { kind: `delta`, text: `world` },
                { kind: `done` },
            ]),
        );

        await conversation.turn.send(`Hi there`, settings);

        expect(conversation.transcript.messages.value).toHaveLength(2);
        expect(conversation.transcript.messages.value[0]).toMatchObject({ role: `user`, text: `Hi there` });
        expect(conversation.transcript.messages.value[1]).toMatchObject({ role: `assistant`, text: `Hello world` });
        expect(conversation.session.value).toEqual({ id: `s-1`, provider: `claude`, account: undefined, harness: `native` });
        expect(conversation.activeModel.value).toBe(`claude-opus`);
        expect(conversation.title.value).toBe(`Hi there`);
        expect(conversation.turn.streaming.value).toBe(false);
    });

    // A read that failed before a turn began no longer speaks for what is on screen once the sandbox streams one: left
    // standing, "Couldn't refresh" came back over the fresh transcript the moment the turn settled.
    it(`drops a refresh that failed once a turn streams`, async () => {
        const conversation = new Conversation(`c-refreshed`);
        conversation.transcript.refresh.value = { kind: `failed`, reason: `Your sandbox didn't answer in time.` };
        daemon.mockImplementation(turnDaemon([{ kind: `session`, sessionId: `s-1`, account: `with-room` }, { kind: `done` }]));

        await conversation.turn.send(`hi`, settings);

        expect(conversation.transcript.refresh.value).toBeUndefined();
    });

    // Made at the picker, which is what makes it the user's: an account the app wrote in (a restored tab, a route) is only
    // this window's guess, and the daemon's session replaces it (the test above).
    // The account a conversation runs on is the daemon's record once a turn has gone out on the pick: what the session
    // frame says it served on is what the composer shows next, whatever this window had picked.
    it(`shows the account the daemon reports the session on, over a pick a turn went out on`, async () => {
        const conversation = new Conversation(`c-pinned`);
        conversation.selection.apply({ kind: `selectAccount`, account: `acct-1` });
        daemon.mockImplementation(turnDaemon([{ kind: `session`, sessionId: `s-1`, account: `acct-2` }, { kind: `done` }]));

        await conversation.turn.send(`hi`, { ...settings, account: `acct-1` });

        expect(conversation.session.value?.account).toBe(`acct-2`);
        expect(conversation.selection.account.value).toBe(`acct-2`);
    });

    // Driven off a stalled clock rather than the file's synchronous RAF stub, and tool calls rather than deltas, since
    // a delta only reaches `messages` when the clock ticks and would hide the difference under test.
    it(`applies a burst of frames in one write, so render cost does not scale with frame count`, async () => {
        const runWith = async (calls: number): Promise<{ writes: number; tools: number }> => {
            stubGlobal(`requestAnimationFrame`, (): number => 0);
            const conversation = new Conversation(`c1`);
            let writes = 0;
            // messages is what the renderer reads; `flush: sync` counts actual writes, not batched scheduler passes.
            const stop = watch(conversation.transcript.messages, () => (writes += 1), { flush: `sync` });
            daemon.mockImplementation(
                turnDaemon([
                    ...Array.from({ length: calls }, (_, index): AgentEvent => ({
                        kind: `tool_call`,
                        id: `t${index}`,
                        name: `Read`,
                        category: `read`,
                        status: `completed`,
                    })),
                    { kind: `done` },
                ]),
            );
            await conversation.turn.send(`Hi`, settings);
            stop();
            return { writes, tools: conversation.transcript.messages.value.reduce((total, message) => total + (message.tools?.length ?? 0), 0) };
        };

        const few = await runWith(4);
        const many = await runWith(16);

        expect(many.writes).toBe(few.writes);
        expect(few.tools).toBe(4);
        expect(many.tools).toBe(16);
    });

    it(`switches provider mid-conversation: retires the session and carries no transcript up the wire`, async () => {
        const conversation = new Conversation(`c1`);
        // The selection and the turn settings move together (useChat builds settings from the selection).
        conversation.selection.apply({ kind: `selectProvider`, provider: `codex` });
        daemon.mockImplementation(
            turnDaemon([
                { kind: `session`, sessionId: `thr-1` },
                { kind: `delta`, text: `sure` },
            ]),
        );
        await conversation.turn.send(`first`, { ...settings, agent: `codex`, model: `` });
        const firstBody = turnBodies()[0]!;
        expect(firstBody[`agent`]).toBe(`codex`);
        // Codex's ChatGPT-account auth rejects a named model: an empty selection is omitted from the wire.
        expect(`model` in firstBody).toBe(false);

        conversation.selection.apply({ kind: `selectProvider`, provider: `claude` });
        expect(conversation.transcript.messages.value.at(-1)!.role).toBe(`notice`);

        // An omitted sessionId is the whole signal that this is a fresh session; the daemon reseeds the replacement
        // itself.
        daemon.mockImplementation(turnDaemon([{ kind: `session`, sessionId: `s-1` }]));
        await conversation.turn.send(`second`, settings);
        const secondBody = turnBodies()[1]!;
        expect(secondBody[`agent`]).toBe(`claude`);
        expect(`sessionId` in secondBody).toBe(false);
        expect(`history` in secondBody).toBe(false);

        // The new runtime's session is captured with its own provider; the next turn resumes it.
        expect(conversation.session.value).toMatchObject({ id: `s-1`, provider: `claude` });
        await conversation.turn.send(`third`, settings);
        const thirdBody = turnBodies()[2]!;
        expect(thirdBody[`sessionId`]).toBe(`s-1`);
    });

    // 2026-10-28 (stout-raven-owob): a window not drawing the chat still held a copy of it, with the picks it was summoned
    // with (Codex, the new chat's seed), while the window drawing it was put on Claude and sent there. The copy read the
    // record's Claude session against its own Codex pick and drew "Switched to Codex"; the shared mirror carried that row
    // to the chat's own window, which showed it above a message that went out on Claude, under a composer that never left it.
    it(`keeps a divider about this window's next send out of the mirror every window paints from`, async () => {
        const copy = new Conversation(`c1`);
        copy.selection.apply({ kind: `set`, picks: { provider: `codex`, model: `gpt-5` } });
        copy.selection.apply({ kind: `bindSession`, session: { id: `s-1`, provider: `claude`, harness: `native`, account: undefined } });
        copy.transcript.restoreMessages([
            { role: `user`, text: `first`, rowId: `a` },
            { role: `assistant`, text: `answered`, rowId: `b` },
        ]);

        // This copy's own next send would go to Codex, so it says so here...
        await waitFor(() => expect(lastNotice(copy)).toStartWith(`Switched to Codex`));
        // ...and nowhere else: the mirror holds what happened, not what one window would do next.
        expect(persistable(copy.transcript.messages.value).map((message) => message.text)).toEqual([`first`, `answered`]);
    });

    it(`freezes a divider only when the send below it makes the switch it names`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(turnDaemon([{ kind: `session`, sessionId: `s-1` }]));
        await conversation.turn.send(`first`, settings);

        conversation.selection.apply({ kind: `selectProvider`, provider: `grok` });
        // Back on Claude by a path that redraws no divider (a fork's picks): the send continues the session.
        conversation.selection.apply({
            kind: `adopt`,
            from: { ...conversation.selection.state.value, provider: `claude`, model: `opus`, harness: `native` },
        });
        await conversation.turn.send(`second`, conversation.selection.turnSettings());

        expect(conversation.transcript.messages.value.some((message) => message.role === `notice`)).toBe(false);
        expect(turnBodies()[1]![`agent`]).toBe(`claude`);
    });

    it(`leaves the switch to the record when the daemon writes it there, so the divider was only the preview`, async () => {
        setRecordsSwitches(true);
        try {
            const conversation = new Conversation(`c1`);
            daemon.mockImplementation(turnDaemon([{ kind: `session`, sessionId: `s-1` }]));
            await conversation.turn.send(`first`, settings);

            conversation.selection.apply({ kind: `selectProvider`, provider: `grok` });
            expect(lastNotice(conversation)).toStartWith(`Switched to`);
            daemon.mockImplementation(turnDaemon([{ kind: `session`, sessionId: `g-1` }]));
            await conversation.turn.send(`second`, conversation.selection.turnSettings());

            expect(conversation.transcript.messages.value.some((message) => message.role === `notice` && message.local === true)).toBe(false);
        } finally {
            setRecordsSwitches(undefined);
        }
    });

    // 2026-10-28 (clear-spruce-vrbd): a turn stopped at once on Claude, the pick moved to Codex, then Continue. The
    // Continue froze the divider and waited on the daemon with the Claude session still on the chat, so the divider was
    // drawn again under it, and again once the Codex turn was stopped before naming its own session.
    it(`draws a switch once when a Continue carries it, however soon the turn after it stops`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(turnDaemon([{ kind: `session`, sessionId: `s-1` }], { stayOpen: true }));
        const first = conversation.turn.send(`ship the parser`, settings);
        await waitFor(() => expect(conversation.session.value).toMatchObject({ id: `s-1`, provider: `claude` }));
        conversation.turn.stop();
        await first;

        conversation.selection.apply({ kind: `selectProvider`, provider: `codex` });
        daemon.mockImplementation(turnDaemon([{ kind: `delta`, text: `carrying on` }], { stayOpen: true }));
        const carried = conversation.turn.continueTurn({}, { pickUp: { reason: `stopped` }, offer: `r1` });
        await waitFor(() => expect(conversation.turn.streaming.value).toBe(true));
        const switches = (): string[] =>
            conversation.transcript.messages.value
                .filter((message) => message.role === `notice` && message.text.startsWith(`Switched to`))
                .map((message) => message.text);
        expect(switches()).toEqual([expect.stringMatching(/^Switched to Codex/)]);

        conversation.turn.stop();
        await carried;
        await waitFor(() => expect(conversation.turn.streaming.value).toBe(false));
        expect(switches()).toEqual([expect.stringMatching(/^Switched to Codex/)]);
        expect(conversation.transcript.messages.value.some((message) => message.upcoming === true)).toBe(false);
    });

    it(`turnsOf opens a group at each prompt and keeps pre-prompt frames in one ahead of it`, () => {
        const messages: ChatMessage[] = [
            { id: 1, role: `notice`, text: `Resumed.` },
            { id: 2, role: `assistant`, text: `restored` },
            { id: 3, role: `user`, text: `hi` },
            { id: 4, role: `assistant`, text: `hello` },
            { id: 5, role: `notice`, text: `Stopped.` },
            { id: 6, role: `user`, text: `again` },
        ];
        expect(turnsOf(messages).map((turn) => ({ id: turn.id, ids: turn.messages.map((message) => message.id) }))).toEqual([
            { id: 1, ids: [1, 2] },
            { id: 3, ids: [3, 4, 5] },
            { id: 6, ids: [6] },
        ]);
        expect(turnsOf([])).toEqual([]);
    });

    it(`turnsOf folds a bare acknowledgment into the turn it nudges instead of opening one`, () => {
        const messages: ChatMessage[] = [
            { id: 1, role: `user`, text: `refactor the parser` },
            { id: 2, role: `assistant`, text: `on it` },
            { id: 3, role: `user`, text: `Continue.` },
            { id: 4, role: `assistant`, text: `done` },
            // An ack with trailing content is a fresh instruction, not a nudge.
            { id: 5, role: `user`, text: `continue, but skip the tests` },
        ];
        const turns = turnsOf(messages);
        expect(turns.map((turn) => ({ id: turn.id, ids: turn.messages.map((message) => message.id) }))).toEqual([
            { id: 1, ids: [1, 2, 3, 4] },
            { id: 5, ids: [5] },
        ]);
        expect(turns[0]!.folded.map((message) => message.id)).toEqual([3]);
        expect(turns[1]!.folded).toEqual([]);
        // Empty `folded` arrays are shared, not allocated per turn, so the prop stays reference-stable across every
        // rebuild `turnsOf` does.
        expect(turnsOf([{ id: 9, role: `user`, text: `hi` }])[0]!.folded).toBe(turns[1]!.folded);
    });

    // An errand is the app's own prompt sent on the user's behalf (errands.ts); it must reach the agent as a real turn
    // and keep the pin on the request it serves.
    it(`turnsOf folds an app errand into the turn it serves, whatever the daemon wrapped it in`, () => {
        const errand = resolvePrompt([{ repo: `root`, clean: 1, paths: [{ path: `a.ts`, reason: `diverged` }] }]);
        const messages: ChatMessage[] = [
            { id: 1, role: `user`, text: `implement the extension host split` },
            { id: 2, role: `assistant`, text: `done` },
            { id: 3, role: `user`, text: errand },
            { id: 4, role: `assistant`, text: `rebased` },
            // The same errand behind a resume note, as a daemon-restarted turn carries it.
            { id: 5, role: `user`, text: withResumeNote(errand, RESUME_NOTES.restart) },
        ];
        const turns = turnsOf(messages);
        expect(turns.map((turn) => ({ id: turn.id, ids: turn.messages.map((message) => message.id) }))).toEqual([{ id: 1, ids: [1, 2, 3, 4, 5] }]);
        expect(turns[0]!.folded.map((message) => message.id)).toEqual([3, 5]);
        expect(foldsIntoTurn(messages[3]!)).toBe(false);
    });

    // The fork mark is one per turn, at the boundary just past it; the last turn's cut lands past the final message,
    // and a trailing notice stays with the turn it belongs to.
    it(`forkCutsOf hands every turn the boundary just past it`, () => {
        const messages: ChatMessage[] = [
            { id: 1, role: `user`, text: `hi` },
            { id: 2, role: `assistant`, text: `hello` },
            { id: 3, role: `notice`, text: `Stopped.` },
            { id: 4, role: `user`, text: `again` },
            { id: 5, role: `assistant`, text: `sure` },
        ];
        expect([...forkCutsOf(turnsOf(messages))]).toEqual([
            [1, 3],
            [4, 5],
        ]);
        // Every turn gets a cut, including the first: a fork below the opening answer keeps that whole exchange.
        expect(forkCutsOf(turnsOf(messages.slice(0, 2)))).toEqual(new Map([[1, 2]]));
        expect(forkCutsOf([])).toEqual(new Map());
    });

    // Covers boundaries a per-turn mark cannot reach: messages a turn folded (they sit inside it), and the first
    // message, which has no mark since nothing precedes it.
    it(`cutsAboveOf covers the folded messages and the first, and nothing that already has a mark`, () => {
        const messages: ChatMessage[] = [
            { id: 1, role: `user`, text: `hi` },
            { id: 2, role: `assistant`, text: `hello` },
            { id: 3, role: `user`, text: `continue` },
            { id: 4, role: `assistant`, text: `sure` },
            { id: 5, role: `user`, text: `now do the other thing` },
            { id: 6, role: `assistant`, text: `done` },
        ];
        expect([...cutsAboveOf(turnsOf(messages))]).toEqual([
            // 'continue' folded into turn 1, two rows deep.
            [3, 2],
        ]);
        // Message 5 opens turn 2; its boundary is turn 1's close mark (forkCutsOf), not one here.
        expect(cutsAboveOf(turnsOf(messages)).has(5)).toBe(false);
        // A transcript opening on the agent's words has no first prompt to mark; an assistant row is not a point to go
        // back to.
        expect(cutsAboveOf(turnsOf(messages.slice(1)))).toEqual(new Map([[3, 1]]));
        expect(cutsAboveOf([])).toEqual(new Map());
    });

    // Names a day once, above the first turn sent on it, firing on every day change and nothing else. Built from
    // local wall-clock parts, not UTC, since the marker is the viewer's own day.
    it(`dayMarksOf names a day above the first turn sent on it and nowhere else`, () => {
        const at = (day: number, hour: number): number => new Date(2026, 7, day, hour).getTime();
        const turns = turnsOf([
            // Opening frames from a restored history carry no stamp; they don't consume the first day marker either.
            { id: 1, role: `assistant`, text: `restored` },
            { id: 2, role: `user`, text: `morning`, sentAt: at(10, 9) },
            { id: 3, role: `assistant`, text: `on it` },
            // Same day, hours later: no second marker.
            { id: 4, role: `user`, text: `and this too`, sentAt: at(10, 17) },
            { id: 5, role: `assistant`, text: `done` },
            // Picked up the next day.
            { id: 6, role: `user`, text: `back`, sentAt: at(11, 8) },
        ]);

        const marks = dayMarksOf(turns);
        expect([...marks.entries()]).toEqual([
            [2, `Aug 10, 2026`],
            [6, `Aug 11, 2026`],
        ]);
        // The same day of another month, and of another year, is another day.
        const apart = [new Date(2026, 7, 10, 9), new Date(2026, 8, 10, 9), new Date(2027, 8, 10, 9)];
        const later = turnsOf(apart.map((date, index) => ({ id: index + 1, role: `user` as const, text: `again`, sentAt: date.getTime() })));
        expect([...dayMarksOf(later).values()]).toEqual([`Aug 10, 2026`, `Sep 10, 2026`, `Sep 10, 2027`]);
        // A transcript nothing is stamped in draws no marker at all rather than a plausible-looking date.
        expect(dayMarksOf(turnsOf([{ id: 1, role: `user`, text: `hi` }])).size).toBe(0);
    });

    it(`isAcknowledgment matches whole-message lexicon entries through trailing punctuation, nothing more`, () => {
        const user = (text: string): ChatMessage => ({ id: 1, role: `user`, text });
        for (const text of [`continue`, `Continue.`, `go for it`, `OK!!`, `yes…`, ` proceed `, `Go   ahead.`, `👍`]) {
            expect(isAcknowledgment(user(text)), text).toBe(true);
        }
        // "continue?" asks, "Continue. Then stop." instructs: neither is bare consent.
        for (const text of [``, `continue?`, `continue, but skip the tests`, `go for it as recommended`, `Continue. Then stop.`]) {
            expect(isAcknowledgment(user(text)), text).toBe(false);
        }
        // An attachment is content of its own, whatever the caption says; and only the user nudges.
        expect(isAcknowledgment({ id: 1, role: `user`, text: `continue`, attachments: [`p/a.png`] })).toBe(false);
        expect(isAcknowledgment({ id: 1, role: `assistant`, text: `continue` })).toBe(false);
    });

    // A native Codex/Grok/ACP turn has no approval channel, so a `Manual` pick would run every tool call regardless;
    // clamp the effective posture (like effort), not the pick itself.
    it(`a permission mode the runtime can't hold reads as the one it runs, and the pick survives`, () => {
        const conversation = new Conversation(`c-modes`);
        conversation.selection.apply({ kind: `set`, picks: { modePick: `default` } });

        // Pi's own loop holds no approval modes: the ask-each-tool pick reads as the posture it runs.
        conversation.selection.apply({ kind: `selectProvider`, provider: `pi` });
        expect(conversation.selection.mode.value).toBe(`bypassPermissions`);

        // Claude Code honours modes directly; the pick was never overwritten, so it returns untouched.
        conversation.selection.apply({ kind: `selectProvider`, provider: `claude` });
        expect(conversation.selection.mode.value).toBe(`default`);
        expect(conversation.selection.capabilities.value.permissions).toBe(`modes`);

        // `plan`, which every runtime has (emulated or not), rides through unchanged.
        conversation.selection.apply({ kind: `set`, picks: { modePick: `plan` } });
        conversation.selection.apply({ kind: `selectProvider`, provider: `pi` });
        expect(conversation.selection.mode.value).toBe(`plan`);
    });

    // A steer absorbed mid-turn produces no `usage` boundary; the model finishes the sentence it was writing, above the
    // steer, and the reply opens a new bubble below it.
    it(`steers mid-turn: the message lands where the turn took it and the answer opens below it`, async () => {
        const conversation = new Conversation(`c1`);
        const run = liveRun({ prompt: `2+3?` });
        let controller!: ReadableStreamDefaultController<AttachFrame>;
        const body = new ReadableStream<AttachFrame>({
            start(c) {
                controller = c;
                controller.enqueue(frameOf(run.head()));
            },
        });
        let sends = 0;
        daemon.mockImplementation((procedure: string) => {
            if (procedure === `agent.run`) {
                sends += 1;
                return Promise.resolve(sends === 1 ? { delivered: `started`, run: `r1` } : { delivered: `steered`, run: `r1` });
            }
            return Promise.resolve(procedure === `agent.attach` ? body : { ok: true });
        });
        const emit = (event: AgentEvent): void => {
            for (const frame of run.frames(event)) {
                controller.enqueue(frameOf(frame));
            }
        };

        const turn = conversation.turn.send(`2+3?`, settings);
        emit({ kind: `delta`, text: `5` });
        await waitFor(() => expect(conversation.transcript.messages.value[1]?.text).toBe(`5`));

        await conversation.turn.say(`2+6?`);
        // The daemon said it into the running turn, so nothing is drawn here: the run's own frame draws it.
        expect(turnBodies().map((sent) => sent[`prompt`])).toEqual([`2+3?`, `2+6?`]);
        expect(conversation.transcript.messages.value).toHaveLength(2);
        emit({ kind: `steer`, text: `2+6?`, sentAt: 1_767_225_600_000 });
        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(3));

        // The sentence it landed in goes on above it, still the row being written.
        emit({ kind: `delta`, text: `, easily` });
        await waitFor(() => expect(conversation.transcript.messages.value[1]?.text).toBe(`5, easily`));
        expect(conversation.transcript.messages.value).toHaveLength(3);
        expect(conversation.transcript.writing.value).toBe(conversation.transcript.messages.value[1]!.id);

        // Absorbed mid-turn: no usage boundary, so the model's next words open a new bubble below.
        emit({ kind: `text_end` });
        emit({ kind: `delta`, text: `8` });
        await waitFor(() => expect(conversation.transcript.messages.value[3]?.text).toBe(`8`));
        emit({ kind: `usage`, costUsd: 0.1 });
        emit({ kind: `done` });
        controller.enqueue(frameOf({ kind: `end` }));
        controller.close();
        await turn;

        expect(conversation.transcript.messages.value.map(({ role, text }) => ({ role, text }))).toEqual([
            { role: `user`, text: `2+3?` },
            { role: `assistant`, text: `5, easily` },
            { role: `user`, text: `2+6?` },
            { role: `assistant`, text: `8` },
        ]);
        // The daemon's stamp, not this window's clock: the bubble must not jump when the record replaces it.
        expect(conversation.transcript.messages.value[2]!.sentAt).toBe(1_767_225_600_000);
    });

    // A `@path` is the tokenizer's reading of the words, and pasted terminal output is full of the shape (curl's
    // `@file`): merged into the chips, one of those refused the whole message. Absolute paths never ride at all, and
    // the rest ride a field the daemon may drop from.
    it(`sends @-mentioned paths apart from the staged chips, and never one from outside the workspace`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(turnDaemon([{ kind: `delta`, text: `ok` }]));

        const chip = `${STATE_DIR}/records/artifacts/attachments/u1/shot.png`;
        await conversation.turn.send(`check @src/app.ts against: curl --data-binary @/tmp/probe/req.json`, settings, [
            { name: `shot.png`, path: chip },
        ]);

        const started = daemon.mock.calls.find(([procedure]) => procedure === `agent.run`);
        expect(wire(started![1])).toMatchObject({ attachments: [chip], mentions: [`src/app.ts`] });
    });

    // The press is the send: the bubble reads as sent and the composer is free while the daemon's answer is on its way.
    it(`draws a message as sent at the press, while the daemon's answer is still on its way`, async () => {
        const conversation = new Conversation(`c1`);
        let ack!: (receipt: MessageReceipt) => void;
        daemon.mockImplementation((procedure: string) =>
            procedure === `agent.run`
                ? new Promise<MessageReceipt>((resolve) => {
                      ack = resolve;
                  })
                : procedure === `agent.attach`
                  ? Promise.reject(daemonRefusal(404))
                  : Promise.resolve({ ok: true }),
        );

        const sending = conversation.turn.say(`fix the failing check`);
        await waitFor(() => expect(turnBodies()).toHaveLength(1));
        expect(conversation.transcript.messages.value.map(({ role, text }) => ({ role, text }))).toEqual([
            { role: `user`, text: `fix the failing check` },
        ]);
        // Named by the id the words went out under, so a mirror written now holds a bubble the run's own row matches.
        expect(conversation.transcript.messages.value[0]?.messageId).toEqual(expect.any(String));
        expect(turnBodies()[0]?.[`messageId`]).toBe(conversation.transcript.messages.value[0]?.messageId);
        expect(conversation.draft.value).toBe(``);

        ack({ delivered: `started`, run: `r1` });
        await sending;

        expect(conversation.draft.value).toBe(``);
        expect(conversation.error.value).toBeNull();
    });

    // A turn that takes no words mid-way leaves the message in the daemon's queue, which starts it once that turn settles;
    // this window follows it there, since the queue is shown on the card.
    it(`follows the turn the daemon's queue starts once the running one settles`, async () => {
        const conversation = new Conversation(`c1`);
        let controller!: ReadableStreamDefaultController<AttachFrame>;
        const body = new ReadableStream<AttachFrame>({
            start(c) {
                controller = c;
                c.enqueue(frameOf(head()));
            },
        });
        const followUp = turnDaemon([{ kind: `delta`, text: `on it` }, { kind: `done` }], {
            head: () => ({ run: `r2`, prompt: `also update the tests` }),
        });
        let attaches = 0;
        let sends = 0;
        daemon.mockImplementation((procedure: string, input: unknown, options?: CallOptions) => {
            if (procedure === `agent.attach`) {
                attaches += 1;
                if (attaches === 1) {
                    return Promise.resolve(body);
                }
                // The card, once the queue started its turn: nothing waits any more.
                conversation.queue.hear({ items: [], revision: 2 });
                return followUp(procedure, input, options);
            }
            if (procedure === `agent.run`) {
                sends += 1;
                return Promise.resolve(sends === 1 ? { delivered: `started`, run: `r1` } : { delivered: `queued` });
            }
            return Promise.resolve({ ok: true });
        });

        const turn = conversation.turn.send(`start`, settings);
        await waitFor(() => expect(conversation.transcript.messages.value.map(({ text }) => text)).toEqual([`hi`]));
        await conversation.turn.say(`also update the tests`);
        // What the card says waits, in every window.
        conversation.queue.hear({ items: [{ id: `m-2`, text: `also update the tests`, voice: `person`, queuedAt: 1, revision: 1 }], revision: 1 });
        expect(turnBodies().map((sent) => sent[`prompt`])).toEqual([`start`, `also update the tests`]);
        expect(conversation.transcript.messages.value.map(({ text }) => text)).toEqual([`hi`]);

        // The turn ends on its own, and the daemon starts the next with what waited.
        controller.enqueue(frameOf({ kind: `end` }));
        controller.close();
        await turn;

        await waitFor(() => expect(conversation.transcript.messages.value.at(-1)?.text).toBe(`on it`), { timeout: 5_000 });
        expect(conversation.transcript.messages.value.map(({ role, text }) => ({ role, text }))).toEqual([
            { role: `user`, text: `hi` },
            { role: `user`, text: `also update the tests` },
            { role: `assistant`, text: `on it` },
        ]);
    });

    // A closed tab is done with this conversation: the look for a queued turn must not attach a stream after it.
    it(`asks the sandbox once for the run its queue starts next, and stops looking once the tab closes`, async () => {
        const conversation = new Conversation(`c1`);
        let controller!: ReadableStreamDefaultController<AttachFrame>;
        const body = new ReadableStream<AttachFrame>({
            start(c) {
                controller = c;
                c.enqueue(frameOf(head()));
            },
        });
        const attaches: { readonly input: unknown; readonly signal: AbortSignal | undefined }[] = [];
        daemon.mockImplementation((procedure: string, input: unknown, options?: CallOptions) => {
            if (procedure === `agent.attach`) {
                attaches.push({ input, signal: options?.signal });
                // The first is the turn's own stream; the next is the sandbox waiting for the queue's run, which never
                // comes here, and ends only when its asker lets go.
                return attaches.length === 1
                    ? Promise.resolve(body)
                    : new Promise((_resolve, reject) =>
                          options?.signal?.addEventListener(`abort`, () => reject(new DOMException(`aborted`, `AbortError`))),
                      );
            }
            if (procedure === `agent.run`) {
                return Promise.resolve({ delivered: `started`, run: `r1` });
            }
            return Promise.resolve({ ok: true });
        });

        const turn = conversation.turn.send(`start`, settings);
        await waitFor(() => expect(conversation.turn.streaming.value).toBe(true));
        // Something waits in the daemon's queue, so the turn's end asks for the run it starts behind the one that ended.
        conversation.queue.hear({ items: [{ id: `m-2`, text: `and the docs`, voice: `person`, queuedAt: 1, revision: 1 }], revision: 1 });
        controller.enqueue(frameOf({ kind: `end` }));
        controller.close();
        await turn;
        await waitFor(() => expect(attaches).toHaveLength(2));
        expect(attaches[1]!.input).toMatchObject({ conversationId: `c1`, after: `r1` });
        // The tab closes while the sandbox is still waiting: the ask is let go, and nothing asks again.
        conversation.turn.abort();
        expect(attaches[1]!.signal?.aborted).toBe(true);
    });

    // Two probes can be out at once; a send must stop both, not only the one assigned last.
    it(`aborts every reattach probe in flight when a message is sent`, async () => {
        const conversation = new Conversation(`c1`);
        const probes: AbortSignal[] = [];
        daemon.mockImplementation((procedure: string, _input: unknown, options?: CallOptions) => {
            if (procedure === `agent.attach` && options?.signal !== undefined && probes.length < 2) {
                probes.push(options.signal);
                return new Promise<never>(() => undefined);
            }
            // The send itself waits on the daemon for the rest of the test.
            return new Promise<never>(() => undefined);
        });

        void conversation.turn.reattach();
        void conversation.turn.reattach();
        await waitFor(() => expect(probes).toHaveLength(2));
        void conversation.turn.send(`start`, settings);
        expect(probes.map((signal) => signal.aborted)).toEqual([true, true]);
        conversation.turn.abort();
    });

    // The daemon joins what waits into one turn; each message leaves this window as it is typed, files and all.
    it(`sends each message said mid-turn to the daemon as it is typed, with its files`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(turnDaemon([{ kind: `delta`, text: `working` }], { stayOpen: true, midTurn: `queued` }));

        const turn = conversation.turn.send(`start`, settings);
        await waitFor(() => expect(conversation.turn.streaming.value).toBe(true));
        await conversation.turn.say(`also the tests`, [{ name: `spec.md`, path: `${STATE_DIR}/records/artifacts/attachments/u1/spec.md` }]);
        await conversation.turn.say(`and the docs`);

        expect(turnBodies().slice(1)).toMatchObject([
            { prompt: `also the tests`, attachments: [`.intentic/records/artifacts/attachments/u1/spec.md`] },
            { prompt: `and the docs` },
        ]);
        conversation.turn.stop();
        await turn;
    });

    it(`waits for the stopped daemon run to release its lock before starting the next message`, async () => {
        const conversation = new Conversation(`c1`);
        const parked = turnDaemon([{ kind: `delta`, text: `working` }], { stayOpen: true });
        const completed = turnDaemon([{ kind: `done` }]);
        let attaches = 0;
        let releaseStop: (answer: { ok: true }) => void = () => {};
        const stopped = new Promise<{ ok: true }>((resolve) => {
            releaseStop = resolve;
        });
        daemon.mockImplementation((procedure: string, input: unknown, options?: CallOptions) => {
            if (procedure === `agent.stop`) {
                // The stop's two halves held apart: the daemon cancels the run (ending the attach) at once, but only
                // confirms the stop when released.
                void parked(procedure, input, options);
                return stopped;
            }
            const serving = attaches === 0 ? parked : completed;
            if (procedure === `agent.attach`) {
                attaches += 1;
            }
            return serving(procedure, input, options);
        });

        const first = conversation.turn.send(`start`, settings);
        await waitFor(() => expect(conversation.turn.streaming.value).toBe(true));
        conversation.turn.stop();
        await first;

        const next = conversation.turn.say(`try again`);
        await Promise.resolve();
        // The local attach is already gone, but the stop has not yet confirmed daemon-side settlement.
        expect(turnBodies()).toHaveLength(1);

        releaseStop({ ok: true });
        await next;
        expect(turnBodies()).toHaveLength(2);
        expect(turnBodies()[1]).toMatchObject({ prompt: `try again` });
        expect(conversation.error.value).toBeNull();
    });

    it(`parks the turn on a plan card and streams the continuation into a fresh bubble`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(
            turnDaemon([
                { kind: `delta`, text: `intro` },
                { kind: `plan`, requestId: `d1`, text: `the plan` },
                { kind: `delta`, text: `after approval` },
            ]),
        );

        const turn = conversation.turn.send(`make a plan`, settings);
        await waitFor(() => expect(conversation.transcript.awaitingDecision.value).toBe(true));

        const [, planMessage] = conversation.transcript.messages.value;
        expect(planMessage).toMatchObject({ text: `intro`, plan: { requestId: `d1`, text: `the plan`, status: `pending` } });

        expect(await conversation.requests.reply(`d1`, { kind: `plan`, approve: true })).toBe(true);
        expect(daemon).toHaveBeenLastCalledWith(`agent.reply`, { kind: `plan`, requestId: `d1`, approve: true }, { context: { at: undefined } });
        await turn;

        // The verdict is the daemon's own line; what comes next opens a fresh bubble rather than typing into the
        // card's.
        expect(conversation.transcript.messages.value.slice(1).map(({ role, text }) => ({ role, text }))).toEqual([
            { role: `assistant`, text: `intro` },
            { role: `notice`, text: `Plan approved.` },
            { role: `assistant`, text: `after approval` },
        ]);
        expect(conversation.transcript.messages.value[1]?.plan).toMatchObject({ status: `approved` });
        expect(conversation.transcript.awaitingDecision.value).toBe(false);
    });

    it(`keeps the user's posture when the AGENT enters plan mode mid-turn`, async () => {
        const conversation = new Conversation(`c1`);
        // An isolated conversation (its own worktree in the sandbox container) runs unattended by default.
        expect(conversation.selection.mode.value).toBe(`bypassPermissions`);
        daemon.mockImplementation(
            turnDaemon([
                { kind: `mode`, mode: `plan` },
                { kind: `delta`, text: `planning` },
            ]),
        );

        await conversation.turn.send(`something big`, settings);

        // The composer follows the running turn, but the pick for the next turn is untouched; an agent entering plan
        // mode
        // must not cost the user their permissions.
        expect(conversation.turn.liveMode.value).toBe(`plan`);
        expect(conversation.selection.mode.value).toBe(`bypassPermissions`);

        await conversation.turn.send(`carry on`, settings);
        const [first, second] = turnBodies();
        expect(first![`permissionMode`]).toBe(`bypassPermissions`);
        expect(second![`permissionMode`]).toBe(`bypassPermissions`);
    });

    it(`dismissing a question stops the turn: the fork the agent could not call is not one it may now guess at`, async () => {
        const conversation = new Conversation(`c1`);
        const questions = [{ question: `Which?`, header: `Pick`, multiSelect: false, options: [{ label: `A`, description: `a` }] }];
        daemon.mockImplementation(turnDaemon([{ kind: `question`, requestId: `q1`, questions }], { stayOpen: true, midTurn: `queued` }));

        const turn = conversation.turn.send(`ask me`, settings);
        await waitFor(() => expect(conversation.transcript.awaitingDecision.value).toBe(true));
        // Queued behind the card, in the daemon: the stop holds it there, where an answer would have let it go in.
        await conversation.turn.say(`and then the docs`);
        await conversation.requests.reply(`q1`, { kind: `question`, cancelled: true });
        await turn;

        const procedures = daemon.mock.calls.map(([procedure]) => procedure);
        expect(procedures).toContain(`agent.reply`);
        // The dismissal request ends the turn without a separate stop request.
        expect(procedures).not.toContain(`agent.stop`);
        expect(conversation.transcript.messages.value.find((message) => message.question !== undefined)!.question).toMatchObject({
            status: `cancelled`,
        });
        expect(conversation.turn.streaming.value).toBe(false);
        expect(conversation.error.value).toBeNull();
        expect(conversation.transcript.messages.value.slice(-2)).toMatchObject([
            { role: `notice`, text: `Question dismissed.` },
            { role: `notice`, text: `Stopped.` },
        ]);
        expect(turnBodies().map((sent) => sent[`prompt`])).toEqual([`ask me`, `and then the docs`]);
    });

    it(`denying a permission stops the turn, and allowing one leaves it running`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(
            turnDaemon(
                [
                    { kind: `permission`, requestId: `p1`, toolName: `Bash` },
                    { kind: `permission`, requestId: `p2`, toolName: `Write` },
                ],
                { stayOpen: true },
            ),
        );

        const turn = conversation.turn.send(`run it`, settings);
        await waitFor(() => expect(conversation.transcript.awaitingDecision.value).toBe(true));

        // Re-read per assertion: deciding a card replaces its message rather than mutating it.
        const cards = (): ChatMessage[] => conversation.transcript.messages.value.filter((message) => message.permission !== undefined);
        // An allow is the turn carrying on with the user's blessing: nothing to stop.
        await conversation.requests.reply(`p1`, { kind: `permission`, decision: `once` });
        expect(conversation.turn.streaming.value).toBe(true);
        expect(daemon.mock.calls.map(([procedure]) => procedure)).not.toContain(`agent.stop`);

        // The turn was parked on the first card and only asks the second once that answer un-parks it.
        await waitFor(() => expect(cards()).toHaveLength(2));
        await conversation.requests.reply(`p2`, { kind: `permission`, decision: `deny` });
        await turn;

        expect(daemon.mock.calls.map(([procedure]) => procedure)).toContain(`agent.stop`);
        expect(cards().map((card) => card.permission!.status)).toEqual([`allowed`, `denied`]);
        expect(conversation.turn.streaming.value).toBe(false);
        expect(conversation.transcript.messages.value.at(-1)).toMatchObject({ role: `notice`, text: `Stopped.` });
    });

    it(`surfaces daemon error facts and ignores unfamiliar frames`, async () => {
        const conversation = new Conversation(`c1`);
        const run = liveRun();
        daemon.mockImplementation((procedure: string) => {
            if (procedure !== `agent.attach`) {
                return Promise.resolve({ delivered: `started`, run: `r1` });
            }
            const frames = [
                run.head(),
                { kind: `future-thing`, seq: 1, payload: 1 },
                ...run.frames({ kind: `error`, message: `boom` }),
                { kind: `end` },
            ];
            return Promise.resolve(chunkStream(frames, `close`));
        });

        await conversation.turn.send(`hi`, settings);

        expect(conversation.error.value).toBeNull();
        expect(lastNotice(conversation)).toContain(`boom`);
        expect(conversation.status.value).toBe(`error`);
        // The unknown frame left no trace: the user's row and the daemon's line about the failure.
        expect(conversation.transcript.messages.value.map((message) => message.role)).toEqual([`user`, `notice`]);
    });

    // The ladder that re-runs a held turn is the daemon's now (agent/run/turn/turn-resume.ts, runStopRung), not this
    // window's: it has to fire with no tab open, and a browser timer could not. Its rungs, its cap and its stand-down
    // notice are covered by turn-resume.integration.test.ts.

    // A bare "continue" after a denied tool reads as "run it anyway", so the continuation must name the refusal. It
    // must also fold into the turn, so pressing it matches typing the words.
    it(`carries a turn a denied tool stopped on with the sentence that names the refusal`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(turnDaemon([{ kind: `permission`, requestId: `p1`, toolName: `Bash` }], { stayOpen: true }));

        const turn = conversation.turn.send(`clean the sandbox`, settings);
        await waitFor(() => expect(conversation.transcript.awaitingDecision.value).toBe(true));
        await conversation.requests.reply(`p1`, { kind: `permission`, decision: `deny` });
        await turn;

        const text = continuationFor(conversation.transcript.messages.value);
        expect(text).toBe(CONTINUATIONS.afterDenial);
        // Allowing the same tool instead leaves the ordinary sentence: there is no refusal to carry on without.
        expect(continuationFor([{ id: 1, role: `user`, text: `hi`, permission: { requestId: `p1`, toolName: `Bash`, status: `allowed` } }])).toBe(
            CONTINUATIONS.plain,
        );

        // Both continuation sentences fold into the turn, so the prompt defining the work keeps the pin.
        for (const sentence of Object.values(CONTINUATIONS)) {
            expect(foldsIntoTurn({ id: 1, role: `user`, text: sentence }), sentence).toBe(true);
        }
        expect(turnsOf([...conversation.transcript.messages.value, { id: 99, role: `user`, text }]).map((group) => group.id)).toEqual([
            conversation.transcript.messages.value[0]!.id,
        ]);
    });

    it(`self-heals a dead session id: drops it on a session-not-found error and notices instead of erroring`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(turnDaemon([{ kind: `session`, sessionId: `s-1` }]));
        await conversation.turn.send(`first`, settings);

        // The daemon reseeds a lost session itself when it can; this path fires only for the one runtime whose sessions
        // it can't see.
        daemon.mockImplementation(
            turnDaemon([
                { kind: `error`, code: `session-not-found`, message: `The agent restarted and cannot resume this chat's session.` },
                { kind: `done` },
            ]),
        );
        await conversation.turn.send(`second`, settings);

        expect(conversation.session.value).toBeUndefined();
        // Shows the runtime's own sentence rather than guessing a cause it cannot know.
        expect(conversation.transcript.messages.value.at(-1)).toMatchObject({
            role: `notice`,
            text: `The agent restarted and cannot resume this chat's session.`,
        });
        expect(conversation.error.value).toBeNull();
        expect(conversation.status.value).not.toBe(`error`);

        // The next send carries no dead session id; the daemon reseeds the replacement from its own record of this
        // conversation.
        daemon.mockImplementation(turnDaemon([{ kind: `session`, sessionId: `s-2` }]));
        await conversation.turn.send(`third`, settings);
        const thirdBody = turnBodies()[2]!;
        expect(`sessionId` in thirdBody).toBe(false);
        expect(`history` in thirdBody).toBe(false);
        expect(conversation.session.value).toMatchObject({ id: `s-2`, provider: `claude` });
    });

    it(`re-runs the held turn on a press instead of appending anything to the chat`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(
            turnDaemon([{ kind: `error`, code: `rate_limit`, message: `Claude usage limit reached.`, held: { ran: false } }, { kind: `done` }]),
        );
        await conversation.turn.send(`ship the parser`, settings);

        // The re-run's own run: the same words, behind a note explaining why they're back.
        daemon.mockImplementation(
            turnDaemon([{ kind: `delta`, text: `on it` }, { kind: `done` }], {
                head: () => ({ prompt: withResumeNote(`ship the parser`, RESUME_NOTES.refused), startedAt: Date.now() }),
            }),
        );
        // Undefined: nothing was said, so there is nothing for the composer's recall ring to take.
        await expect(conversation.turn.continueTurn({}, HELD)).resolves.toBeUndefined();

        // One command, naming the offer it was made on; the sandbox decides that the turn it holds is what goes again.
        expect(turnBodies().map((body) => [body[`continues`], body[`offer`]])).toEqual([
            [undefined, undefined],
            [true, `r1`],
        ]);
        // One user row, still their own words: the note came off and the bubble was reused, not repeated.
        expect(conversation.transcript.messages.value.filter((message) => message.role === `user`)).toMatchObject([{ text: `ship the parser` }]);
        expect(conversation.transcript.messages.value.at(-1)).toMatchObject({ role: `assistant`, text: `on it` });
    });

    // A sandbox from before the offer holds the turn behind a door of its own. If it isn't actually holding it (a restart
    // between refusal and press), the press must not become dead: it carries the conversation on in its session, and
    // nothing of the person's is drawn or recorded.
    it(`has the daemon carry on, without a word of the person's, when the held turn has gone`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(
            turnDaemon([{ kind: `error`, code: `rate_limit`, message: `Claude usage limit reached.`, held: { ran: true } }, { kind: `done` }]),
        );
        await conversation.turn.send(`ship the parser`, settings);

        const refusedResume = turnDaemon([{ kind: `delta`, text: `carrying on` }, { kind: `done` }]);
        daemon.mockImplementation((procedure, input, options) =>
            procedure === `agent.resume` ? Promise.reject(daemonRefusal(404, `no held turn`)) : refusedResume(procedure, input, options),
        );
        await conversation.turn.continueTurn({}, { pickUp: HELD.pickUp });

        // The words still ride along, for a daemon from before `continues`, which reads past the field and takes them.
        expect(turnBodies().map((body) => [body[`prompt`], body[`continues`]])).toEqual([
            [`ship the parser`, undefined],
            [CONTINUATIONS.plain, true],
        ]);
        expect(conversation.transcript.messages.value.map((message) => [message.role, message.text])).toEqual([
            [`user`, `ship the parser`],
            [`notice`, `Claude usage limit reached.`],
            [`notice`, `Carried on from where the last turn stopped.`],
            [`assistant`, `carrying on`],
        ]);
    });

    // The resume pass's own rung got there first, in a turn this window wasn't following: the press follows it, and
    // "Continue" never reaches the conversation.
    it(`follows the turn already re-running the held one, rather than saying carry on`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(
            turnDaemon([{ kind: `error`, message: `Google turn timed out waiting for OpenCode.`, held: { ran: true } }, { kind: `done` }]),
        );
        await conversation.turn.send(`ship the parser`, settings);

        const rung = turnDaemon([{ kind: `delta`, text: `back on it` }, { kind: `done` }], {
            head: () => ({ run: `rung-1`, prompt: withResumeNote(`ship the parser`, RESUME_NOTES.stopped), startedAt: Date.now() }),
        });
        daemon.mockImplementation((procedure, input, options) =>
            procedure === `agent.run`
                ? Promise.reject(daemonRefusal(409, `a turn is already running in that conversation`))
                : rung(procedure, input, options),
        );
        await expect(conversation.turn.continueTurn({}, HELD)).resolves.toBeUndefined();

        expect(conversation.error.value).toBeNull();
        expect(conversation.transcript.messages.value.filter((message) => message.role === `user`)).toMatchObject([{ text: `ship the parser` }]);
        expect(conversation.transcript.messages.value.at(-1)).toMatchObject({ role: `assistant`, text: `back on it` });
    });

    it(`continues a Kimi usage-limit hold on the Claude model picked in the composer`, async () => {
        const conversation = new Conversation(`c1`);
        conversation.selection.apply({ kind: `set`, picks: { provider: `kimi`, model: `kimi-k3.1-pro` } });
        daemon.mockImplementation(
            turnDaemon([
                { kind: `session`, sessionId: `kimi-session` },
                { kind: `error`, code: `rate_limit`, message: `Kimi usage limit reached.`, held: { ran: true } },
                { kind: `done` },
            ]),
        );
        await conversation.turn.send(`ship the parser`, { ...settings, agent: `kimi`, model: `kimi-k3.1-pro` });
        conversation.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5-5` } });
        conversation.selection.apply({ kind: `setEffort`, effort: `high` });
        daemon.mockImplementation(
            turnDaemon([{ kind: `session`, sessionId: `claude-session` }, { kind: `init`, model: `claude-opus-5-5` }, { kind: `done` }]),
        );

        await conversation.turn.continueTurn({}, HELD);

        expect(turnBodies().at(-1)).toMatchObject({
            conversationId: `c1`,
            continues: true,
            agent: `claude`,
            model: `claude-opus-5-5`,
            effort: `high`,
        });
        expect(conversation.session.value).toEqual({ id: `claude-session`, provider: `claude`, harness: `native`, account: undefined });
        expect(conversation.activeModel.value).toBe(`claude-opus-5-5`);
    });

    it(`sends a kept turn again on the provider and model picked after the refusal, restored from the tab's snapshot`, async () => {
        const picked = new Conversation(`c1`);
        picked.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5-5` } });
        picked.selection.apply({ kind: `setEffort`, effort: `high` });
        const chat = new Conversation(`c1`);
        chat.selection.apply({ kind: `set`, picks: { ...picked.selection.state.value } });
        chat.session.value = { id: `kimi-session`, provider: `kimi`, harness: `native`, account: undefined };
        daemon.mockImplementation(turnDaemon([{ kind: `done` }]));

        await chat.turn.resendKept({ text: `ship the parser`, attachments: [] });

        const press = daemon.mock.calls.find(([procedure]) => procedure === `agent.resume`)!;
        expect(wire(press[1])).toEqual({
            conversationId: `c1`,
            routing: { agent: `claude`, harness: `native`, model: `claude-opus-5-5`, effort: `high` },
        });
        expect(turnBodies()).toHaveLength(0);
    });

    // A restart since the refusal drops the sandbox's copy; the words are still on screen, so the press sends those.
    it(`sends the kept message's own words when the sandbox no longer keeps the turn`, async () => {
        const conversation = new Conversation(`c1`);
        const run = turnDaemon([{ kind: `delta`, text: `on it` }, { kind: `done` }]);
        daemon.mockImplementation((procedure, input, options) =>
            procedure === `agent.resume` ? Promise.reject(daemonRefusal(404, `no held turn`)) : run(procedure, input, options),
        );
        await conversation.turn.resendKept({ text: `fix the pipeline`, attachments: [] });

        expect(turnBodies().map((body) => body[`prompt`])).toEqual([`fix the pipeline`]);
    });

    // The reported case: the turn waited on a question, the person picked another account, answered, and the turn went
    // on the old one into its limit. The pick was this window's alone while a turn held the conversation, and the parked
    // turn's own session, read back, took it away: the Continue after ran on the spent account too.
    it(`keeps an account picked while a card waits, and continues the turn it holds on that account`, async () => {
        const conversation = new Conversation(`c1`);
        conversation.registered.value = true;
        const questions = [{ question: `Which?`, header: `Pick`, multiSelect: false, options: [{ label: `A`, description: `a` }] }];
        const parkedTurn = turnDaemon([
            { kind: `session`, sessionId: `s-1`, account: `spent` },
            { kind: `question`, requestId: `q1`, questions },
            { kind: `error`, code: `rate_limit`, message: `Claude usage limit reached.`, account: `spent`, held: { ran: true } },
            { kind: `done` },
        ]);
        daemon.mockImplementation((procedure, input, options) =>
            procedure === `agent.pick` ? Promise.resolve({ picked: { agent: `claude`, harness: `native` } }) : parkedTurn(procedure, input, options),
        );
        const turn = conversation.turn.send(`ship the parser`, settings);
        await waitFor(() => expect(conversation.transcript.awaitingDecision.value).toBe(true));

        conversation.selection.apply({ kind: `selectAccount`, account: `with-room` });
        // The parked turn's session as a record read or a reattach hands it back: where the chat ran, not where it goes.
        conversation.selection.apply({ kind: `bindSession`, session: { id: `s-1`, provider: `claude`, account: `spent`, harness: `native` } });
        await conversation.requests.reply(`q1`, { kind: `question`, answers: { "Which?": [`A`] } });
        await turn;

        expect(conversation.selection.account.value).toBe(`with-room`);
        // Told once, while the card held the turn: the sandbox keeps it for the turn after.
        expect(daemon.mock.calls.filter(([procedure]) => procedure === `agent.pick`).map(([, input]) => wire(input))).toEqual([
            { conversationId: `c1`, agent: `claude`, harness: `native`, model: `opus`, effort: `high`, account: `with-room` },
        ]);

        daemon.mockImplementation(
            turnDaemon([{ kind: `session`, sessionId: `s-2`, account: `with-room` }, { kind: `delta`, text: `on it` }, { kind: `done` }], {
                head: () => ({ prompt: withResumeNote(`ship the parser`, RESUME_NOTES.switched), startedAt: Date.now() }),
            }),
        );
        await conversation.turn.continueTurn({}, HELD);

        expect(turnBodies().at(-1)).toMatchObject({
            continues: true,
            agent: `claude`,
            account: `with-room`,
            accountPicked: true,
            model: `opus`,
            effort: `high`,
        });
        // Run there, the pick is spent: the next turn follows the daemon's record, which now says the same.
        expect(conversation.selection.accountPicked.value).toBe(false);
        expect(conversation.session.value).toMatchObject({ id: `s-2`, account: `with-room` });
    });

    // What an armed chat does through a spent allowance is the daemon's appointment now (runLimitRung), fired at the
    // provider's own reset rather than guessed at by a browser timer; turn-resume.integration.test.ts covers it.

    // With nothing armed, the turn is not coming back on its own; a spinner here would promise something that isn't
    // happening.
    it(`asks for a reconnect when no renewal is armed`, async () => {
        const conversation = new Conversation(`c1`);
        conversation.selection.apply({ kind: `set`, picks: { account: `acct-1` } });
        providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acct-1`, label: `Claude`, connectedAt: 0 }] };
        // The frame names the account the turn ran on, as every current daemon's does; the badge lights on that one.
        daemon.mockImplementation(
            turnDaemon([{ kind: `error`, code: `claude-token-refused`, message: `401 revoked`, account: `acct-1` }, { kind: `done` }]),
        );
        await conversation.turn.send(`hello`, settings);

        const notice = conversation.transcript.messages.value.at(-1)!;
        expect(notice.text).toContain(`Reconnect`);
        expect(notice.noticeWait).toBeUndefined();
        expect(providerAccounts.value[`claude`]?.[0]?.needsReauth).toBe(true);
    });

    // An extension's status lines are live state: replaced and cleared by key while the turn runs, gone once it settles.
    it(`holds an extension's status entries by key while the turn runs and drops them when it settles`, async () => {
        const conversation = new Conversation(`c1`);
        const seen: string[][] = [];
        const stop = watch(
            conversation.turn.agentStatus,
            (entries) => seen.push([...entries].map(([key, entry]) => `${key}=${entry.source ?? ``}:${entry.text}`)),
            { flush: `sync` },
        );
        daemon.mockImplementation(
            turnDaemon([
                { kind: `agent_status`, key: `lint`, text: `linting 3 files`, source: `lint-ext` },
                { kind: `agent_status`, key: `widget:todo`, text: `- one\n- two` },
                { kind: `agent_status`, key: `lint`, text: null },
                { kind: `delta`, text: `done` },
                { kind: `done` },
            ]),
        );
        await conversation.turn.send(`hello`, settings);
        stop();

        expect(seen).toEqual([
            [`lint=lint-ext:linting 3 files`],
            [`lint=lint-ext:linting 3 files`, `widget:todo=:- one\n- two`],
            [`widget:todo=:- one\n- two`],
            [],
        ]);
        expect(conversation.transcript.messages.value.some((message) => message.role === `notice`)).toBe(false);
    });

    // The tail counts as this run only on a whole match; "Continue" must not swallow an earlier "Continue with the
    // tests".
    it(`reattach appends when the transcript's last prompt only looks like the running one`, async () => {
        const conversation = new Conversation(`c1`);
        conversation.transcript.restoreMessages([
            { role: `user`, text: `Continue with the tests` },
            { role: `assistant`, text: `All passing.` },
        ]);
        daemon.mockImplementation(turnDaemon([], { head: () => ({ prompt: `Continue` }) }));

        await expect(conversation.turn.reattach()).resolves.toBe(true);

        expect(conversation.transcript.messages.value.map(({ role, text }) => ({ role, text }))).toEqual([
            { role: `user`, text: `Continue with the tests` },
            { role: `assistant`, text: `All passing.` },
            { role: `user`, text: `Continue` },
        ]);
    });

    // Reclaiming by run rather than position: a re-run's bubble sits above the dead run's own work, so reattaching
    // twice must replace only its own answer, not truncate to the bubble.
    it(`reattaching to a re-run replaces only its own answer, keeping the dead run's work above it`, async () => {
        const conversation = new Conversation(`c1`);
        conversation.transcript.restoreMessages([
            { role: `user`, text: `refactor the store` },
            { role: `assistant`, text: `Got as far as the reducer.` },
        ]);
        daemon.mockImplementation(
            turnDaemon([{ kind: `delta`, text: `Picking it back up.` }], {
                head: () => ({ run: `r2`, prompt: withResumeNote(`refactor the store`, RESUME_NOTES.restart) }),
            }),
        );

        await expect(conversation.turn.reattach()).resolves.toBe(true);
        await expect(conversation.turn.reattach()).resolves.toBe(true);

        expect(conversation.transcript.messages.value.map(({ role, text }) => ({ role, text }))).toEqual([
            { role: `user`, text: `refactor the store` },
            { role: `assistant`, text: `Got as far as the reducer.` },
            { role: `notice`, text: expect.stringContaining(`Sandbox back`) },
            { role: `assistant`, text: `Picking it back up.` },
        ]);
    });

    // A request that never completed (unreachable daemon, dropped tunnel) is neither a status nor a frame, and must
    // not be treated as a mid-turn crash: once its tries are spent, the words return to the composer rather than
    // sitting shown-but-unsent.
    it(`keeps words the request never delivered where they were sent, waiting, and hands them back only when asked`, async () => {
        const conversation = new Conversation(`c1`);
        const shot = { name: `setup.png`, path: `${STATE_DIR}/records/artifacts/attachments/a1/setup.png` };
        daemon.mockRejectedValue(new Error(`Your sandbox isn't reachable yet, finish setup so it registers its address.`));

        await sendUnheard(conversation, `the setup view is too scary`, settings, [shot]);

        // Nothing is the person's to redo: no error line, an empty composer, and the words standing where they were sent,
        // marked as waiting, to go again by themselves (sendOutbox.ts).
        expect(conversation.error.value).toBeNull();
        expect(conversation.draft.value).toBe(``);
        expect(conversation.transcript.messages.value).toEqual([]);
        expect(conversation.turn.foot.value.map((part) => part.kind === `unsent` && part.entry.text)).toEqual([`the setup view is too scary`]);
        // No row holds them, and the chat is under way all the same: not a blank one a new chat may take the place of.
        expect(conversation.begun.value).toBe(true);
        const [waiting] = conversation.turn.outbox.entries.value;
        expect(waiting?.attachments).toEqual([shot]);
        // A tab holding words nobody else has is guarded from closing, like a draft.
        expect(conversation.unsent.value).toBe(true);

        // Taken back: whole, attachment and all, and off the chat, since no daemon anywhere has a record of it.
        conversation.turn.outbox.cancel(waiting!.messageId);
        expect(conversation.draft.value).toBe(`the setup view is too scary`);
        expect(conversation.attachments.value.map(({ name, path, status }) => ({ name, path, status }))).toEqual([{ ...shot, status: `done` }]);
        expect(conversation.turn.foot.value).toEqual([]);
        expect(conversation.begun.value).toBe(false);
    });

    it(`sends waiting words again under the id they first went out with, and follows the turn they start`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockRejectedValue(new TypeError(`Failed to fetch`));
        await sendUnheard(conversation, `tidy the docs`, settings);
        const [waiting] = conversation.turn.outbox.entries.value;
        // Read off, not matched against: an asymmetric matcher in toMatchObject writes itself into the object it reads.
        expect(waiting?.text).toBe(`tidy the docs`);
        expect(waiting?.messageId).toMatch(/^[\da-f-]{36}$/u);

        // The sandbox is back, and starts a turn with the words.
        daemon.mockReset();
        daemon.mockImplementation((procedure: string) => {
            if (procedure === `agent.run`) {
                return Promise.resolve({ delivered: `started`, run: `r1` });
            }
            if (procedure === `agent.attach`) {
                return Promise.resolve(chunkStream([frameOf(head({ prompt: `tidy the docs` })), frameOf({ kind: `end` })], `close`));
            }
            return Promise.resolve({ ok: true });
        });
        await conversation.turn.outbox.flush();

        const runs = daemon.mock.calls.filter(([procedure]) => procedure === `agent.run`);
        expect(runs.map(([, body]) => body)).toEqual([expect.objectContaining({ messageId: waiting!.messageId })]);
        expect(conversation.turn.outbox.entries.value).toEqual([]);
        // One prompt, the sandbox's own, and nothing left waiting below it.
        await waitFor(() => expect(conversation.transcript.messages.value.filter((message) => message.role === `user`)).toHaveLength(1));
        expect(conversation.turn.foot.value).toEqual([]);
    });

    // A chat outlives a switch: a home kept for the way back, a closed tab whose words are still on the outbox's ladder.
    // Aimed at "whichever sandbox is active", those words went to the sandbox switched to, which took them as a
    // conversation of its own, and the old chat stood on the new sandbox's board as if it had started there.
    it(`sends words still waiting after a sandbox switch to the sandbox they were written in`, async () => {
        activeSandboxId.value = `sb-old`;
        const conversation = new Conversation(`c1`);
        daemon.mockRejectedValue(new TypeError(`Failed to fetch`));
        await sendUnheard(conversation, `tidy the docs`, settings);
        expect(conversation.turn.outbox.entries.value).toHaveLength(1);

        activeSandboxId.value = `sb-new`;
        daemon.mockReset();
        daemon.mockImplementation((procedure: string) => {
            if (procedure === `agent.run`) {
                return Promise.resolve({ delivered: `started`, run: `r1` });
            }
            if (procedure === `agent.attach`) {
                return Promise.resolve(chunkStream([frameOf(head({ prompt: `tidy the docs` })), frameOf({ kind: `end` })], `close`));
            }
            return Promise.resolve({ ok: true });
        });
        await conversation.turn.outbox.flush();

        expect(conversation.turn.outbox.entries.value).toEqual([]);
        expect(proceduresAimedAt(`sb-old`)).toContain(`agent.run`);
        // Nothing reached the sandbox switched to, by name or as the active one.
        expect(daemon.mock.calls.every(([, , options]) => options?.context?.at === `sb-old`)).toBe(true);
    });

    // A Stop on a send that never became a turn cut nothing short: there is nothing behind it to resume.
    it(`hands the words back, and says no turn was cut short, when the stopped send never became one`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation((procedure, input, options) => {
            // The stop never reaches the daemon either, so this window draws the ending itself.
            if (procedure === `agent.stop`) {
                return Promise.reject(daemonRefusal(404));
            }
            if (procedure !== `agent.run`) {
                return Promise.resolve({});
            }
            // Hangs exactly as a send into a stalled daemon does, and dies the way fetch does when Stop aborts it.
            return new Promise<never>((_resolve, reject) => {
                options?.signal?.addEventListener(`abort`, () => reject(new DOMException(`aborted`, `AbortError`)));
            });
        });

        const turn = conversation.turn.send(`the setup view is too scary`, settings);
        expect(conversation.turn.streaming.value).toBe(true);
        conversation.turn.stop();
        await turn;

        expect(conversation.turn.cutShort.value).toBe(false);
        expect(conversation.draft.value).toBe(`the setup view is too scary`);
        // A Stop is the user's own doing, so it says so and nothing more: no error line over a send they cancelled.
        expect(conversation.transcript.messages.value.map((message) => [message.role, message.text])).toEqual([[`notice`, `Stopped.`]]);
        expect(conversation.error.value).toBeNull();
    });

    it(`replays the held message once the account is reconnected`, async () => {
        const conversation = new Conversation(`c1`);
        daemon.mockImplementation(
            turnDaemon([{ kind: `error`, code: `claude-reauth`, message: `Claude sign-in was revoked, reconnect the account.` }]),
        );
        await conversation.turn.send(`land the branch`, {
            agent: `claude`,
            harness: `native`,
            actsAs: undefined,
            startIn: undefined,
            model: `opus`,
            effort: `medium`,
            thinking: false,
            fast: false,
            account: `acct-dead`,
        });

        // The reconnect lands on the same account id (the daemon's one connect rule), so releasing the held words names
        // no account: they run where the conversation already runs.
        daemon.mockImplementation(turnDaemon([{ kind: `delta`, text: `Landed.` }], { head: () => ({ prompt: `land the branch` }) }));
        await conversation.turn.resume();

        const released = daemon.mock.calls.find(([procedure]) => procedure === `agent.queueResume`);
        expect(wire(released?.[1])).toMatchObject({ conversationId: `c1`, routing: { agent: `claude` } });
        expect(wire(released?.[1])[`routing`]).not.toHaveProperty(`account`);
        expect(conversation.transcript.messages.value.map(({ role, text }) => ({ role, text }))).toEqual([
            { role: `notice`, text: expect.stringContaining(`revoked`) as unknown as string },
            { role: `user`, text: `land the branch` },
            { role: `assistant`, text: `Landed.` },
        ]);
    });
});

// A minimized or fully occluded window gets no requestAnimationFrame; the clock needs a fallback timer so the
// transcript doesn't go stale in it.
describe(`the transcript's clock`, () => {
    it(`applies frames on its own timer when the window never delivers one`, async () => {
        const conversation = new Conversation(`c-parked`);
        // Frames requested but never delivered, as with a minimized window.
        stubGlobal(`requestAnimationFrame`, () => 0);
        daemon.mockImplementation(turnDaemon([{ kind: `delta`, text: `hi` }], { stayOpen: true }));

        const turn = conversation.turn.send(`go`, settings);

        await waitFor(() => expect(conversation.transcript.messages.value.at(-1)).toMatchObject({ role: `assistant`, text: `hi` }), {
            timeout: 2_000,
        });

        conversation.turn.stop();
        await turn;
    });

    // The daemon's transcript index and the bubble's position are different numbers that diverge once a local notice
    // is drawn; rewinding must use the daemon's index, not the bubble's.
    it(`rewinds by the daemon's transcript index and truncates by the bubble's, then drops the session`, async () => {
        const conversation = new Conversation(`c-rewind`);
        daemon.mockImplementation(
            turnDaemon([
                { kind: `session`, sessionId: `s-1` },
                // index 0: the daemon has this turn's user message at the head of its record.
                { kind: `checkpoint`, id: `cp-1`, index: 0 },
                { kind: `delta`, text: `done` },
                { kind: `done` },
            ]),
        );
        await conversation.turn.send(`first`, settings);
        expect(conversation.session.value).toEqual(expect.any(Object));

        const user = conversation.transcript.messages.value[0];
        expect(user).toMatchObject({ role: `user`, checkpointId: `cp-1`, rewindIndex: 0 });

        daemon.mockResolvedValue({ snapshot: `cp-1`, dropped: 2 });
        expect(await conversation.transcript.rewindTo(user!)).toBe(true);

        expect(daemon).toHaveBeenLastCalledWith(
            `agent.rewind`,
            { conversationId: `c-rewind`, index: 0, messageId: user?.messageId },
            { context: { at: undefined } },
        );
        expect(user?.messageId).toEqual(expect.any(String));
        // Everything from the rewound message on is gone and the session drops; the notice is the only place that says
        // so, including that the workspace moved too.
        expect(conversation.transcript.messages.value).toEqual([
            expect.objectContaining({ role: `notice`, text: `Went back: 2 messages dropped, files restored.` }),
        ]);
        expect(conversation.session.value).toBeUndefined();
    });
});

// TranscriptView.placeAsAgent: the tab's half of agents.place. The daemon appends the row and drops the provider
// session; a refusal must move nothing here either.
describe(`Conversation placeAsAgent`, () => {
    it(`appends a marked agent bubble and drops the session, so the next send starts a fresh thread`, async () => {
        const conversation = new Conversation(`c-place`);
        daemon.mockImplementation(turnDaemon([{ kind: `session`, sessionId: `s-1` }, { kind: `delta`, text: `done` }, { kind: `done` }]));
        await conversation.turn.send(`first`, settings);
        expect(conversation.session.value).toEqual(expect.any(Object));

        daemon.mockResolvedValue({ ok: true });
        expect(await conversation.transcript.placeAsAgent(`I checked the tests.`)).toBe(true);

        expect(daemon).toHaveBeenLastCalledWith(`agents.place`, { id: `c-place`, text: `I checked the tests.` }, { context: { at: undefined } });
        // The bubble reads as the agent's, carrying the mark whose one audience is the human re-reading this.
        expect(conversation.transcript.messages.value.at(-1)).toMatchObject({ role: `assistant`, text: `I checked the tests.`, placed: true });
        // And the local session matches the daemon's forgotten one: the next send resumes nothing.
        expect(conversation.session.value).toBeUndefined();
    });

    // The answer placed after a crashed turn is the conversation's last word: the tab stayed red until the next turn
    // started (2026-10-21).
    it(`takes a crashed turn's failure off the tab once an answer is placed after it`, async () => {
        const conversation = new Conversation(`c-place-crashed`);
        daemon.mockImplementation(
            turnDaemon([
                { kind: `session`, sessionId: `s-1` },
                { kind: `error`, message: `Claude Code process exited with code 1` },
                { kind: `done` },
            ]),
        );
        await conversation.turn.send(`first`, settings);
        expect(conversation.status.value).toBe(`error`);

        daemon.mockResolvedValue({ ok: true });
        expect(await conversation.transcript.placeAsAgent(`I checked the tests.`)).toBe(true);
        expect(conversation.status.value).toBe(`idle`);
    });
});

// Conversation.box: a conversation homed in another sandbox. No leg (send, attach, stop) may point at the wrong box, and
// this browser streams no roster of that one, so the daemon's ack is what registers it.
it(`runs, follows and stops a turn on the box its conversation is homed in, registered from the ack`, async () => {
    const conversation = new Conversation(`c-elsewhere`);
    conversation.box.value = `sbx-there`;
    daemon.mockImplementation(turnDaemon([{ kind: `delta`, text: `working` }], { stayOpen: true }));

    const sending = conversation.turn.send(`long one`, settings);
    await waitFor(() => expect(proceduresAimedAt(`sbx-there`)).toContain(`agent.attach`));
    conversation.turn.stop();
    await sending;
    expect(conversation.registered.value).toBe(true);

    expect(proceduresAimedAt(`sbx-there`)).toEqual([`agent.run`, `agent.attach`, `agent.stop`]);
    expect(proceduresAimedAt(undefined)).toEqual([]);
});

// Paging back through a conversation longer than one window. The daemon answers a transcript read with the most
// recent turns and says where they start (sessions/transcript-record.ts); paging back must not cost what's
// already on screen.
describe(`older history`, () => {
    // The daemon's answer to `agents.transcript` with a `before`, as the typed client hands it back.
    const olderPage = (messages: TranscriptRow[], from: number, more: boolean): { messages: TranscriptRow[]; from: number; more: boolean } => ({
        messages,
        from,
        more,
    });

    const opened = (): Conversation => {
        const conversation = new Conversation(`c1`);
        conversation.transcript.restoreMessages(
            [
                { role: `user`, text: `turn 20` },
                { role: `assistant`, text: `answer 20` },
            ],
            { from: 40, more: true },
        );
        return conversation;
    };

    it(`puts the older page above what is drawn and moves the cursor to it`, async () => {
        const conversation = opened();
        daemon.mockResolvedValue(
            olderPage(
                [
                    { role: `user`, text: `turn 19` },
                    { role: `assistant`, text: `answer 19` },
                ],
                38,
                true,
            ),
        );

        await conversation.transcript.loadOlder();

        expect(conversation.transcript.messages.value.map(({ text }) => text)).toEqual([`turn 19`, `answer 19`, `turn 20`, `answer 20`]);
        expect(conversation.transcript.historyFrom.value).toBe(38);
        expect(conversation.transcript.historyMore.value).toBe(true);
        expect(daemon.mock.calls).toEqual([[`agents.transcript`, { id: `c1`, before: 40 }, { context: { at: undefined } }]]);
    });

    it(`replaces page-context prompts when the contiguous prompt arrives`, async () => {
        const conversation = new Conversation(`c1`);
        conversation.transcript.restoreMessages([{ role: `assistant`, text: `tail` }], {
            from: 400,
            more: true,
            prompt: { row: { role: `user`, text: `question` }, from: 0 },
        });
        daemon.mockResolvedValue({ messages: [{ role: `user`, text: `question` }, { role: `assistant`, text: `beginning` }], from: 0, more: false });

        await conversation.transcript.loadOlder();

        expect(conversation.transcript.messages.value.map(({ text }) => text)).toEqual([`question`, `beginning`, `tail`]);
        expect(conversation.transcript.historyPrompt.value).toBeUndefined();
    });

    // Two presses against one cursor are the same page twice; the second is refused rather than queued.
    it(`reads one page per cursor however many times it is asked`, async () => {
        const conversation = opened();
        daemon.mockResolvedValue(olderPage([{ role: `user`, text: `turn 19` }], 38, true));

        await Promise.all([conversation.transcript.loadOlder(), conversation.transcript.loadOlder()]);

        expect(daemon.mock.calls).toEqual([[`agents.transcript`, { id: `c1`, before: 40 }, { context: { at: undefined } }]]);
        expect(conversation.transcript.messages.value.map(({ text }) => text)).toEqual([`turn 19`, `turn 20`, `answer 20`]);
    });
});

// An app errand whose words need a read first (a land conflict's fresh report). The turn opens at the call, so the chat
// shows the errand's row and the working line through that read rather than nothing; the read's answer decides
// whether anything is sent at all, and nothing about a turn that never went is left behind.
describe(`TurnClient.startErrand`, () => {
    const opening = errands().landConflict.opening;
    const prompt = `${opening}\n\nWhat blocked the land:\nroot\n  - a.ts`;
    // Every procedure this test's conversation called, in order.
    const asked = (): string[] => daemon.mock.calls.map(([procedure]) => procedure);

    it(`opens the turn under the errand's row before its words exist, then sends the words it composed`, async () => {
        const conversation = new Conversation(`c-errand`);
        daemon.mockImplementation(turnDaemon([{ kind: `done` }]));
        let answer: (words: string) => void = () => undefined;
        const taken = conversation.turn.startErrand(opening, () => new Promise((settle) => (answer = settle)));

        // Before the read answers: the row the transcript folds by its opening, a running turn, and nothing sent.
        expect(conversation.transcript.messages.value.map(({ role, text }) => ({ role, text }))).toEqual([{ role: `user`, text: opening }]);
        expect(conversation.turn.streaming.value).toBe(true);
        expect(conversation.turn.turnStartedAt.value).toBeGreaterThan(0);
        expect(asked()).toEqual([]);

        answer(prompt);

        expect(await taken).toBe(true);
        expect(turnBodies().map((body) => body[`prompt`])).toEqual([prompt]);
        await waitFor(() => expect(conversation.turn.streaming.value).toBe(false));
        expect(conversation.transcript.messages.value[0]).toMatchObject({ role: `user`, text: prompt });
    });

    // Not every read honours an abort (a re-judging land already on its way, a transport that keeps going): the Stop is
    // the reader's, so it ends the turn in the frame it was pressed rather than whenever that read gets round to it.
    it(`ends a Stop pressed while composing at once, even over a read that ignores the abort`, async () => {
        const conversation = new Conversation(`c-errand`);
        daemon.mockImplementation(turnDaemon([]));
        let finish: (words: string) => void = () => undefined;
        const taken = conversation.turn.startErrand(opening, () => new Promise((settle) => (finish = settle)));

        conversation.turn.stop();

        expect(await taken).toBe(false);
        expect(conversation.turn.streaming.value).toBe(false);
        expect(conversation.transcript.messages.value).toEqual([]);
        // Its late answer names a turn that is already gone, so nothing is sent on it.
        finish(prompt);
        await Promise.resolve();
        expect(asked()).toEqual([]);
        expect(conversation.transcript.messages.value).toEqual([]);
    });

    // The caller owns this sentence (the board's strip, the review's error line); the chat's own error line would be a
    // second copy of it under a row that is already gone.
    it(`hands a failed read to the caller and takes the turn back without an error of its own`, async () => {
        const conversation = new Conversation(`c-errand`);

        await expect(
            conversation.turn.startErrand(opening, async () => {
                throw new Error(`the report could not be read`);
            }),
        ).rejects.toThrow(`the report could not be read`);

        expect(conversation.transcript.messages.value).toEqual([]);
        expect(conversation.turn.streaming.value).toBe(false);
        expect(conversation.error.value).toBeNull();
    });
});

// Where a conversation's calls go: the sandbox it was placed in, else the one it opened in. That reads as no box at all
// only while it is the active one, so nothing it does after a switch can land on the sandbox switched to.
describe(`a conversation's sandbox`, () => {
    it(`is the active one while the browser points there, and the one it opened in after a switch`, () => {
        activeSandboxId.value = `sb-old`;
        const conversation = new Conversation(`c1`);
        expect(conversation.box.value).toBeUndefined();

        activeSandboxId.value = `sb-new`;
        expect(conversation.box.value).toBe(`sb-old`);

        activeSandboxId.value = `sb-old`;
        expect(conversation.box.value).toBeUndefined();
    });

    it(`is wherever it was placed, and only the placement is what a tab keeps`, () => {
        activeSandboxId.value = `sb-old`;
        const conversation = new Conversation(`c1`);
        conversation.box.value = `sb-elsewhere`;
        expect(conversation.box.value).toBe(`sb-elsewhere`);
        expect(snapshotTab(conversation).box).toBe(`sb-elsewhere`);

        // Placed back here, through its own ref: an assignment to `conversation.box.value` would narrow the read below.
        const { box } = conversation;
        box.value = undefined;
        activeSandboxId.value = `sb-new`;
        // Its calls go home, but the tab it is saved as names no box: restored there, it is that sandbox's own chat.
        expect(conversation.box.value).toBe(`sb-old`);
        expect(snapshotTab(conversation).box).toBeUndefined();
    });

    // A person's home conversation has the same id in every sandbox (ids/conversation-ids.ts homeConversationId).
    it(`mirrors its transcript under its sandbox, so two sandboxes' chats of one id never paint each other`, () => {
        activeSandboxId.value = `sb-old`;
        const old = new Conversation(`home-a1b2c3`);
        activeSandboxId.value = `sb-new`;
        const fresh = new Conversation(`home-a1b2c3`);

        expect(mirrorKeyOf(fresh)).not.toBe(mirrorKeyOf(old));
        expect(mirrorKeyOf(old)).toBe(mirrorKey(`sb-old`, `home-a1b2c3`));
        expect(mirrorKeyOf(fresh)).toBe(mirrorKey(`sb-new`, `home-a1b2c3`));
    });
});

// A turn's `terminal` and `browser` facts relayed from a runner (`runner` set): the session is the runner's, so the
// conversation holds the runner's terminal tab and the runner's window under the name this sandbox lists it by, and
// nothing is surfaced in this sandbox's own lists, where no such session is.
describe(`a turn relayed from a runner`, () => {
    const TURN: TurnContext = { run: `run-1`, provider: `claude`, account: undefined, harness: `native` };

    it(`holds the runner's own terminal tab and browser window`, () => {
        const chat = new Conversation(`conv-1`);
        applyTurnEntry(chat, { kind: `fact`, seq: 1, fact: { kind: `terminal`, session: `agent-9`, runner: `rog` } }, TURN, false);
        applyTurnEntry(chat, { kind: `fact`, seq: 2, fact: { kind: `browser`, session: `browser-9`, runner: `rog` } }, TURN, false);
        expect([chat.agentTerminal.value, chat.agentBrowser.value]).toEqual([`runner~rog~conv-1~agent-9`, `rog~browser-9`]);
    });
});

// On this computer the pick that asked for a plan is spent by its approval: left standing, the next message planned again.
describe(`a plan approved with an agent on this computer`, () => {
    afterEach(() => {
        window.__INTENTIC_LOCAL__ = undefined;
    });
    const TURN: TurnContext = { run: `run-1`, provider: `claude`, account: undefined, harness: `native` };
    const planned = (): Conversation => {
        const chat = new Conversation(`conv-1`);
        chat.selection.apply({ kind: `set`, picks: { modePick: `plan` } });
        applyTurnEntry(chat, { kind: `fact`, seq: 1, fact: { kind: `mode`, mode: `plan` } }, TURN, false);
        applyTurnEntry(chat, { kind: `fact`, seq: 2, fact: { kind: `mode`, mode: `default` } }, TURN, false);
        return chat;
    };

    it(`leaves the next message on the posture the turn moved to`, () => {
        window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:4100`, token: `t`, id: `f`, name: `notes`, path: `/home/me/notes` };
        expect(planned().selection.mode.value).toBe(`default`);
    });

    it(`keeps the pick in a sandbox, where a chat's mode is its own`, () => {
        expect(planned().selection.mode.value).toBe(`plan`);
    });
});
