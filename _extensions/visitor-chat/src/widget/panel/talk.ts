import { type EmbedEndpoint, EmbedError } from "@intentic/sandbox-contract/embed";
import type { WidgetConfig, WidgetPending } from "../../widget-wire.js";
import type { News } from "../host.js";
import { resetConversation, storeCursor, storedCursor, storedSpoke, storedUnsent, storeSpoke, storeUnsent, visitorConversationId, visitorKey } from "../identity.js";
import { DoorError, fetchConfig, fetchPending, isUnreachable, sendAct, sendMessage, type Thread, type Tokens } from "../transport.js";
import { createGates, GateError, type Gates, type GateView } from "./gates.js";
import { amended, isOpen, isOut, isOwn, type Message, taken } from "./model.js";
import { createUploads, type Upload } from "./uploads.js";
import type { Words } from "./words.js";

/* THE CONVERSATION ON THIS PAGE: what it holds, what goes out and what is asked for. It draws nothing (view.ts does, once there
   is a panel to draw in), so a visitor who comes back is told of an answer before any of the chat is built.

   What the visitor sends is theirs to have sent: the composer never waits. Messages leave one after another, each once the
   sandbox has the one before it; one that meets a sandbox that is off or asks for a moment goes out by itself when it can,
   and one that is refused says why and stands there to be sent again. */

// How often the widget asks for what was written after its stream closed: a person's answer, or an agent's that finished
// later. Quickest while somebody watches the panel for one or talks with a person, slower with it shut, slowest when
// nothing is owed; all of it is gated on the thread having spoken at all, and none runs while the visitor's tab is hidden:
// shown again, or back online, it asks at once.
const POLL_WAITING_MS = 4_000;
const POLL_OPEN_MS = 20_000;
const POLL_CLOSED_MS = 90_000;
// Nobody watches for an answer this long: the quick pace ends here, and the next message on either side starts it again.
const QUICK_FOR_MS = 5 * 60_000;
// Each consecutive failure doubles the wait, to here. A sandbox that is off is the ordinary reason a poll fails, so the
// widget must get quiet rather than hammer an address that is not answering.
const POLL_CEILING_MS = 10 * 60_000;
const POLL_BACKOFF_MAX = 5;
// The longest wait of a panel standing open while the sandbox is off: it said it would come back by itself.
const POLL_OFFLINE_OPEN_MS = 60_000;
// "Is writing" is said no oftener than this, and only to people.
const WRITING_EVERY_MS = 5_000;
// In a chat a person may answer, how long until an answer nobody has announced yet is an agent's.
const THINKS_AFTER_MS = 700;

export interface Notice {
    readonly kind: "waiting" | "failed";
    readonly text: string;
}

export interface TalkHost {
    readonly config: WidgetConfig;
    readonly endpoint: EmbedEndpoint;
    readonly words: Words;
    readonly gate: () => GateView;
    /** Something of it changed: drawn anew. */
    readonly changed: () => void;
    /** More of an answer arrived: drawn with the next frame. */
    readonly streamed: () => void;
    readonly news: (news: News) => void;
    readonly reach: (offline: boolean) => void;
}

// One message's exchange, while its stream is open.
interface Turn {
    thinking: boolean;
    answer: string | undefined;
    ended: boolean;
}

export class Talk {
    messages: readonly Message[] = [];
    notice: Notice | undefined;
    offline = false;
    /** The last message somebody there has read. */
    readUpTo = 0;
    displayName: string | undefined;

    readonly attach: (file: File) => Upload;
    readonly gates: Gates;

    private thread: Thread;
    // How far the sandbox has handed the conversation over, and the count of changes in it.
    private cursor = 0;
    private rev = 0;
    // How far the visitor has read, and whether the thread has ever spoken; both survive a reload, which is the whole point
    // of an answer that arrives hours later.
    private seen: number;
    private spoke: boolean;
    // What the visitor's last message waits on, and until when something is likely enough to be asked about often: an answer
    // that is owed, or a person's next line, since people write one thing in several messages.
    private owed: WidgetPending["state"];
    private quickUntil = 0;
    private isTeamWriting = false;
    // An answer whose stream was cut, standing until the sandbox hands over the whole of it.
    private cut = false;
    private readonly turns = new Set<Turn>();
    private draining = false;
    // Until when the sandbox asked to be left alone.
    private resting: number | undefined;
    private readonly resent = new Set<string>();
    private poll: number | undefined;
    private failures = 0;
    private open = false;
    private attached = false;
    private saidWriting = 0;

