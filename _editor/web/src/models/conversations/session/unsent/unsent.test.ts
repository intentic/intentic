import type { AttachFrame, TurnFact } from "@intentic/sandbox-contract/events/agent-events";
import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import { userRow } from "@intentic/sandbox-contract/transcript-fold";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { AsyncIteratorClass } from "@orpc/client";
import { computed } from "vue";
import { SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import type { SandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import { providerAccounts } from "../../../providers/providerAccounts";
import { turnDefaults } from "../../run/turnDefaults";
import { departureOf } from "../runPhase";

// A whole conversation against a sandbox that is still preparing its turn: nothing of it has gone to its provider yet, so
// a stop hands the words back, and a pick moves the turn. What the sandbox says is pushed by hand, a frame at a time.

const run = jest.fn<SandboxRpc["agent"]["run"]>();
const attach = jest.fn<SandboxRpc["agent"]["attach"]>();
const stop = jest.fn<SandboxRpc["agent"]["stop"]>();
const queueRemove = jest.fn<SandboxRpc["agent"]["queueRemove"]>();
const queueResume = jest.fn<SandboxRpc["agent"]["queueResume"]>();
const rerouteTurn = jest.fn<SandboxRpc["agent"]["rerouteTurn"]>();
const pick = jest.fn<SandboxRpc["agent"]["pick"]>();
// a conversation reaches the daemon through the plain client, with no seam to hand it; only the daemon stands in.
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({ agent: { run, attach, stop, queueRemove, queueResume, rerouteTurn, pick } }),
}));
// the model lists are read once per page, and nothing here is about them.
jest.doMock("../../accounts/useChat-catalog", () => ({ loadProviderModels: jest.fn(async () => {}) }));

const { Conversation } = await import("../conversation");
const { conversationView } = await import("../../panel/useChat-view");

const REFUSAL = {
    role: `notice`,
    text: `The sandbox is short of memory. Message held: send again to start anyway.`,
    noticeAction: `sendAnyway`,
    noticeCode: { code: `memoryHeld`, params: { message: `The sandbox is short of memory.`, error: `sandbox-memory-low` } },
} as const;

// One run's attach stream, which the test speaks for.
const streamOf = (runId: string) => {
    const frames: AttachFrame[] = [];
    let wake: (() => void) | undefined;
    let seq = 0;
    const push = (frame: AttachFrame): void => {
        frames.push(frame);
        wake?.();
    };
    return {
        head: (
            prompt: string,
            messageId: string,
            { unsent = true, files = [] }: { readonly unsent?: boolean; readonly files?: readonly string[] } = {},
        ): void =>
            push({
                kind: `attached`,
                run: runId,
                startedAt: 1_000,
                seq,
                rows: [{ ...userRow(prompt, 1_000, files, messageId), run: runId, rowId: `${runId}-0` }],
                ...(unsent ? { unsent } : {}),
            }),
        // The head of a run called back, which has no rows left.
        empty: (): void => push({ kind: `attached`, run: runId, startedAt: 1_000, seq, rows: [] }),
        drop: (): void => push({ kind: `patch`, seq: (seq += 1), patch: { op: `drop`, index: 0, rowId: `${runId}-0` } }),
        // The one row a turn refused for memory is left with, once its message is taken out (failure-rows.ts heldRow).
        refusal: (): void => push({ kind: `patch`, seq: (seq += 1), patch: { op: `append`, row: { ...REFUSAL, run: runId, rowId: `${runId}-refusal` } } }),
        // The head of a run refused before this window reached it: the message already gone from its rows.
        refused: (): void => push({ kind: `attached`, run: runId, startedAt: 1_000, seq, rows: [{ ...REFUSAL, run: runId, rowId: `${runId}-refusal` }] }),
        fact: (fact: TurnFact): void => push({ kind: `fact`, seq: (seq += 1), fact }),
        end: (): void => push({ kind: `end` }),
        frames: (): AsyncIteratorClass<AttachFrame, unknown, void> =>
            new AsyncIteratorClass<AttachFrame, unknown, void>(
                async () => {
                    while (frames.length === 0) {
                        await new Promise<void>((resolve) => (wake = resolve));
                    }
                    return { done: false, value: frames.shift()! };
                },
                async () => undefined,
            ),
    };
};

