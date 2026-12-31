import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import type { WebchatConfig } from "@intentic/sandbox-contract/schemas/automations";
import type { Disposable } from "@intentic/extension-api";
import { type FilesStore, pathOf } from "../files/files.js";
import type { Outbox } from "../outbox.js";
import { type AnswerSink, type AttachedFile, listenerMessageOf, readAnswer } from "../wake.js";
import type { VisitorsStore } from "./store.js";
import { agentDone, asText, type Said, said, tell, type VisitorThread, unanswered } from "./thread.js";

/* WHO ANSWERS A VISITOR, AND WHEN (2026-12-31). A chat its agent answers starts a turn on each message; one a person answers
   starts none, and where its owner set a time, the agent takes the chat over once a message has waited that long with nobody
   answering. Its own clock, kept on the thread and promised to the sandbox (`api.work.at`), rather than the automation's
   countdown: that one starts only while no agent in the whole sandbox is at work, and a person's answer did not end it. A
   person who writes in a chat has it from then on, and the agent stays out until they hand it back. */

// How much of a visitor's files of text the agent reads with the message itself, each and together: it may not be let
// into the folder they are kept in, and a log's end is most of what anybody asks about.
const EXCERPT_MAX = 8_000;
const EXCERPTS_MAX = 24_000;

export interface AnsweringDeps {
    readonly store: VisitorsStore;
    readonly files: Pick<FilesStore, `excerpt`>;
    readonly outbox: Outbox;
    // The listener door, streamed: POST /listeners/webchat/dispatch?stream=1 with the message.
    readonly dispatch: (message: ListenerMessage) => Promise<Response>;
    // The turn in one conversation stopped, as a person in the channel stops it (POST /listeners/webchat/stop).
    readonly stop: (conversationId: string, thread: VisitorThread) => Promise<void>;
    // Work promised for a moment (`api.work.at`).
    readonly at: (moment: number, label: string, run: () => Promise<void>) => Disposable;
    readonly log: (message: string) => void;
    readonly now: () => number;
}

/** How the agent's answer to a visitor went: filed under `seq` when it said anything. */
export interface Answered {
    readonly seq?: number | undefined;
    readonly outcome: `answered` | `approval` | `failed` | `nothing` | `taken`;
}

export interface Answering {
    /** Tells the agent everything of the thread it has not heard, and files what it answers whoever still listens. */
    readonly answer: (id: string, sink?: AnswerSink) => Promise<Answered>;
    /** The agent answers this thread at `dueAt` unless somebody has by then. */
    readonly promise: (id: string, dueAt: number) => void;
    /** One of the owner's people writes to the visitor, and has the chat. */
    readonly reply: (id: string, message: Pick<Said, `text` | `files` | `answers`>, by: string | undefined) => Promise<VisitorThread | undefined>;
    /** How many visitors it is answering at this moment. */
    readonly running: () => number;
    /** One of them takes it without writing yet: the agent's clock stops, and so does a turn it is in. */
    readonly take: (id: string) => Promise<VisitorThread | undefined>;
    /** The chat is the agent's from here, which answers what waits. */
    readonly hand: (id: string) => Promise<VisitorThread | undefined>;
    /** What the gateway holds for this thread, filed in it; for every thread when none is named. */
    readonly takeOwed: (id?: string) => Promise<void>;
    readonly start: () => Promise<void>;
    readonly dispose: () => void;
}