    constructor(private readonly host: TalkHost) {
        const { automationId } = host.config;
        this.thread = { conversationId: visitorConversationId(automationId), key: visitorKey(automationId) };
        this.seen = storedCursor(automationId);
        this.spoke = storedSpoke(automationId);
        this.gates = createGates({ config: host.config, endpoint: host.endpoint, words: host.words, conversationId: () => this.thread.conversationId, view: host.gate }, this.spoke);
        this.attach = createUploads({
            endpoint: host.endpoint,
            thread: () => this.thread,
            tokens: () => this.gates.tokens(),
            refused: (error) => this.gates.refused(error),
            passed: () => this.gates.passed(),
            changed: () => host.changed(),
        });
        this.messages = storedUnsent(automationId).map(({ nonce, text, at, answers }) => ({ id: nonce, nonce, text, at, answers, from: "visitor", files: [], standing: "held" }));
    }

    start(): void {
        this.attached = true;
        // Before anything is opened: a reply written while this visitor was away is what the count is for. A thread that
        // never spoke asks nothing: the page's boot just heard from the sandbox.
        if (this.spoke) {
            void this.collect();
        } else {
            void this.drain();
        }
    }

    stop(): void {
        this.attached = false;
        window.clearTimeout(this.poll);
        window.clearTimeout(this.resting);
        this.resting = undefined;
    }

    /** The visitor looks at the page again, or its network came back: when a waiting reply is likeliest to matter. */
    look(): void {
        if (document.visibilityState === "hidden") {
            window.clearTimeout(this.poll);
            return;
        }
        this.failures = 0;
        void this.collect();
    }

    watch(open: boolean): void {
        this.open = open;
        if (!open) {
            // Back to the idle cadence; nobody is watching for the next one to land.
            this.schedule();
            return;
        }
        this.markSeen();
        void this.collect();
    }

    /** Who is at an answer right now, as far as anybody knows. */
    get writer(): "agent" | "person" | undefined {
        if (this.isTeamWriting) {
            return "person";
        }
        const isLive = this.messages.some((message) => message.standing === "live");
        return !isLive && (this.owed === "writing" || [...this.turns].some((turn) => turn.thinking)) ? "agent" : undefined;
    }
    get isEmpty(): boolean {
        return this.messages.length === 0;
    }
    canEdit(message: Message): boolean {
        return isOpen(this.messages, message, this.owed === "writing" || this.turns.size > 0);
    }
    /** Whose conversation this is, as the door asks it. */
    whose(): Thread {
        return this.thread;
    }
    /** Why a file will not go, in the visitor's words; undefined for one that is on its way or there. */
    problemOf({ problem }: Upload): string | undefined {
        return problem === undefined ? undefined : problem instanceof GateError ? problem.message : this.whyNot(problem instanceof DoorError ? problem : undefined, undefined);
    }

    send(text: string, uploads: readonly Upload[], answers: number | undefined): void {
        const nonce = crypto.randomUUID();
        this.notice = undefined;
        this.messages = [
            ...this.messages,
            {
                id: nonce,
                nonce,
                from: "visitor",
                at: Date.now(),
                text,
                answers,
                files: uploads.map((upload) => ({ upload, name: upload.name, type: upload.type, size: upload.size, width: upload.width, height: upload.height })),
                standing: this.offline ? "held" : "sending",
            },
        ];
        this.outChanged();
        void this.drain();
    }
    /** A message that was refused, sent again as it stands. */
    again(id: string): void {
        this.resent.delete(id);
        const files = this.messages.find((message) => message.id === id)?.files.map((file) => (file.upload?.problem === undefined ? file : { ...file, upload: this.attach(file.upload.source) }));
        this.amend(id, { standing: "sending", why: undefined, ...(files === undefined ? {} : { files }) });
        void this.drain();
    }
    discard(id: string): void {
        for (const { upload } of this.messages.find((message) => message.id === id)?.files ?? []) {
            upload?.cancel();
        }
        this.messages = this.messages.filter((message) => message.id !== id);
        this.outChanged();
    }