const WORDS = `fix the login bug`;

// A chat whose first message was just sent and is being prepared: the sandbox took it as `r1` and said nothing has left.
const preparing = async (files: readonly string[] = []) => {
    const chat = new Conversation();
    const streams = { r1: streamOf(`r1`), r2: streamOf(`r2`) };
    run.mockImplementation(async () => ({ delivered: `started`, run: `r1` }));
    attach.mockImplementation(async ({ run: named }) => streams[(named ?? `r1`) as `r1` | `r2`].frames());
    const sent = chat.turn.say(
        WORDS,
        files.map((path) => ({ name: path, path })),
    );
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const messageId = run.mock.calls[0]![0].messageId!;
    streams.r1.head(WORDS, messageId, { files });
    await waitFor(() => expect(departureOf(chat.turn.phase.value)).toBe(`waiting`));
    return { chat, streams, sent, messageId };
};

// The queue as a stop that called the turn back leaves it.
const returned = (id: string): ConversationQueue => ({
    items: [{ id, text: WORDS, voice: `person`, queuedAt: 1_000, revision: 4 }],
    revision: 4,
    paused: `stopped`,
});
const texts = (chat: InstanceType<typeof Conversation>): string[] => chat.transcript.messages.value.map((message) => message.text);

beforeEach(() => {
    turnDefaults.models.value = { claude: `opus`, codex: `gpt`, grok: `` };
    turnDefaults.provider.value = `claude`;
    stubGlobal(`requestAnimationFrame`, (callback: FrameRequestCallback): number => {
        callback(0);
        return 0;
    });
    stubGlobal(`cancelAnimationFrame`, () => {});
});

afterEach(() => {
    unstubAllGlobals();
    providerAccounts.value = { ...providerAccounts.value, claude: [] };
    for (const procedure of [run, attach, stop, queueRemove, queueResume, rerouteTurn, pick]) {
        procedure.mockReset();
    }
});

