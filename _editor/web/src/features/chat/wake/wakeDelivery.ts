import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { type Ref, ref, shallowRef } from "vue";
import { track } from "../../../app/analytics";
import type { WakeRequest } from "../../../models/voice/phraseGate";
import { alternativeOf, routeWake, type WakeRoute, type WakeSituation, type WakeTarget } from "./wakeRoute";
import { askedForNew } from "../../../models/voice/wakeWord";
import { GLANCE_MS, saidToCard } from "./wakeMoment";

// Where a request said to a role by name goes, and the moment before it goes. The rule is wakeRoute.ts's; this is the
// doing: the words wait GLANCE_MS on a card that says where they are bound, which the reader may send at once, send to
// the other place instead, or drop, and then they go; for a reader who sends spoken words themselves
// (models/voice/voiceSend.ts), they wait on the card until sent or dropped. What it went to becomes the exchange under way (the thread),
// which the next request may go on in.
//
// While words wait on the card the person may go on talking, without the name (`expectMore`): what they say is added to
// them, unless it is a word to the card itself ("send it", "never mind", "new session"). The clock stands still while they
// speak, or while the reader has the card in hand (`keep`).
//
// A CALL MAY NOT BE AN ANSWER (2026-12-26). With a question open, "Leon, fix the build" was bound for it as its answer, two
// seconds from being sent as one. Words that pick one of the card's own choices, and words said back to the agent without
// its name, answer it as before; any others wait for the reader's Send, whatever they set (`unsure`), and words the card
// could not read at all go on to where they would without it. Unless the question was just put to them aloud (`asked`,
// 2026-12-31): then it is what they are answering, name or no name, and the card's own moment is there to stop it.
//
// SOMEONE ELSE CALLED (2026-12-30). "Leon, fix the build … Max, review it" is two requests to two roles. A card about to go
// by itself goes then; one that waits for the reader's Send stays, and the other request stands behind it (`nextUp`) until
// it has gone or been dropped.
// Free of the chat's own modules, which the shell wires in (WakeListener.vue), so
// the doing can be pinned without a chat.

/** How long words whose moment has passed wait on a sound that may be more of them, looking this often. */
const STIR_WAIT_MS = 2500;
const STIR_LOOK_MS = 250;
/** How long after its last words a card waiting for the reader's Send takes more without the name. */
export const MORE_MS = 10_000;
/** How long the card stays after the words went, saying where. */
const SENT_SHOWN_MS = 4000;
/** How long words a spoken "cancel" took off the card can be put back. */
const CANCELLED_SHOWN_MS = 6000;

/** One conversation open in this window, as the delivery reads it. */
export interface WakeConversation extends Omit<WakeTarget, `answers`> {
    /** Its title, or undefined for a chat with none yet. */
    readonly title: string | undefined;
    /** The name it answers to; undefined where any name reaches it. */
    readonly name: string | undefined;
}

/** What the delivery needs of the chat around it. */
export interface DeliveryHost {
    readonly now: () => number;
    /** The reader sends spoken words themselves: the card waits for its Send rather than running out. */
    readonly waitsForSend: () => boolean;
    /** A conversation open in this window, by id. */
    readonly lookup: (id: string) => WakeConversation | undefined;
    /** The chat in front of the reader, while this window is on screen. */
    readonly focused: () => WakeConversation | undefined;
    /** The person's assistant, while Home is on screen: there everything said is said to it. */
    readonly assistant: () => WakeConversation | undefined;
    /** Starts a new session with these words, or empty, on the role that answers to `name`; answers its id. */
    readonly startNew: (text: string, name: string | undefined) => string;
    /** The model a new session on the role that answers to `name` opens on, where it names one. */
    readonly runsOn: (name: string | undefined) => ModelPin | undefined;
    /** Sends the words on in a conversation (shown, its turn started or the words queued). */
    readonly continueIn: (id: string, text: string) => void;
    /** Answers the card waiting in a conversation, or the question of it asked now, with the words; false when they cannot be read as an answer. */
    readonly answer: (id: string, text: string) => boolean;
    /** How the card waiting in a conversation reads the words: a choice of its own, the person's own answer, or none at all. */
    readonly reads: (id: string, text: string) => `choice` | `own` | undefined;
    /** The card waiting in a conversation was put to the person out loud a moment ago. */
    readonly asked: (id: string) => boolean;
    /** Says that the words were no answer to the card of that conversation. */
    readonly unclear: (id: string) => void;
    /** The next phrase is the request (for a new session opened with nothing in it yet). */
    readonly expectRequest: () => void;
    /** What is said next is more of the words on the card: for `ms`, until told otherwise (`true`), or no longer (`false`). */
    readonly expectMore: (ms: number | boolean) => void;
    /** Calls `run` in `ms`, however far in the background the page is; returns the way to call it off. */
    readonly after: (ms: number, run: () => void) => () => void;
    /** The person may be about to say more: a sound with no word heard in it yet. */
    readonly stirring: () => boolean;
    /** Holds the person's other devices off the exchange this device is now in. */
    readonly hold: () => void;
    readonly sent: () => void;
    readonly dropped: () => void;
    /** Tells a reader who is not looking that words wait for their Send (`waiting`), or where they went (`sent`). */
    readonly notify: (what: `waiting` | `sent`, destination: Destination, text: string) => void;
}