    react({ id, seq, reactions }: Message, emoji: string): void {
        const mine = reactions?.visitor ?? [];
        const on = !mine.includes(emoji);
        if (seq === undefined) {
            return;
        }
        const wear = (visitor: readonly string[]): void => this.amend(id, { reactions: { ...this.messages.find((message) => message.id === id)?.reactions, visitor: [...visitor] } });
        wear(on ? [...mine, emoji] : mine.filter((each) => each !== emoji));
        // SAFETY: the bar offers REACTIONS alone (limits.ts), which is what the door takes.
        void sendAct(this.host.endpoint, this.thread, { kind: "react", seq, emoji: emoji as "👍", on }).catch(() => wear(mine));
    }
    reword({ id, seq, text: before, edited }: Message, text: string): void {
        if (seq === undefined || text === "" || text === before) {
            return;
        }
        this.amend(id, { text, edited: Date.now() });
        // Answered meanwhile, or nobody there: its own words stand.
        void sendAct(this.host.endpoint, this.thread, { kind: "edit", seq, text }).catch(() => this.amend(id, { text: before, edited }));
    }
    /** The visitor is at it. Told to people alone: an agent waits for the message. */
    writes(): void {
        this.gates.prime();
        const isPersons = this.owed === "waiting" || this.messages.findLast((message) => !isOwn(message))?.from === "person";
        if (!this.spoke || !isPersons || this.offline || Date.now() - this.saidWriting < WRITING_EVERY_MS) {
            return;
        }
        this.saidWriting = Date.now();
        // it is said again with the next letters
        void sendAct(this.host.endpoint, this.thread, { kind: "writing" }).catch(() => undefined);
    }

    /** A new conversation, in this one's place. */
    reset(): void {
        const { automationId } = this.host.config;
        for (const upload of this.messages.filter(isOut).flatMap((message) => message.files.map((file) => file.upload))) {
            upload?.cancel();
        }
        this.thread = { conversationId: resetConversation(automationId), key: visitorKey(automationId) };
        // A fresh thread is owed nothing: what the old one still waits for belongs to a conversation this visitor left.
        this.messages = [];
        this.turns.clear();
        this.resent.clear();
        this.notice = undefined;
        this.owed = undefined;
        Object.assign(this, { cursor: 0, rev: 0, seen: 0, readUpTo: 0, quickUntil: 0, cut: false, isTeamWriting: false, spoke: false, failures: 0, draining: false });
        window.clearTimeout(this.resting);
        this.resting = undefined;
        this.gates.reset(false);
        this.tellNews();
        this.schedule();
        this.host.changed();
    }

    private amend(id: string, change: Partial<Message>): void {
        this.messages = amended(this.messages, id, change);
        this.outChanged();
    }
    private outChanged(): void {
        // A file's bytes are the page's alone, so a message that waits for some goes with the page.
        storeUnsent(
            this.host.config.automationId,
            this.messages.filter((message) => isOut(message) && message.files.length === 0).map(({ id, text, at, answers }) => ({ nonce: id, text, at, answers })),
        );
        this.host.changed();
    }

    /* OUT */

    private async drain(): Promise<void> {
        if (this.draining) {
            return;
        }
        this.draining = true;
        const { thread } = this;
        for (;;) {
            const next = this.offline || this.resting !== undefined || !this.attached ? undefined : this.messages.find(isOut);
            if (next === undefined || !(await this.deliver(next, thread)) || this.thread !== thread) {
                break;
            }
        }
        if (this.thread === thread) {
            this.draining = false;
        }
    }