// 2026-12-28, peak-bknq: a sandbox short of memory refused the turn, which took the message out of its rows, and had it in
// its queue only 20 seconds later. All that time the chat said a message was held and drew none.
describe(`a turn refused at the door`, () => {
    // What the pane draws of the queue (ChatHeldMessages): the words, and why they wait.
    const heldIn = (chat: InstanceType<typeof Conversation>) => {
        const view = conversationView(computed(() => chat));
        return { words: view.waiting.value.map((message) => message.text), paused: view.queuePaused.value };
    };
    const HELD: ReturnType<typeof heldIn> = { words: [WORDS], paused: `refused` };
    const queueOf = (id: string, revision: number): ConversationQueue => ({
        items: returned(id).items.map((item) => ({ ...item, revision })),
        revision,
        paused: `refused`,
    });

    it(`holds the message from the refusal on, through the turn's close, until the sandbox's queue has it`, async () => {
        const { chat, streams, sent, messageId } = await preparing([`shot.png`]);
        streams.r1.drop();
        streams.r1.refusal();
        await waitFor(() => expect(texts(chat)).toEqual([REFUSAL.text]));
        expect(heldIn(chat)).toEqual(HELD);
        expect(conversationView(computed(() => chat)).waiting.value[0]).toMatchObject({ id: messageId, voice: `person`, attachments: [`shot.png`] });

        streams.r1.end();
        await sent;
        expect(chat.queue.value).toBeUndefined();
        expect(heldIn(chat)).toEqual(HELD);

        chat.queue.value = queueOf(messageId, 1);
        expect(chat.turn.handed.holds(messageId)).toBe(false);
        expect(heldIn(chat)).toEqual(HELD);
        // The sandbox speaks for it from here: gone from its queue is gone.
        chat.queue.value = { items: [], revision: 2 };
        expect(heldIn(chat)).toEqual({ words: [], paused: undefined });
    });

    it(`holds it where the run was refused before this window reached it`, async () => {
        const chat = new Conversation();
        const stream = streamOf(`r1`);
        run.mockImplementation(async () => ({ delivered: `started`, run: `r1` }));
        attach.mockImplementation(async () => stream.frames());
        void chat.turn.say(WORDS);
        stream.refused();
        await waitFor(() => expect(texts(chat)).toEqual([REFUSAL.text]));
        expect(heldIn(chat)).toEqual(HELD);
    });

    // Sent again and refused again: the queue it went out of is heard late, and is not the one it goes back to.
    it(`keeps it through a queue from before it was put back`, async () => {
        const { chat, streams, messageId } = await preparing();
        streams.r1.drop();
        streams.r1.refusal();
        await waitFor(() => expect(heldIn(chat)).toEqual(HELD));
        chat.queue.value = { items: [], revision: 7 };
        expect(heldIn(chat)).toEqual(HELD);
        chat.queue.value = queueOf(messageId, 8);
        expect(heldIn(chat)).toEqual(HELD);
        expect(chat.turn.handed.holds(messageId)).toBe(false);
    });

    it(`makes a press on it once the refused turn has closed, which is when the sandbox has it to act on`, async () => {
        const { chat, streams, sent, messageId } = await preparing();
        streams.r1.drop();
        streams.r1.refusal();
        await waitFor(() => expect(heldIn(chat)).toEqual(HELD));
        queueResume.mockImplementation(async () => ({ queue: { items: [], revision: 9 } }));
        const pressed = chat.turn.resume([messageId]);
        await Bun.sleep(20);
        expect(queueResume).not.toHaveBeenCalled();
        streams.r1.end();
        await sent;
        await pressed;
        expect(queueResume).toHaveBeenCalledTimes(1);
    });

    it(`draws it from the press that lets it go until the turn that has it does`, async () => {
        const { chat, streams, sent, messageId } = await preparing();
        streams.r1.drop();
        streams.r1.refusal();
        streams.r1.end();
        await sent;
        chat.queue.value = queueOf(messageId, 8);
        queueResume.mockImplementation(async () => ({ run: `r2`, queue: { items: [], revision: 9 } }));
        attach.mockImplementation(async () => streams.r2.frames());
        void chat.turn.resume([messageId]);
        await waitFor(() => expect(heldIn(chat).words).toEqual([]));
        expect(chat.turn.sending.shown.value.map((words) => words.text)).toEqual([WORDS]);
        streams.r2.head(WORDS, messageId);
        await waitFor(() => expect(texts(chat)).toContain(WORDS));
        expect(chat.turn.sending.shown.value).toEqual([]);
    });

    it(`takes it back into the composer at the press, and out of the queue at the revision the sandbox filed it under`, async () => {
        const { chat, streams, sent, messageId } = await preparing();
        streams.r1.drop();
        streams.r1.refusal();
        await waitFor(() => expect(heldIn(chat)).toEqual(HELD));
        queueRemove.mockImplementation(async () => ({ items: [], revision: 9 }));
        const taken = chat.turn.back.unqueue(conversationView(computed(() => chat)).waiting.value[0]!);
        expect([chat.draft.value, heldIn(chat).words]).toEqual([WORDS, []]);
        streams.r1.end();
        await sent;
        chat.queue.value = queueOf(messageId, 8);
        expect(await taken).toBe(true);
        expect(queueRemove.mock.calls[0]![0]).toMatchObject({ id: messageId, revision: 8 });
        expect([chat.draft.value, heldIn(chat).words]).toEqual([WORDS, []]);
    });
});

// Its bubble goes at the answer, and the queue every window draws may be a while on its way.
it(`shows a message the sandbox queued until its queue is heard here`, async () => {
    const chat = new Conversation();
    run.mockImplementation(async () => ({ delivered: `queued` }));
    attach.mockImplementation(async () => streamOf(`r1`).frames());
    void chat.turn.say(WORDS);
    await waitFor(() => expect(texts(chat)).toEqual([]));
    expect(chat.turn.sending.shown.value.map((words) => words.text)).toEqual([WORDS]);
    chat.queue.value = returned(run.mock.calls[0]![0].messageId!);
    expect(chat.turn.sending.shown.value).toEqual([]);
});