/** Where words are bound, as the card names it. */
export interface Destination {
    readonly route: WakeRoute;
    /** The conversation's title; undefined for a new session, or a chat with no title yet. */
    readonly title: string | undefined;
    /** For a new session: the model its role names. */
    readonly runs?: ModelPin | undefined;
}

/** Words waiting on the card. */
export interface PendingWake {
    readonly text: string;
    /** Whom they were said to: the name called, else the one the conversation they are bound for answers to. */
    readonly name: string | undefined;
    /** Whose request stands behind these, waiting for them to go. */
    readonly next: string | undefined;
    readonly to: Destination;
    /** The other place they could go, offered as the switch. */
    readonly instead: Destination | undefined;
    /** When they go by themselves (epoch ms), or undefined while they wait for the reader's Send or something holds them. */
    readonly until: number | undefined;
    /** The reader switched them once already. */
    readonly switched: boolean;
    /** Bound for a question they may not be the answer to: they wait for the reader to say so, however words are sent. */
    readonly unsure: boolean;
}

/** What holds the clock still: the person still speaking, or the reader with the card in hand (pointing at it, editing it). */
export type KeepReason = `speaking` | `reader`;

/** Words that went, for the card's last moment. */
export interface SentWake {
    readonly text: string;
    readonly to: Destination;
    /** The conversation they went to. */
    readonly id: string;
    readonly at: number;
}

// What a card just put up has not had done to it yet.
const FRESH = { next: undefined, until: undefined, switched: false, unsure: false } as const;

const answersTo = (conversation: Pick<WakeConversation, `name`>, name: string | undefined): boolean =>
    name === undefined || conversation.name === undefined || conversation.name === name;

export class WakeDelivery {
    readonly pending: Ref<PendingWake | undefined> = shallowRef();
    readonly sent: Ref<SentWake | undefined> = shallowRef();
    /** Words a spoken "cancel" took off the card, for a moment: a misheard one can be put back. */
    readonly cancelled: Ref<PendingWake | undefined> = shallowRef();
    /** The conversation the last request went to, and when: the exchange under way. */
    readonly thread = ref<{ readonly id: string; readonly at: number }>();
    private calledFor: string | undefined;
    // The words on the card were said to the agent by name, rather than back to it.
    private byName = false;
    private readonly keeping = new Set<KeepReason>();
    // Requests to somebody else, said while words waited on the card, in the order they were said.
    private readonly nextUp: WakeRequest[] = [];
    private stopClock: () => void = () => {};
    private stopSent: () => void = () => {};
    private stopCancelled: () => void = () => {};

    constructor(private readonly host: DeliveryHost) {}

    /** Words said to the agent: routed, put on the card, and sent once its moment passes. */
    readonly heard = (request: WakeRequest): void => {
        const waiting = this.pending.value;
        if (waiting !== undefined) {
            if (!this.toSomeoneElse(waiting, request)) {
                this.more(waiting, request.text);
            }
            return;
        }
        this.sent.value = undefined;
        this.forgetCancelled();
        this.byName = request.via !== `following`;
        const opened = this.calledFor === undefined ? undefined : this.host.lookup(this.calledFor);
        this.calledFor = undefined;
        if (request.via === `called` && opened !== undefined) {
            // The request a new session was opened to wait for: it goes there, no question, and at once unless the
            // reader sends spoken words themselves.
            const to = this.destination({ kind: `continue`, id: opened.id, why: `thread` }, opened.name);
            if (!this.host.waitsForSend()) {
                this.go({ text: request.text, name: opened.name, to, switched: false });
                return;
            }
            this.pending.value = { ...FRESH, text: request.text, name: opened.name ?? request.name, to, instead: undefined };
            this.takeMore();
            this.host.notify(`waiting`, to, request.text);
            return;
        }
        // Said back without a name, it is still the exchange under way they are speaking to.
        const name = request.name ?? (this.thread.value === undefined ? undefined : this.host.lookup(this.thread.value.id)?.name);
        // Home's assistant is asked for no session: "new session" is one more thing it sorts out.
        const assistant = this.host.assistant();
        const asked = assistant !== undefined && answersTo(assistant, request.name) ? undefined : askedForNew(request.text);
        const text = asked?.request ?? request.text;
        if (asked !== undefined && text === ``) {
            // "Leon, new session" with nothing yet to put in it: open it, and take the next phrase as its request.
            this.calledFor = this.host.startNew(``, name);
            this.thread.value = { id: this.calledFor, at: this.host.now() };
            this.host.expectRequest();
            track(`voice_wake_routed`, { kind: `new`, why: `asked`, empty: true });
            return;
        }
        const situation = this.situation(asked !== undefined, text, request.name);
        const route = routeWake(situation);
        const instead = alternativeOf(route, situation);
        this.pending.value = {
            ...FRESH,
            text,
            name: request.name ?? (route.kind === `new` ? name : this.host.lookup(route.id)?.name),
            to: this.destination(route, name),
            instead: instead === undefined ? undefined : this.destination(instead, name),
        };
        this.takeMore();
        if (this.waits()) {
            this.host.notify(`waiting`, this.pending.value.to, text);
        }
    };