export const createAnswering = (deps: AnsweringDeps): Answering => {
    const { store, now } = deps;
    const promises = new Map<string, Disposable>();
    const drop = (id: string): void => {
        promises.get(id)?.dispose();
        promises.delete(id);
    };

    // Dispatches out for a thread. The sandbox folds a message that follows at once into one turn, whose answer comes on one
    // of their streams while the other ends with nothing in it: which is a failure only once no other is out.
    const out = new Map<string, number>();
    const count = (id: string, by: 1 | -1): number => {
        const left = (out.get(id) ?? 0) + by;
        if (left === 0) {
            out.delete(id);
        } else {
            out.set(id, left);
        }
        return left;
    };

    const attachedTo = async (id: string, told: NonNullable<ReturnType<typeof tell>>[`told`]): Promise<readonly AttachedFile[]> => {
        const attached: AttachedFile[] = [];
        let left = EXCERPTS_MAX;
        for (const file of told.asked.flatMap((message) => message.files ?? [])) {
            const text = left < 500 ? undefined : await deps.files.excerpt(id, file, Math.min(left, EXCERPT_MAX));
            left -= text?.length ?? 0;
            const { name, type, size } = file;
            attached.push({ name, type, size, path: pathOf(id, file), ...(text === undefined ? {} : { text }) });
        }
        return attached;
    };

    const answer: Answering[`answer`] = async (id, sink = {}) => {
        drop(id);
        let told: ReturnType<typeof tell>;
        const thread = await store.change(id, (current) => {
            told = current === undefined ? undefined : tell(current);
            return told?.thread;
        });
        if (thread === undefined || told === undefined) {
            return { outcome: `nothing` };
        }
        count(id, 1);
        const finish = async (text: string, failed: boolean): Promise<Answered> => {
            const others = count(id, -1) > 0;
            if (others && failed && text.trim() === ``) {
                return { outcome: `nothing` };
            }
            const done = await store.change(id, (current) => {
                const left = current === undefined ? undefined : agentDone(current, text, failed, now());
                return left !== undefined && others ? { ...left, answering: true } : left;
            });
            const seq = text.trim() === `` ? undefined : done?.messages.findLast((message) => message.from === `agent`)?.seq;
            return { seq, outcome: !failed ? `answered` : done?.holder === `person` ? `taken` : `failed` };
        };
        const { displayName, verified, member, name } = thread;
        const { asked, recap } = told.told;
        const quoted = thread.messages.find((message) => message.seq === asked.at(-1)?.answers);
        const attachments = await attachedTo(id, told.told);
        const dispatched = await deps
            .dispatch(
                listenerMessageOf({
                    automationId: thread.chat,
                    conversationId: thread.conversation,
                    generation: thread.generation,
                    visitor: { author: name ?? `visitor`, displayName, verified, member },
                    network: thread.network,
                    content: asked.map(asText).join(`\n\n`),
                    recap,
                    attachments,
                    replyTo: quoted === undefined ? undefined : { from: quoted.from, text: asText(quoted).slice(0, 1_000) },
                    now: now(),
                }),
            )
            .catch((error: Error) => error);
        if (dispatched instanceof Error || !dispatched.ok) {
            const why = dispatched instanceof Error ? dispatched.message : `${dispatched.status}: ${(await dispatched.text()).slice(0, 200)}`;
            deps.log(`the sandbox refused a visitor's message for ${thread.chat} (${why})`);
            return finish(``, true);
        }
        const end = await readAnswer(dispatched, thread.chat, {
            ...sink,
            opened: (conversationId) => {
                void store
                    .change(id, (current) => (current === undefined || current.conversationId === conversationId ? undefined : { ...current, conversationId }))
                    .catch((error: Error) => deps.log(`a visitor's conversation could not be written: ${error.message}`));
                sink.opened?.(conversationId);
            },
        });
        if (end.steered) {
            // The turn already answering has it, and settles the thread when it is done, unless it was done first.
            if (count(id, -1) === 0) {
                await store.change(id, (current) => (current?.answering === true ? agentDone(current, ``, unanswered(current).length > 0, now()) : undefined));
            }
            return { outcome: `nothing` };
        }
        const done = await finish(end.text, end.failed);
        return end.held ? { ...done, outcome: `approval` } : done;
    };

    const answerDue = async (id: string): Promise<void> => {
        promises.delete(id);
        const due = await store.change(id, (current) => {
            if (current?.dueAt === undefined || current.holder === `person`) {
                return undefined;
            }
            const { dueAt: _now, ...rest } = current;
            return { ...rest, holder: `agent` };
        });
        if (due !== undefined && due.dueAt === undefined && due.holder === `agent`) {
            await answer(id);
        }
    };
    const promise: Answering[`promise`] = (id, dueAt) => {
        drop(id);
        promises.set(id, deps.at(dueAt, `A visitor is waiting for an answer`, () => answerDue(id)));
    };

    // The thread as a person's from now on, its clock stopped, and the turn it was in with it.
    const taken = async (id: string, change: (thread: VisitorThread) => VisitorThread): Promise<VisitorThread | undefined> => {
        drop(id);
        let running: string | undefined;
        const thread = await store.change(id, (current) => {
            if (current === undefined) {
                return undefined;
            }
            running = current.answering === true ? current.conversationId : undefined;
            const { dueAt: _stopped, failed: _theirs, ...rest } = current;
            return change({ ...rest, holder: `person` });
        });
        if (thread !== undefined && running !== undefined) {
            await deps.stop(running, thread).catch((error: Error) => deps.log(`the agent answering a visitor could not be stopped: ${error.message}`));
        }
        return thread;
    };

    const takeOwed: Answering[`takeOwed`] = async (id) => {
        for (const key of id === undefined ? await deps.outbox.keys() : [id]) {
            const thread = await store.get(key);
            if (thread === undefined) {
                continue;
            }
            const owed = await deps.outbox.since(key, thread.owedSeq, now());
            if (owed.cursor > thread.owedSeq) {
                await store.change(key, (current) =>
                    current === undefined
                        ? undefined
                        : { ...owed.replies.filter((reply) => reply.seq > current.owedSeq).reduce((next, reply) => said(next, { from: `agent`, text: reply.text }, reply.at), current), owedSeq: owed.cursor },
                );
            }
        }
    };

    return {
        answer,
        promise,
        take: (id) => taken(id, (thread) => thread),
        running: () => out.size,
        reply: (id, message, by) =>
            taken(id, (thread) => {
                const replied = said(thread, { ...message, from: `person`, by }, now());
                return { ...replied, readSeq: replied.nextSeq - 1 };
            }),
        hand: async (id) => {
            const thread = await store.change(id, (current) => (current === undefined ? undefined : { ...current, holder: `agent` }));
            if (thread !== undefined && thread.answering !== true && unanswered(thread).length > 0) {
                // Its words land on the thread as they do for a visitor who left: nobody here waits for them.
                void answer(id).catch((error: Error) => deps.log(`the agent could not be handed a visitor's chat: ${error.message}`));
            }
            return thread;
        },
        takeOwed,
        // What stood when this backend last stopped: a clock runs on, one gone by meaning now; a turn whose stream died with
        // it is one no answer comes from, unless the sandbox ran it again and its answer came through the gateway.
        start: async () => {
            // As they were left, read before anything else: a message that arrives meanwhile has a turn of its own.
            const left = await store.list();
            await takeOwed();
            for (const [id, thread] of left) {
                if (thread.answering === true) {
                    await store.change(id, (current) => (current === undefined ? undefined : agentDone(current, ``, unanswered(current).length > 0, now())));
                }
                if (thread.dueAt !== undefined) {
                    promise(id, thread.dueAt);
                }
            }
        },
        dispose: () => {
            for (const id of promises.keys()) {
                drop(id);
            }
        },
    };
};

/** When the agent takes a visitor's message a person was to answer; undefined for never, or for a chat a person has. */
export const agentDueAt = (thread: Pick<VisitorThread, `holder` | `dueAt`> | undefined, config: WebchatConfig, now: number): number | undefined =>
    thread?.holder !== undefined || config.answeredBy !== `person` || config.agentAfterSeconds === undefined
        ? undefined
        : (thread?.dueAt ?? now + config.agentAfterSeconds * 1000);
