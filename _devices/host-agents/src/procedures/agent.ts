import { type FixtureRouter, Frames, refuse } from "@intentic/contract-serve";
import { oneLine } from "@intentic/base/one-line";
import type { AttachFrame } from "@intentic/sandbox-contract/events/agent-events";
import { clipTitle, newConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { CONTINUE_MOVED_ON } from "@intentic/sandbox-contract/models/board/chat-situation";
import { offerOf } from "@intentic/sandbox-contract/schemas/chat-state";
import type { Run } from "../run.js";
import { queueOf } from "../cards.js";
import type { HostFolder, HostState, Queued, RunAsk } from "../state.js";
import type { StoredConversation } from "../store.js";
import { beginTurn, sayInto } from "../turns.js";

// THE CONTRACT'S `agent` GROUP ON THIS COMPUTER: say something to an agent, watch its turn, answer its cards, take back
// what still waits, stop it. Rewinding and the queue's other doors (rewording, booking, holding) are a sandbox's: the
// hello frame leaves them out, so the chat never offers them.

// How long an attach waits for the run after one the reader watched end: a waiting message's turn starts within a moment.
const NEXT_RUN_WAIT_MS = 3_000;

const wordsOf = (ask: RunAsk): string => (ask.continues === true ? `Continue from where you stopped.` : ask.prompt);

// A conversation's record as its first message opens it, made at once: the window that sent it asks for the
// conversation in the same moment. A message that names no harness starts on the first there is, and the turn settles
// which one this place can actually run before it starts anything (turns.ts).
const opened = (state: HostState, folder: HostFolder, id: string, ask: RunAsk, prompt: string): StoredConversation => {
    const at = state.now();
    const record: StoredConversation = {
        v: 1,
        id,
        folder: folder.root,
        provider: ask.agent ?? state.harnesses[0]?.id ?? `claude`,
        status: `idle`,
        createdAt: at,
        updatedAt: at,
        turns: 0,
        toolUses: 0,
        rows: [],
    };
    // Opened to ask first: only an older window's composer still says so. From here on the conversation's own answer holds
    // (`agents.autoApprove`), not each message's.
    if (ask.permissionMode === `default`) {
        record.asks = true;
    }
    const title = ask.title ?? (prompt.trim() === `` ? undefined : clipTitle(oneLine(prompt)));
    if (title !== undefined) {
        record.title = title;
    }
    return record;
};

const ended = (): Frames<AttachFrame> =>
    new Frames((sink) => {
        sink.emit({ kind: `end` });
        sink.close();
        return () => undefined;
    });

const watching = (run: Run): Frames<AttachFrame> =>
    new Frames((sink) => {
        run.attach(sink);
        return () => undefined;
    });

// The run after `after`, waited for a moment where the reader watched that one end.
const runAfter = (state: HostState, folder: HostFolder, id: string, after: string): Promise<Run | undefined> =>
    new Promise((resolve) => {
        const current = state.liveIn(folder, id)?.run;
        if (current !== undefined && current.id !== after) {
            resolve(current);
            return;
        }
        const waiters = state.nextRun.get(id) ?? new Set<() => void>();
        state.nextRun.set(id, waiters);
        const wake = (): void => {
            clearTimeout(timer);
            waiters.delete(wake);
            if (waiters.size === 0) {
                state.nextRun.delete(id);
            }
            resolve(state.liveIn(folder, id)?.run);
        };
        const timer = setTimeout(wake, NEXT_RUN_WAIT_MS);
        waiters.add(wake);
    });

export const agentProcedures = (state: HostState, folder: HostFolder) =>
    ({
        run: async (ask) => {
            await state.loaded;
            const id = ask.conversationId ?? newConversationId();
            const prompt = wordsOf(ask);
            const queued: Queued = { prompt, attachments: ask.attachments ?? [], ask };
            const held = state.records.get(id);
            if (held !== undefined && held.folder !== folder.root) {
                return refuse(`That conversation works in another folder.`, 409);
            }
            // A Continue names the ending it was offered on: one read before the conversation moved on starts nothing.
            if (ask.continues === true && ask.offer !== undefined && held !== undefined && ask.offer !== offerOf(state.card(held).chat, `continue`)?.id) {
                return refuse(CONTINUE_MOVED_ON, 409);
            }
            const turn = state.live.get(id);
            if (turn !== undefined && held !== undefined) {
                return sayInto(state, folder, turn, held, queued);
            }
            const record = held ?? opened(state, folder, id, ask, prompt);
            return { delivered: `started` as const, run: beginTurn(state, folder, record, queued).id };
        },
        attach: async ({ conversationId, after }) => {
            await state.loaded;
            // A conversation of another folder has, for this window, no run to watch.
            if (state.records.get(conversationId)?.folder !== folder.root) {
                return ended();
            }
            const run =
                after === undefined
                    ? (state.live.get(conversationId)?.run ?? state.finished.get(conversationId))
                    : await runAfter(state, folder, conversationId, after);
            return run === undefined ? ended() : watching(run);
        },
        reply: (reply) => {
            // Only a card raised in one of this folder's conversations is this window's to answer.
            for (const [id, turn] of state.live) {
                if (state.records.get(id)?.folder === folder.root && turn.run.resolve(reply)) {
                    return { ok: true as const };
                }
            }
            return refuse(`Nothing is waiting on that answer any more.`, 404);
        },
        // Named by its run, or by the message that started it; a stop for a run that has since ended cancels nothing.
        stop: (ask) => {
            const turn = state.liveIn(folder, ask.conversationId);
            if (turn === undefined || (`run` in ask && turn.run.id !== ask.run)) {
                return { stopped: false };
            }
            turn.stopping = true;
            turn.stop.abort();
            state.broadcast(folder.root);
            return { stopped: true };
        },
        // A waiting message taken back before it goes out, as the window read it.
        queueRemove: async ({ conversationId, id, revision }) => {
            await state.loaded;
            const turn = state.liveIn(folder, conversationId);
            const at = turn?.queue.findIndex((message) => message.id === id) ?? -1;
            const waiting = turn?.queue[at];
            if (turn === undefined || waiting === undefined) {
                return refuse(`That message has already gone out.`, 404);
            }
            if (waiting.revision !== revision) {
                return refuse(`That message changed since you read it.`, 412);
            }
            turn.queue.splice(at, 1);
            turn.queueRevision += 1;
            state.broadcast(folder.root);
            return queueOf(turn);
        },
        commands: ({ agent }) => ({ commands: [...(state.commands.get(agent ?? ``) ?? [])] }),
        refusals: () => ({ refusals: {}, switchOffs: {} }),
    }) satisfies FixtureRouter[`agent`];