    /** The reader's own correction of the waiting words. */
    readonly edit = (text: string): void => {
        if (this.pending.value !== undefined) {
            this.pending.value = { ...this.pending.value, text };
        }
    };

    /** Holds the clock still for `reason`, or lets it go: once no reason is left, the words wait a fresh moment. */
    readonly keep = (reason: KeepReason, on: boolean): void => {
        if (this.keeping.has(reason) === on) {
            return;
        }
        if (on) {
            this.keeping.add(reason);
        } else {
            this.keeping.delete(reason);
        }
        this.runOut();
    };

    /** Sends the waiting words now, where the card says. */
    readonly sendNow = (): void => {
        const waiting = this.pending.value;
        if (waiting === undefined) {
            return;
        }
        this.clearPending();
        if (waiting.text.trim() === ``) {
            // Edited down to nothing: the reader took it back.
            this.host.dropped();
        } else {
            this.go(waiting);
        }
        this.takeNext();
    };

    /** Sends the waiting words to the other place instead, after a fresh moment to read it. */
    readonly switchRoute = (): void => {
        const waiting = this.pending.value;
        if (waiting?.instead === undefined) {
            return;
        }
        this.pending.value = { ...waiting, to: waiting.instead, instead: waiting.to, switched: !waiting.switched };
        this.runOut();
    };

    /** Drops the waiting words. */
    readonly cancel = (): void => {
        if (this.pending.value === undefined) {
            return;
        }
        track(`voice_wake_cancelled`, {});
        this.clearPending();
        this.host.dropped();
        this.takeNext();
    };

    /** Drops everything in flight and forgets the exchange under way: the conversations it speaks of are gone. */
    readonly forget = (): void => {
        this.nextUp.length = 0;
        this.cancel();
        this.thread.value = undefined;
    };

    /** Puts words a spoken "cancel" took off the card back on it. */
    readonly putBack = (): void => {
        const taken = this.cancelled.value;
        this.forgetCancelled();
        if (taken !== undefined && this.pending.value === undefined) {
            this.pending.value = taken;
            this.takeMore();
        }
    };

    readonly dispose = (): void => {
        this.nextUp.length = 0;
        this.clearPending();
        this.forgetCancelled();
        this.stopSent();
    };

    // Said while words wait on the card: a word to the card, or more of them.
    private more(waiting: PendingWake, text: string): void {
        switch (saidToCard(waiting, text)) {
            case `send`:
                this.sendNow();
                return;
            case `cancel`:
                this.cancel();
                if (this.pending.value === undefined) {
                    this.cancelled.value = { ...waiting, next: undefined };
                    this.stopCancelled = this.host.after(CANCELLED_SHOWN_MS, this.forgetCancelled);
                }
                return;
            case `instead`:
                if (waiting.to.route.kind !== `new`) {
                    this.switchRoute();
                }
                return;
            case undefined:
                this.pending.value = { ...waiting, text: `${waiting.text.trimEnd()} ${text}`.trim() };
                this.takeMore();
        }
    }

    // Said while words wait on the card, to another role than theirs, or on top of what was; false for the card's own.
    private toSomeoneElse(waiting: PendingWake, request: WakeRequest): boolean {
        const last = this.nextUp.at(-1);
        if (last !== undefined && request.via !== `wake` && (request.name ?? last.name) === last.name && saidToCard(waiting, request.text) === undefined) {
            this.nextUp.splice(-1, 1, { ...last, text: `${last.text.trimEnd()} ${request.text}` });
            return true;
        }
        if (request.name === undefined || waiting.name === undefined || request.name === waiting.name) {
            return false;
        }
        this.nextUp.push(request);
        if (this.waits()) {
            this.pending.value = { ...waiting, next: this.nextUp[0]?.name };
        } else {
            this.sendNow();
        }
        return true;
    }

