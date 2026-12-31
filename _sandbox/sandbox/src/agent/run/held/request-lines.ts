import type { HeldLines, TakeoverPorts } from "./held-engine.js";
import { messageIn, stamped } from "./said-lines.js";

// WHAT PASSES BETWEEN A RUNNING AGENT AND A CLIENT THAT DID NOT START IT (held-engine.ts), for a program that numbers its
// requests and answers under the same number. The client makes the requests its earlier self made, in its own numbers, so
// the two are matched by what they ask, in the order they were asked:
//
// - A request the log has goes nowhere: the answer it got is played to this client under the number it asked with now. The
//   answer waits for its request, and what the agent said after it waits with it, so the client stands where it stood as
//   it reads on.
// - A request the log has not is a new one, and goes to the agent under a number no earlier client used.
// - The agent's own requests that were answered go nowhere, and those still open are asked again in their place.

type Id = string | number;
type Message = { readonly id?: unknown; readonly [field: string]: unknown };

/** What one message is to the side that hears it. */
export type Said =
    /** A request, by what it asks for; its answer names the same `id`. */
    | { readonly kind: "asks"; readonly id: Id; readonly name: string }
    | { readonly kind: "answers"; readonly id: Id }
    /** Anything nobody answers. */
    | { readonly kind: "tells"; readonly name: string };

/** How a program's messages are told apart; undefined for one this reading does not know, which passes as it is. */
export interface RequestWords {
    readonly ofClient: (message: Message) => Said | undefined;
    readonly ofAgent: (message: Message) => Said | undefined;
}

const isId = (value: unknown): value is Id => typeof value === "string" || typeof value === "number";

const rpcSaid = ({ id, method }: Message): Said | undefined => {
    if (typeof method === "string") {
        return isId(id) ? { kind: "asks", id, name: method } : { kind: "tells", name: method };
    }
    return isId(id) ? { kind: "answers", id } : undefined;
};

/** JSON-RPC 2.0, with or without its version said on every message. */
export const JSON_RPC: RequestWords = { ofClient: rpcSaid, ofAgent: rpcSaid };

/** The messages of a log, whole lines alone. */
export const messagesIn = (log: string): Message[] => 
    log.split("\n").flatMap((line) => {
        const message = messageIn(line);
        return message === undefined ? [] : [message as Message];
    });

/** What the daemons before this one said to the agent, as its input log has it. */
export interface Logged {
    // Their requests, in order; `early`, before the prompt.
    readonly asked: readonly { readonly id: Id; readonly name: string; readonly early: boolean }[];
    readonly told: readonly string[];
    // The agent's requests that have an answer.
    readonly answered: ReadonlySet<Id>;
}

export const loggedIn = (words: RequestWords, messages: readonly Message[], isPrompt: (message: Message) => boolean): Logged => {
    const asked: { id: Id; name: string; early: boolean }[] = [];
    const told: string[] = [];
    const answered = new Set<Id>();
    let early = true;
    for (const message of messages) {
        early &&= !isPrompt(message);
        const said = words.ofClient(message);
        if (said?.kind === "asks") {
            asked.push({ id: said.id, name: said.name, early });
        } else if (said?.kind === "answers") {
            answered.add(said.id);
        } else if (said?.kind === "tells") {
            told.push(said.name);
        }
    }
    return { asked, told, answered };
};

// How long the agent's next word waits for the client's: for a request it has not made again, which it does unless this
// build no longer makes it; and before the prompt after each answer, since the client may not listen yet to what came next.
const UNMADE_MS = 10_000;
const MOMENT_MS = 1_000;

// A daemon's own numbers, by which taker it was, so no two of them ever ask under the same.
const TAKER = /^t(\d+)-/u;
const takerAfter = ({ asked }: Logged): number => 1 + Math.max(0, ...asked.map(({ id }) => Number(TAKER.exec(String(id))?.[1] ?? 0)));

interface Line {
    readonly text: Buffer;
    readonly end: number;
}

const bytesOf = (message: Message): Buffer => Buffer.from(`${JSON.stringify(message)}\n`, "utf8");

export class RequestLines implements HeldLines {
    // Nothing here waits for the client to be done with a message: it hears the agent's requests in the order they came.
    readonly settled = true;
    private readonly taker: number;
    // Logged requests this client has not made again: by name in order, and all of them.
    private readonly unmade = new Map<string, Id[]>();
    private readonly unmadeIds = new Set<Id>();
    // Those from before the prompt the agent's answer to has not gone on yet.
    private readonly early: Set<Id>;
    private readonly untold: string[];
    // Whom the answer to a request is for, by the number the agent knows it under.
    private readonly owed = new Map<Id, Id>();
    // Answers that went by before their request was made.
    private readonly kept = new Map<Id, { readonly message: Message; readonly end: number }>();
    private readonly queue: Line[] = [];
    // An answer from before the prompt went on, and the client has said nothing since.
    private quiet = false;
    private overdue = false;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private readonly waiters: (() => void)[] = [];