    // One message put to the sandbox. Answers whether the next may follow.
    private async deliver(message: Message, thread: Thread): Promise<boolean> {
        const { id } = message;
        if (message.standing === "held") {
            this.amend(id, { standing: "sending" });
        }
        try {
            const files = await Promise.all(message.files.map((file) => file.id ?? file.upload?.done ?? ""));
            const tokens = await this.gates.tokens();
            if (this.thread !== thread || !this.messages.some((each) => each.id === id)) {
                return this.thread === thread;
            }
            await this.post(message, thread, files, tokens);
            return true;
        } catch (error) {
            return this.thread === thread && this.onRefused(message, error);
        }
    }

    private onRefused({ id, files }: Message, error: unknown): boolean {
        const refusal = error instanceof EmbedError ? error : undefined;
        const door = error instanceof DoorError ? error : undefined;
        if (!this.messages.some((message) => message.id === id)) {
            return true;
        }
        if (error instanceof GateError) {
            this.amend(id, { standing: "failed", why: error.message });
            return true;
        }
        if (isUnreachable(refusal)) {
            this.amend(id, { standing: "held" });
            this.setOffline(true);
            return false;
        }
        if (door !== undefined && this.gates.refused(door)) {
            return true;
        }
        if (door?.retryAfter !== undefined) {
            this.amend(id, { standing: "held" });
            this.resting = window.setTimeout(() => {
                this.resting = undefined;
                void this.drain();
            }, door.retryAfter * 1000);
            return false;
        }
        if (door?.code === "gone" && !this.resent.has(id)) {
            // The sandbox started anew and forgot the files: they are put down once more.
            this.resent.add(id);
            this.amend(id, { files: files.map((file) => (file.upload === undefined ? file : { ...file, upload: this.attach(file.upload.source) })) });
            return true;
        }
        this.amend(id, { standing: "failed", why: this.whyNot(door, refusal) });
        return true;
    }
    private whyNot(door: DoorError | undefined, refusal: EmbedError | undefined): string {
        const { refused } = this.host.words;
        switch (door?.code) {
            case "limit":
            case "today":
            case "full":
                return refused[door.code];
            case "other-browser":
                return refused.otherBrowser;
            default:
                return (refusal?.message ?? "") || refused.other;
        }
    }

    // Resolves once the sandbox has the message, while its answer is still being written.
    private post({ id, text, answers }: Message, thread: Thread, files: readonly string[], tokens: Tokens): Promise<void> {
        const turn: Turn = { thinking: false, answer: undefined, ended: false };
        const left = (): boolean => this.thread !== thread;
        return new Promise((resolve, reject) => {
            const accepted = (seq: number): void => {
                this.spoke = true;
                storeSpoke(this.host.config.automationId);
                this.gates.passed();
                this.amend(id, { seq, standing: "kept" });
                const thinks = (): void => {
                    turn.thinking = this.turns.has(turn) && turn.answer === undefined && !turn.ended;
                    this.host.changed();
                };
                if (this.host.config.answeredBy === "agent") {
                    thinks();
                } else {
                    window.setTimeout(thinks, THINKS_AFTER_MS);
                }
                resolve();
            };
            const ends = (notice: Notice | undefined): void => {
                turn.ended = true;
                turn.thinking = false;
                this.notice = notice;
                this.host.changed();
            };
            this.turns.add(turn);
            sendMessage(
                this.host.endpoint,
                {
                    ...thread,
                    ...tokens,
                    content: text,
                    speaks: 2,
                    nonce: id,
                    ...(files.length === 0 ? {} : { files }),
                    ...(answers === undefined ? {} : { answers }),
                    ...(this.displayName === undefined ? {} : { displayName: this.displayName }),
                },
                {
                    seq: (seq) => {
                        if (left()) {
                            return;
                        }
                        // The visitor's own message first, then the answer.
                        if (this.messages.some((message) => message.id === id && message.seq === undefined)) {
                            accepted(seq);
                        } else if (turn.answer !== undefined) {
                            // What is answered was read.
                            this.readUpTo = Math.max(this.readUpTo, seq);
                            this.amend(turn.answer, { seq, standing: "kept" });
                        }
                    },
                    delta: (chunk) => {
                        if (left()) {
                            return;
                        }
                        turn.thinking = false;
                        this.hear(turn, chunk);
                    },
                    pending: (code) => {
                        if (!left()) {
                            this.owe("waiting");
                            ends({ kind: "waiting", text: this.waitingFor(code) });
                        }
                    },
                    failed: () => {
                        if (!left()) {
                            ends({ kind: "failed", text: this.host.words.unanswered });
                        }
                    },
                    cut: () => {
                        if (!left()) {
                            this.cut = true;
                            ends(undefined);
                        }
                    },
                },
            )
                .then(resolve, (error: unknown) => {
                    // It never left, so nobody is at an answer to it.
                    turn.ended = true;
                    reject(error);
                })
                .finally(() => {
                    if (!left()) {
                        this.settle(turn);
                    }
                });
        });
    }
    private waitingFor(code: string): string {
        const { words } = this.host;
        return code === "approval" ? words.approval : code === "either" ? words.soon : words.waiting;
    }