    // The card is free: whoever was called meanwhile has it now.
    private takeNext(): void {
        const next = this.nextUp.shift();
        if (next === undefined) {
            return;
        }
        this.heard(next);
        if (this.pending.value === undefined) {
            this.takeNext();
        } else {
            this.pending.value = { ...this.pending.value, next: this.nextUp[0]?.name };
        }
    }

    // The waiting words' moment, from now: they go by themselves when it passes, unless the reader sends them or something
    // holds the clock.
    private runOut(): void {
        this.stopClock();
        const waiting = this.pending.value;
        if (waiting === undefined) {
            return;
        }
        const unsure = this.unsure(waiting);
        if (this.host.waitsForSend() || unsure || this.keeping.size > 0) {
            this.pending.value = { ...waiting, unsure, until: undefined };
            return;
        }
        this.pending.value = { ...waiting, unsure, until: this.host.now() + GLANCE_MS };
        this.stopClock = this.host.after(GLANCE_MS, () => this.due(STIR_WAIT_MS));
    }

    // Their moment is over: they go, once nobody seems about to add to them.
    private due(patience: number): void {
        if (patience > 0 && this.host.stirring()) {
            this.stopClock = this.host.after(STIR_LOOK_MS, () => this.due(patience - STIR_LOOK_MS));
            return;
        }
        this.sendNow();
    }

    // Words are on the card, or more of them came: what is said next is more still. With no clock to end it, the person has a
    // while to go on, and then needs the name again, so the room's talk is never taken down for as long as a card waits.
    private takeMore(): void {
        this.host.expectMore(this.waits() ? MORE_MS : true);
        this.runOut();
    }

    private unsure({ text, to }: PendingWake): boolean {
        return this.byName && to.route.kind === `answer` && !this.host.asked(to.route.id) && this.host.reads(to.route.id, text) !== `choice`;
    }

    // The words on the card go when the reader sends them, and not before.
    private waits(): boolean {
        return this.host.waitsForSend() || (this.pending.value !== undefined && this.unsure(this.pending.value));
    }

    private readonly forgetCancelled = (): void => {
        this.stopCancelled();
        this.cancelled.value = undefined;
    };

    private clearPending(): void {
        this.stopClock();
        if (this.pending.value !== undefined) {
            this.pending.value = undefined;
            this.host.expectMore(false);
        }
        this.keeping.delete(`reader`);
    }

    private situation(askedForNewSession: boolean, text: string, name: string | undefined): WakeSituation {
        // A card that could not read words called out by name is not what they were said to.
        const asked = (conversation: WakeConversation | undefined): WakeTarget | undefined =>
            conversation && {
                ...conversation,
                answers: answersTo(conversation, name),
                asking: conversation.asking && !(this.byName && this.host.reads(conversation.id, text) === undefined),
            };
        const thread = this.thread.value;
        const open = thread === undefined ? undefined : asked(this.host.lookup(thread.id));
        return {
            now: this.host.now(),
            askedForNew: askedForNewSession,
            // The words the last request carried may not be in its transcript yet: the request is itself something said.
            thread: open === undefined || thread === undefined ? undefined : { ...open, lastSaidAt: Math.max(open.lastSaidAt ?? 0, thread.at) },
            onScreen: asked(this.host.focused()),
            assistant: asked(this.host.assistant()),
        };
    }

    private destination(route: WakeRoute, name: string | undefined): Destination {
        return route.kind === `new` ? { route, title: undefined, runs: this.host.runsOn(name) } : { route, title: this.host.lookup(route.id)?.title };
    }

    private go({ text, name, to, switched }: Pick<PendingWake, `text` | `name` | `to` | `switched`>): void {
        const { route } = to;
        let id: string;
        if (route.kind === `answer`) {
            id = route.id;
            if (!this.host.answer(id, text)) {
                this.host.unclear(id);
                this.thread.value = { id, at: this.host.now() };
                return;
            }
        } else if (route.kind === `continue`) {
            id = route.id;
            this.host.continueIn(id, text);
        } else {
            id = this.host.startNew(text, name);
        }
        this.thread.value = { id, at: this.host.now() };
        this.host.hold();
        this.host.sent();
        this.host.notify(`sent`, to, text);
        track(`voice_wake_routed`, { kind: route.kind, why: route.why, switched });
        this.stopSent();
        this.sent.value = { text, to, id, at: this.host.now() };
        this.stopSent = this.host.after(SENT_SHOWN_MS, () => {
            this.sent.value = undefined;
        });
    }
}