describe(`a stop before anything was sent`, () => {
    it(`puts the words back in the composer the moment the turn is called back, long before it has unwound`, async () => {
        const { chat, streams, sent, messageId } = await preparing();
        let answer: (answer: Awaited<ReturnType<SandboxRpc["agent"]["stop"]>>) => void = () => undefined;
        stop.mockImplementation(() => new Promise((resolve) => (answer = resolve)) as never);
        queueRemove.mockImplementation(async () => ({ items: [], revision: 5, unopened: true }));

        chat.turn.stop();
        expect(chat.draft.value).toBe(``);

        streams.r1.drop();
        streams.r1.fact({ kind: `unsent` });
        await waitFor(() => expect(chat.draft.value).toBe(WORDS));
        expect(texts(chat)).toEqual([]);
        expect(chat.turn.back.calledBack.value).toEqual({ provider: `claude`, here: true });
        // Still unwinding: the message waits in the sandbox's queue for a moment, which this chat does not show.
        expect(chat.turn.streaming.value).toBe(true);
        expect(chat.turn.back.takingBack.value).toBe(messageId);

        answer({ stopped: true, unsent: { messages: [messageId], queue: returned(messageId) } });
        await waitFor(() => expect(queueRemove).toHaveBeenCalledTimes(1));
        expect(queueRemove.mock.calls[0]![0]).toEqual({ conversationId: chat.conversationId, id: messageId, revision: 4 });
        streams.r1.end();
        await sent;
        // Once, not twice, and the chat is a new one again.
        expect(chat.draft.value).toBe(WORDS);
        expect(chat.queue.value).toBeUndefined();
        expect(chat.title.value).toBeNull();
        // Nothing stopped stands here to carry on.
        expect(chat.turn.cutShort.value).toBe(false);
        expect(chat.turn.back.calledBack.value).toEqual({ provider: `claude`, here: true });
    });

    it(`leaves the chat on no account once the conversation went with its words, so the next send is placed afresh`, async () => {
        providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `home`, label: `home`, connectedAt: 1 }] };
        const { chat, streams, sent, messageId } = await preparing();
        expect([run.mock.calls[0]![0].account, chat.selection.account.value]).toEqual([`home`, `home`]);
        stop.mockImplementation(async () => ({ stopped: true, unsent: { messages: [messageId], queue: returned(messageId) } }));
        queueRemove.mockImplementation(async () => ({ items: [], revision: 5, unopened: true }));
        chat.turn.stop();
        streams.r1.drop();
        streams.r1.fact({ kind: `unsent` });
        streams.r1.end();
        await sent;
        await waitFor(() => expect(chat.selection.account.value).toBeUndefined());
    });

    it(`gives the files back with the words they went with`, async () => {
        const { chat, streams, sent, messageId } = await preparing([`shots/login.png`]);
        const waiting = returned(messageId);
        stop.mockImplementation(async () => ({
            stopped: true,
            unsent: {
                messages: [messageId],
                queue: { ...waiting, items: waiting.items.map((item) => ({ ...item, attachments: [`shots/login.png`] })) },
            },
        }));
        queueRemove.mockImplementation(async () => ({ items: [], revision: 5, unopened: true }));
        chat.turn.stop();
        streams.r1.drop();
        streams.r1.fact({ kind: `unsent` });
        streams.r1.end();
        await sent;

        expect(chat.draft.value).toBe(WORDS);
        expect(chat.attachments.value.map(({ name, path, status }) => ({ name, path, status }))).toEqual([
            { name: `login.png`, path: `shots/login.png`, status: `done` },
        ]);
    });

    it(`stands as it was when this window attaches to the same run again, and goes as the next turn opens`, async () => {
        const { chat, streams, sent, messageId } = await preparing();
        stop.mockImplementation(async () => ({ stopped: true, unsent: { messages: [messageId], queue: returned(messageId) } }));
        queueRemove.mockImplementation(async () => ({ items: [], revision: 5, unopened: true }));
        chat.turn.stop();
        streams.r1.drop();
        streams.r1.fact({ kind: `unsent` });
        streams.r1.end();
        await sent;

        // The sandbox keeps a finished run for a minute, and answers an attach with it.
        streams.r1 = streamOf(`r1`);
        streams.r1.empty();
        streams.r1.fact({ kind: `unsent` });
        streams.r1.end();
        await chat.turn.reattach();
        expect(chat.turn.back.calledBack.value).toEqual({ provider: `claude`, here: true });
        expect(chat.draft.value).toBe(WORDS);

        streams.r2.head(`next`, `m-2`);
        streams.r2.end();
        run.mockImplementation(async () => ({ delivered: `started`, run: `r2` }));
        await chat.turn.say(`next`);
        expect(chat.turn.back.calledBack.value).toBeUndefined();
    });

    it(`sends the same words again as a new message, after the first has let the conversation go`, async () => {
        const { chat, streams, sent, messageId } = await preparing();
        stop.mockImplementation(async () => ({ stopped: true, unsent: { messages: [messageId], queue: returned(messageId) } }));
        queueRemove.mockImplementation(async () => ({ items: [], revision: 5, unopened: true }));
        chat.turn.stop();
        streams.r1.drop();
        streams.r1.fact({ kind: `unsent` });
        await waitFor(() => expect(chat.draft.value).toBe(WORDS));

        run.mockImplementation(async () => ({ delivered: `started`, run: `r2` }));
        chat.draft.value = ``;
        const again = chat.turn.say(WORDS);
        expect(run).toHaveBeenCalledTimes(1);
        streams.r1.end();
        await sent;
        await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
        // The sandbox answers a message it has seen with what became of it, so this one goes under an id of its own.
        expect(run.mock.calls[1]![0].messageId).not.toBe(messageId);
        streams.r2.head(WORDS, run.mock.calls[1]![0].messageId!, { unsent: false });
        streams.r2.end();
        await again;
        expect(texts(chat)).toEqual([WORDS]);
        // The note was about the turn before.
        expect(chat.turn.back.calledBack.value).toBeUndefined();
    });

    it(`goes ahead of anything typed since, and stays there when the sandbox no longer has the message`, async () => {
        const { chat, streams, sent, messageId } = await preparing();
        stop.mockImplementation(async () => ({ stopped: true, unsent: { messages: [messageId], queue: returned(messageId) } }));
        let gone: () => void = () => undefined;
        queueRemove.mockImplementation(
            () => new Promise((_, refused) => (gone = () => refused(new SandboxHttpError(404, `no longer waiting`)))) as never,
        );
        chat.draft.value = `and the docs`;
        chat.turn.stop();
        chat.draft.value = `and the docs too`;
        streams.r1.drop();
        streams.r1.fact({ kind: `unsent` });
        await waitFor(() => expect(chat.draft.value).toBe(`${WORDS}\n\nand the docs too`));
        chat.draft.value = `${WORDS}\n\nand the docs too, please`;
        await waitFor(() => expect(queueRemove).toHaveBeenCalledTimes(1));
        gone();
        streams.r1.end();
        await sent;
        await waitFor(() => expect(chat.error.value).not.toBeNull());
        expect(chat.draft.value).toBe(`${WORDS}\n\nand the docs too, please`);
    });

    // The request left while the press was on its way: the way back comes as the turn settles.
    it(`keeps the way back of a stop that came too late`, async () => {
        const { chat, streams, sent } = await preparing();
        stop.mockImplementation(async () => ({ stopped: true }));
        chat.turn.stop();
        streams.r1.fact({ kind: `sent` });
        streams.r1.end();
        await sent;
        expect(chat.turn.cutShort.value).toBe(true);
        expect(chat.draft.value).toBe(``);
    });

    // Another window pressed it: this one says so, and leaves the words to the window that has them.
    it(`pressed elsewhere, takes no words into this composer`, async () => {
        const { chat, streams, sent } = await preparing();
        streams.r1.drop();
        streams.r1.fact({ kind: `unsent` });
        streams.r1.end();
        await sent;
        expect(chat.turn.back.calledBack.value).toEqual({ provider: `claude`, here: false });
        expect(chat.draft.value).toBe(``);
        expect(chat.turn.cutShort.value).toBe(false);
    });
});