    // A chunk of the answer, on the message it is of.
    private hear(turn: Turn, chunk: string): void {
        const known = this.messages.find((message) => message.id === turn.answer);
        if (known !== undefined) {
            this.messages = amended(this.messages, known.id, { text: known.text + chunk });
            this.host.streamed();
            return;
        }
        turn.answer = `a${crypto.randomUUID()}`;
        this.notice = undefined;
        this.messages = [...this.messages, { id: turn.answer, from: "agent", at: Date.now(), text: chunk, files: [], standing: "live" }];
        this.host.changed();
    }

    private settle(turn: Turn): void {
        this.turns.delete(turn);
        if (!turn.ended && this.spoke) {
            // Answered together with a message before it: somebody is at it until the sandbox hands that answer over.
            this.owe(turn.answer === undefined && this.turns.size === 0 ? "writing" : undefined);
        }
        if (this.open) {
            this.markSeen();
        } else {
            this.tellNews();
        }
        this.host.changed();
        // At once for an answer whose stream was cut, else with the next pass.
        if (this.cut) {
            void this.collect();
        } else {
            this.schedule();
        }
    }

    /* IN */

    // Collects what was written past the cursor, then schedules the next pass. Never throws. It is also how the widget
    // learns that the sandbox went off or came back, so a thread that never spoke, with nothing to collect, asks for the
    // chat's settings, the lightest answer there is.
    private async collect(): Promise<void> {
        // An answer being written here is not in the sandbox's conversation yet; what else is comes with it.
        if (this.turns.size === 0) {
            const { thread, cursor, rev } = this;
            try {
                const pending = this.spoke ? await fetchPending(this.host.endpoint, thread, cursor, rev) : undefined;
                if (pending === undefined) {
                    await fetchConfig(this.host.endpoint);
                }
                this.failures = 0;
                this.setOffline(false);
                // Another pass already took these, or the visitor wrote or started a new chat meanwhile: what is still owed
                // comes with the next pass, from the cursor as it now stands.
                if (pending !== undefined && this.turns.size === 0 && this.thread === thread && this.cursor === cursor && this.rev === rev) {
                    this.take(pending);
                }
            } catch (error) {
                this.failures = Math.min(this.failures + 1, POLL_BACKOFF_MAX);
                const off = isUnreachable(error instanceof EmbedError ? error : undefined);
                if (off && this.turns.size === 0) {
                    this.setOffline(true);
                } else if (!off && this.cut && this.thread === thread) {
                    this.cutShort();
                }
            }
        }
        this.schedule();
    }

    // The sandbox stopped answering, or answers again. While it is off a page offers no chat, and one already open keeps
    // what it shows; what the visitor sends meanwhile goes out once it is back.
    private setOffline(next: boolean): void {
        if (this.offline !== next) {
            this.offline = next;
            this.host.reach(next);
            if (next) {
                // Nobody is writing. The next pass that is answered says who is.
                this.owed = this.owed === "writing" ? undefined : this.owed;
                this.isTeamWriting = false;
            }
            this.schedule();
            this.host.changed();
        }
        if (!next) {
            void this.drain();
        }
    }