    constructor(
        private readonly words: RequestWords,
        private readonly logged: Logged,
        private readonly ports: TakeoverPorts,
        // What of the past is not played: nobody can act on it any more.
        private readonly drops: (message: Message) => boolean = () => false,
    ) {
        this.taker = takerAfter(logged);
        this.early = new Set(logged.asked.flatMap(({ id, early }) => (early ? [id] : [])));
        this.untold = [...logged.told];
        for (const { id, name } of logged.asked) {
            this.unmade.set(name, [...(this.unmade.get(name) ?? []), id]);
            this.unmadeIds.add(id);
        }
    }

    fromAgent(text: Buffer, end: number): void {
        if (end > this.ports.said && this.queue.length === 0 && this.owed.size === 0 && this.unmadeIds.size === 0) {
            this.ports.toClient(stamped(text, end));
            return;
        }
        this.queue.push({ text, end });
        this.play();
    }

    fromClient(text: string): Buffer | undefined {
        this.quiet = false;
        const message = messageIn(text) as Message | undefined;
        const said = message === undefined ? undefined : this.words.ofClient(message);
        const passes = message === undefined || said === undefined ? Buffer.from(`${text}\n`, "utf8") : this.said(message, said);
        this.play();
        return passes;
    }

    private said(message: Message, said: Said): Buffer | undefined {
        if (said.kind === "answers") {
            return bytesOf(message);
        }
        if (said.kind === "tells") {
            const at = this.untold.indexOf(said.name);
            if (at !== -1) {
                this.untold.splice(at, 1);
                return undefined;
            }
            return bytesOf(message);
        }
        const again = this.unmade.get(said.name)?.shift();
        if (again === undefined) {
            const id = `t${String(this.taker)}-${String(said.id)}`;
            this.owed.set(id, said.id);
            return bytesOf({ ...message, id });
        }
        this.unmadeIds.delete(again);
        const answer = this.kept.get(again);
        if (answer === undefined) {
            this.owed.set(again, said.id);
        } else {
            this.kept.delete(again);
            this.toClient({ ...answer.message, id: said.id }, answer.end);
        }
        return undefined;
    }

    reached(): void {}
    done(): void {}
    starved(): void {}

    passed(): Promise<void> {
        return this.queue.length === 0 ? Promise.resolve() : new Promise((resolve) => this.waiters.push(resolve));
    }

    private play(): void {
        for (let next = this.queue[0]; next !== undefined; next = this.queue[0]) {
            const message = messageIn(next.text) as Message | undefined;
            const said = message === undefined ? undefined : this.words.ofAgent(message);
            const waits = this.waitFor(said);
            if (waits !== undefined && !this.overdue) {
                this.timer ??= setTimeout(() => {
                    this.timer = undefined;
                    this.overdue = true;
                    this.play();
                }, waits);
                return;
            }
            clearTimeout(this.timer);
            this.timer = undefined;
            this.overdue = false;
            this.quiet = false;
            this.queue.shift();
            this.pass(next, message, said);
        }
        for (const resolve of this.waiters.splice(0)) {
            resolve();
        }
    }

    // How long the line may wait for the client to be where it was when it heard it; undefined where it is.
    private waitFor(said: Said | undefined): number | undefined {
        if (said?.kind === "answers" && this.unmadeIds.has(said.id)) {
            return UNMADE_MS;
        }
        // Past the last of them the client's next word is the prompt.
        return this.quiet ? (this.early.size === 0 ? UNMADE_MS : MOMENT_MS) : undefined;
    }

    private pass({ text, end }: Line, message: Message | undefined, said: Said | undefined): void {
        if (message !== undefined && said?.kind === "answers") {
            this.answered(message, said.id, end);
            return;
        }
        const past = end <= this.ports.said;
        if (past && message !== undefined && (this.drops(message) || (said?.kind === "asks" && this.logged.answered.has(said.id)))) {
            return;
        }
        this.ports.toClient(stamped(text, end));
    }

    private answered(message: Message, id: Id, end: number): void {
        this.quiet = this.early.delete(id);
        const client = this.owed.get(id);
        if (client !== undefined) {
            this.owed.delete(id);
            this.toClient({ ...message, id: client }, end);
        } else if (this.unmadeIds.has(id)) {
            this.kept.set(id, { message, end });
        }
    }

    private toClient(message: Message, end: number): void {
        this.ports.toClient(stamped(Buffer.from(JSON.stringify(message), "utf8"), end));
    }
}