describe(`a pick before anything was sent`, () => {
    it(`moves the turn, its message standing where it was throughout`, async () => {
        const { chat, streams, sent, messageId } = await preparing();
        let moved: () => void = () => undefined;
        rerouteTurn.mockImplementation(() => new Promise((resolve) => (moved = () => resolve({ run: `r2` }))) as never);
        const seen: string[][] = [];

        chat.selection.apply({ kind: `selectModel`, pick: { provider: `codex`, value: `gpt` } });
        await waitFor(() => expect(rerouteTurn).toHaveBeenCalledTimes(1));
        expect(rerouteTurn.mock.calls[0]![0]).toMatchObject({
            conversationId: chat.conversationId,
            run: `r1`,
            routing: { agent: `codex`, harness: `native`, model: `gpt` },
        });
        expect(chat.turn.moves.carrying.value).toBe(messageId);

        streams.r1.drop();
        streams.r1.fact({ kind: `unsent` });
        streams.r1.end();
        moved();
        await waitFor(() => expect(chat.turn.liveRun.value).toBe(`r2`));
        seen.push(texts(chat));
        streams.r2.head(WORDS, messageId);
        await waitFor(() => expect(chat.transcript.messages.value[0]?.run).toBe(`r2`));
        seen.push(texts(chat));
        expect(seen).toEqual([[WORDS], [WORDS]]);
        expect(chat.turn.back.calledBack.value).toBeUndefined();
        expect(chat.turn.moves.carrying.value).toBeUndefined();
        streams.r2.fact({ kind: `sent` });
        streams.r2.end();
        await sent;
        // It ran on the pick, so no line says the next message will.
        expect(texts(chat)).toEqual([WORDS]);
        expect(chat.selection.provider.value).toBe(`codex`);
        // The move told the sandbox the pick, so nothing tells it again.
        expect(pick).not.toHaveBeenCalled();
    });

    it(`moves it once for the last of several picks, and stops it wherever it then is`, async () => {
        const { chat, streams, sent, messageId } = await preparing();
        const answers: ((run: string) => void)[] = [];
        rerouteTurn.mockImplementation(() => new Promise((resolve) => answers.push((next) => resolve({ run: next }))) as never);
        stop.mockImplementation(async () => ({ stopped: true, unsent: { messages: [messageId], queue: returned(messageId) } }));
        queueRemove.mockImplementation(async () => ({ items: [], revision: 5, unopened: true }));

        chat.selection.apply({ kind: `selectModel`, pick: { provider: `codex`, value: `gpt` } });
        chat.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `sonnet` } });
        await waitFor(() => expect(answers).toHaveLength(1));
        expect(rerouteTurn.mock.calls[0]![0].routing).toMatchObject({ agent: `claude`, model: `sonnet` });

        chat.turn.stop();
        // Asked only once the sandbox has said which run the turn goes on as.
        expect(stop).not.toHaveBeenCalled();
        streams.r1.drop();
        streams.r1.fact({ kind: `unsent` });
        streams.r1.end();
        answers[0]!(`r2`);
        await waitFor(() => expect(stop.mock.calls.map(([body]) => body)).toEqual([{ conversationId: chat.conversationId, run: `r2` }]));
        streams.r2.head(WORDS, messageId);
        streams.r2.drop();
        streams.r2.fact({ kind: `unsent` });
        streams.r2.end();
        await sent;
        expect(chat.draft.value).toBe(WORDS);
        expect(texts(chat)).toEqual([]);
    });

    it(`leaves the turn where it is once its request has left, and keeps the pick for the next`, async () => {
        const { chat, streams, sent } = await preparing();
        rerouteTurn.mockImplementation(async () => {
            throw new SandboxHttpError(409, `already sent`);
        });
        pick.mockImplementation(async ({ conversationId: _id, ...picked }) => ({ picked }));
        chat.registered.value = true;
        chat.selection.apply({ kind: `selectModel`, pick: { provider: `codex`, value: `gpt` } });
        await waitFor(() => expect(rerouteTurn).toHaveBeenCalledTimes(1));
        // Told then as any pick made under a running turn is, for whoever starts the next one.
        await waitFor(() => expect(pick.mock.calls.map(([body]) => body)).toMatchObject([{ conversationId: chat.conversationId, agent: `codex`, model: `gpt` }]));
        streams.r1.fact({ kind: `sent` });
        streams.r1.end();
        await sent;
        expect(chat.transcript.messages.value[0]).toMatchObject({ text: WORDS, run: `r1` });
        expect(chat.selection.provider.value).toBe(`codex`);
        expect(chat.turn.back.calledBack.value).toBeUndefined();
    });
});

