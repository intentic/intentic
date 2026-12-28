import { errandOfPrompt } from "@intentic/sandbox-contract/events/errands";
import type { AgentProvider, QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import type { StopResult } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { shallowRef } from "vue";
import { orRefusal, SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import type { SentMessage } from "../../../../client/sandbox/streams/turnStream";
import { bookingOfMessage } from "../../drafts/bookings";
import type { LeavingWords } from "../../drafts/leavingWords";
import { errandOf } from "../../run/errands";
import type { ChatMessage } from "../../transcript/transcript";
import { heardQueue, takeBackInto } from "../queueCalls";
import type { TurnHost } from "../turnHost";
import type { HandedBack } from "./handedBack";

// Words coming back from the sandbox to this window's composer: a waiting message taken back before it goes out, and the
// words of a turn a stop called back before anything of it was sent.

/** A turn called back whole: who it was to go to, and whether its words came back to this composer. */
export interface CalledBack {
    readonly provider: AgentProvider;
    readonly here: boolean;
}

type Words = Pick<QueuedMessage, "id" | "text" | "attachments">;

/** A chat's opening words being read before they are sent (chatRoute.ts): when that is over, and what lets go of it. */
export interface OpeningRead {
    readonly done: Promise<void>;
    readonly drop: () => void;
}

// Puts back what the composer held before words were put into it, unless the person has made them their own since.
type Undo = () => void;
const NOTHING: Undo = () => undefined;

export class TakeBack {
    // The waiting message this window is taking back, from the press until the sandbox answers: the queue this chat
    // shows leaves it out (useChat-view), and the board reads it off the tab (TabFacts.takingBack) to keep the card as
    // the composer's draft when the conversation goes with it, rather than drawing the sandbox's half-forgotten row.
    // When the conversation did go with it, kept until the roster stops listing the old one (latchRegistered), which
    // can come after the answer, or until this chat sends again: a frame still listing it must not file the chat back.
    readonly takingBack = shallowRef<string | undefined>();

    // The last turn here, when it was called back; until the next one opens. A new object for each. `run` is the run it was,
    // once the sandbox has named it: its head stands there for a while, and a window attaching to it again opens no turn.
    readonly calledBack = shallowRef<CalledBack | undefined>();
    private run: string | undefined;

    // A send waiting on the read of its words, as the stop that takes it back: no turn is open for one to end yet.
    readonly reading = shallowRef<(() => void) | undefined>();

    // The words of the turn a stop was just pressed on, as drawn then: the sandbox takes the rows away in the same
    // instant it calls the turn back, and queues their words only once it has unwound, which can take it seconds.
    private leaving: { readonly words: readonly Words[]; readonly fresh: boolean } = { words: [], fresh: false };
    private undo: Undo = NOTHING;

    constructor(
        private readonly host: TurnHost,
        private readonly words: Pick<LeavingWords, "freshAgain" | "giveBack">,
        private readonly handed: Pick<HandedBack, "arrived" | "holds">,
    ) {}

    /** Sends once the words are read. A stop pressed before then drops the read and gives them back, with no turn opened. */
    readFirst({ done, drop }: OpeningRead, words: Pick<SentMessage, "text" | "attachments">, send: () => void): void {
        const stop = (): void => {
            this.reading.value = undefined;
            drop();
            this.words.giveBack(words);
            this.calledBack.value = { provider: this.host.selection.provider.value, here: true };
        };
        this.opened(undefined);
        this.reading.value = stop;
        void done.then(() => {
            if (this.reading.value === stop) {
                this.reading.value = undefined;
                send();
            }
        });
    }

    /** A stop was pressed on `run`, or on the send of `message` the sandbox has not answered yet. */
    pressed(run: string | undefined, message: string | undefined): void {
        const carried = (row: ChatMessage): boolean => (run !== undefined && row.run === run) || (message !== undefined && row.messageId === message);
        this.leaving = {
            // Words the app composed stay in the queue, which offers them again: they were nobody's to edit here.
            words: this.host.transcript.messages.value.flatMap((row) =>
                row.role === `user` && row.messageId !== undefined && carried(row) && errandOf(row) === undefined
                    ? [{ id: row.messageId, text: row.text, attachments: [...(row.attachments ?? [])] }]
                    : [],
            ),
            fresh: message !== undefined,
        };
    }

    /** A turn opens in this window, or is attached to as `run`: whatever was called back before it is over. */
    opened(run: string | undefined): void {
        if (run === undefined || run !== this.run) {
            this.calledBack.value = undefined;
            this.run = undefined;
        }
    }

    /** The sandbox called the live turn back. Its words return to this composer where the stop was pressed here (`here`). */
    called(here: boolean, run: string | undefined): void {
        this.run ??= run;
        // Told as it happens, on every attach after, and by the stop's own answer.
        if (this.calledBack.value !== undefined) {
            return;
        }
        const { words, fresh } = here ? this.leaving : { words: [], fresh: false };
        this.calledBack.value = { provider: this.host.selection.provider.value, here: words.length > 0 };
        if (words.length === 0) {
            return;
        }
        this.takingBack.value = words.at(-1)?.id;
        this.undo = this.place(words, undefined);
        if (fresh) {
            this.words.freshAgain();
        }
    }

    /** The stop's answer: what the turn carried waits in the queue again, and leaves it for the composer it went back to. */
    async returned({ messages, queue }: NonNullable<StopResult["unsent"]>): Promise<void> {
        heardQueue(this.host, queue);
        const placed = new Set(this.calledBack.value?.here === true ? this.leaving.words.map((words) => words.id) : []);
        // Several went in together, so one of them refused takes nothing back out of the composer.
        const undo = placed.size === 1 ? this.undo : NOTHING;
        try {
            for (const item of queue.items.filter(({ id, text }) => messages.includes(id) && errandOfPrompt(text) === undefined)) {
                await (placed.has(item.id) ? this.remove(item, undo) : this.unqueue(item));
            }
        } catch (error) {
            // No answer: the words are in the composer, and in the queue until it is asked again.
            this.host.error.value = messageOr(error, t(`chat.turnClient.sandboxNoAnswer`));
        }
    }

    // Takes a waiting message back before it goes out, as this window read it: refused when another window changed it
    // since, which the error line says. A person's words (a continuation has none) return to the composer, and when they were
    // all the conversation ever held, the conversation went with them and this chat is a new one again (unopened).
    //
    // Done from the press, not from the answer. A conversation its message opened is forgotten before the sandbox
    // answers, which takes it seconds (its checkout and records go), and for all of them the words were nowhere: the
    // composer empty, the message gone from the chat, the card standing in Finished as the idle row on its way out.
    // So the words are in the composer and out of the queue at once (takingBack), and a refusal puts back what the
    // press moved, unless the person has already made the words their own; then they stay, under the error line.
    // False when nothing changed.
    unqueue(message: QueuedMessage): Promise<boolean> {
        const typed = message.voice === `person` && message.continues !== true;
        return this.remove(message, typed ? this.place([message], this.bookingToKeep(message)) : NOTHING);
    }

    // The booking as this window read it, before the answer replaces the queue it is read off. None for a wait on a spent
    // allowance: the composer's own Send waits for that by itself while it lasts (composerIntent.ts waitsForReopen) and goes
    // now once it is over. Put back as a time it was booked again as one the reader chose, so a chat then moved to an account
    // with room was never told that its message waited for nothing (2026-12-28).
    private bookingToKeep(message: QueuedMessage): ReturnType<typeof bookingOfMessage> {
        return message.reopenOf === undefined ? bookingOfMessage(this.host.queue.value, message) : undefined;
    }

    // Words into the composer, in the order they were written, ahead of anything typed since.
    private place(words: readonly Words[], booking: ReturnType<typeof bookingOfMessage>): Undo {
        const { host } = this;
        const before = { draft: host.draft.value, attachments: host.attachments.value, sendLater: host.sendLater.value };
        for (const one of words.toReversed()) {
            takeBackInto(host, one, booking);
        }
        const placed = { draft: host.draft.value, attachments: host.attachments.value };
        return () => {
            if (host.draft.value === placed.draft && host.attachments.value === placed.attachments) {
                host.draft.value = before.draft;
                host.attachments.value = before.attachments;
                host.sendLater.value = before.sendLater;
            }
        };
    }

    private async remove(message: QueuedMessage, undo: Undo): Promise<boolean> {
        const { host } = this;
        this.takingBack.value = message.id;
        let wentWithIt = false;
        try {
            const arrived = this.handed.holds(message.id) ? this.handed.arrived() : undefined;
            const { id, revision } = arrived === undefined ? message : await arrived.then(() => this.filed(message));
            const left = await orRefusal(
                sandboxRpc.agent.queueRemove(
                    { conversationId: host.conversationId, id, revision },
                    { context: { at: host.box.value } },
                ),
            );
            if (!heardQueue(host, left) || left instanceof SandboxHttpError) {
                undo();
                return false;
            }
            if (left.unopened === true) {
                wentWithIt = true;
                this.unopened();
            }
            return true;
        } finally {
            if (!wentWithIt && this.takingBack.value === message.id) {
                this.takingBack.value = undefined;
            }
        }
    }

    // The message as the sandbox filed it once it handed it back, whose revision is its own to name.
    private filed(message: QueuedMessage): QueuedMessage {
        return this.host.queue.value?.items.find((item) => item.id === message.id) ?? message;
    }

    // The conversation went with the message that opened it (agent.queueRemove's `unopened`): no card, no record, nothing
    // of it anywhere but this tab, which is a new chat again, named afresh by whatever it next sends. Unlatched here, since
    // a roster frame never re-registers a chat it no longer lists; left latched, the tab read as one that had left the
    // board and stood in Finished, empty, under the old message's name.
    private unopened(): void {
        const { host } = this;
        host.registered.value = false;
        host.standing.value = undefined;
        host.title.value = null;
        host.selection.unplace();
        // The conversation it opens next counts its queue from the start, so a revision kept from this one would read
        // every change to that queue as older than what this window holds (newerQueue).
        host.queue.value = undefined;
    }
}