    // What the sandbox handed over, and what the visitor's last message waits on now.
    private take({ replies, cursor, state, rev, read, typing }: WidgetPending): void {
        const fresh = replies.filter((reply) => !this.messages.some((message) => message.seq === reply.seq));
        Object.assign(this, { cursor, rev: rev ?? 0, readUpTo: Math.max(this.readUpTo, read ?? 0), isTeamWriting: typing === true });
        this.messages = taken(this.messages, replies);
        const isAnswered = fresh.some((reply) => reply.from !== "visitor");
        if (this.cut && !isAnswered && state !== "writing") {
            this.cutShort();
        } else if (state === "waiting") {
            // What the sandbox itself said stands, when the visitor just wrote.
            this.notice = isAnswered || this.notice === undefined ? { kind: "waiting", text: this.host.words.waiting } : this.notice;
        } else if (isAnswered || state === "writing" || this.notice?.kind === "waiting") {
            this.notice = undefined;
        }
        this.cut = this.cut && state === "writing";
        this.owe(state);
        const heard = fresh.findLast((reply) => reply.from === "person");
        if (heard !== undefined) {
            this.quickUntil = Math.max(this.quickUntil, heard.at + QUICK_FOR_MS);
        }
        if (this.open) {
            this.markSeen();
        } else {
            this.tellNews();
        }
        this.outChanged();
    }
    private cutShort(): void {
        this.cut = false;
        this.messages = this.messages.map((message) => (message.standing === "live" ? { ...message, standing: "kept" } : message));
        this.notice = { kind: "failed", text: this.host.words.cut };
        this.host.changed();
    }

    private owe(state: WidgetPending["state"]): void {
        if (state === undefined) {
            this.quickUntil = this.owed === undefined ? this.quickUntil : 0;
        } else if (this.owed === undefined) {
            this.quickUntil = Date.now() + QUICK_FOR_MS;
        }
        this.owed = state;
    }

    private schedule(): void {
        window.clearTimeout(this.poll);
        // Nothing can be written in a thread that never spoke, so a visitor who is only reading the page never polls, unless
        // the sandbox went off and its bubble is to come back. Nor one whose tab is hidden, nor a widget the page has taken
        // out, whose last answer may land after it went.
        if (!(this.spoke || this.offline) || !this.attached || document.visibilityState === "hidden") {
            return;
        }
        const isWatched = this.cut || this.isTeamWriting || Date.now() < this.quickUntil;
        const base = this.open ? (isWatched ? POLL_WAITING_MS : POLL_OPEN_MS) : isWatched ? POLL_OPEN_MS : POLL_CLOSED_MS;
        const ceiling = this.offline && this.open ? POLL_OFFLINE_OPEN_MS : POLL_CEILING_MS;
        // allow(product-polling): a reply written after the stream closed (an approval, a person) has no push the
        // visitor's page can hold: an open stream per visitor would keep the sandbox's tunnel busy and the sandbox awake.
        this.poll = window.setTimeout(() => void this.collect(), Math.min(base * 2 ** this.failures, ceiling));
    }

    /* SEEN */

    private markSeen(): void {
        this.seen = Math.max(this.seen, this.cursor, ...this.messages.map((message) => message.seq ?? 0));
        storeCursor(this.host.config.automationId, this.seen);
        this.tellNews();
    }
    private tellNews(): void {
        const news = this.messages.filter((message) => !isOwn(message) && (message.seq ?? 0) > this.seen);
        const last = news.at(-1);
        const { byAi, byPerson } = this.host.words;
        this.host.news({
            count: news.length,
            latest: last === undefined ? undefined : { who: last.from === "agent" ? byAi : byPerson, text: last.text.replaceAll(/[*_`#>]+/g, "").slice(0, 200) || (last.files[0]?.name ?? "") },
        });
    }
}
