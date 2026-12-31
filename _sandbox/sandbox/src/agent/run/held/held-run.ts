import type { ChildProcess } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SDKMessage, SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import { within } from "@intentic/base/async";
import type { ProcessIdentity } from "@intentic/base/proc-stat";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { endsTurn } from "@intentic/sandbox-contract/policy/failure-codes";
import type { ParkedRequest } from "@intentic/sandbox-contract/events/requests";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import type { FoldStanding } from "@intentic/sandbox-contract/transcript-fold";
import type { Logger } from "pino";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import type { Holding } from "../../../conversations/actor/conversation-holdings.js";
import type { TurnTaint } from "../../../guard/turn-taint.js";
import { opt } from "../../../opt.js";
import type { RunLog, RunMark } from "../../../sessions/run-log.js";
import type { Workload } from "../../../workload/workload-class.js";
import type { SteeringQueue } from "../../checkpoints/agent-steering.js";
import type { AgentQuery, QueryFn } from "../harness/claude-code-stream.js";
import { heldPaths, type HeldRecord, heldRoot, HOLDER_FILES, killIdentity, removeHeld, writeHeldRecord } from "../../../sessions/held-files.js";
import { type Behind, HeldProcess } from "./held-process.js";
import { connectHolder, exitOf, type HolderEvents, type HolderLink, startHolder } from "./holder-client.js";
import { endOf, LineCutter, stamped, typeOf } from "./said-lines.js";
import { TakeoverLines, type Told } from "./takeover-lines.js";

// ONE RUN WHOSE AGENT OUTLIVES THE DAEMON. The agent's CLI is held by a program outside the daemon (_sandbox/run-holder),
// and the run's log says how much of what it said its rows hold (sessions/run-log.ts). A daemon that comes after this one
// takes both up: it plays the agent's output from the first byte, so everything that folds it stands where it stood here,
// draws nothing of what the rows hold, and goes on from there.
//
// The pipeline of a turn is pulled: a frame is asked for once the one before it was folded, drawn and sent. So the
// position moves in the turn's own order of events. `following` marks in the queue where each of the agent's messages
// ends, `paced` reads the marks back as the turn gets to them, and what the run log writes down is the last one reached.

/** Held by the conversation while the run is, by the run's id. */
export const HELD_RUNS: Holding<HeldRun> = { name: "held runs", dropped: (held) => void held.over() };

/** What holds a run's agent, if anything does. */
export const heldRunOf = (conversations: Pick<ConversationActors, "holdings">, run: { readonly id: string } | undefined): HeldRun | undefined =>
    run === undefined ? undefined : conversations.holdings(HELD_RUNS).get(run.id);

/** What a takeover could not go on with once its turn had begun: the caller runs the turn again (held-attach.ts). */
export class TakeoverFailed extends Error {
    override readonly name = "TakeoverFailed";
}

// The end of one message of the agent's, in the queue its frames go through.
export class Reached {
    constructor(readonly at: number) {}
}

/** Where a taken-over agent's output comes from: its holder, or the logs a holder left when the agent ended by itself. */
export interface HeldSource {
    // What the agent had said when this daemon looked.
    readonly said: number;
    readonly open: (events: HolderEvents) => Behind;
    // Lets go of an agent nobody took over after all.
    readonly close: () => void;
}

export interface Takeover {
    readonly record: HeldRecord;
    readonly mark: RunMark;
    readonly told: Told;
    readonly source: HeldSource;
    // The cards that were up, which the agent asks about again.
    readonly parked: readonly ParkedRequest[];
    // When the turn's daemon was last heard of, epoch ms.
    readonly cutAt: number;
}

/** What a turn knows of itself as its agent starts, which its record keeps for the daemon after this one. */
export type HeldFacts = Pick<HeldRecord, "turnId" | "engine" | "account" | "resumed" | "tokens" | "refs"> & { readonly anchor?: ProcessIdentity | undefined };

export interface HeldSpawn {
    readonly workload: Workload;
    readonly command: string;
    readonly args: readonly string[];
    readonly cwd?: string | undefined;
    readonly env: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal | undefined;
    readonly onStderr: (text: string) => void;
    // Removes the CLI's MCP document, which it reads at startup.
    readonly dispose: () => Promise<void>;
    // The CLI as a child of the daemon's, for where no holder starts.
    readonly direct: () => ChildProcess;
}

// What cannot be removed is the tmp sweep's to take.
const disposed = ({ dispose }: HeldSpawn): void => void dispose().catch(() => undefined);

interface HeldRunDeps {
    readonly conversations: Pick<ConversationActors, "holdings">;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly conversationId: string;
    readonly run: string;
    // Where the holder keeps its logs.
    readonly logs: string;
    readonly root?: string;
}

// The run whose rows the position is about.
export interface HeldBooks {
    readonly rows: () => number;
    readonly standing: () => FoldStanding;
    readonly log: RunLog;
}

// How long an answer to the agent waits for what it answers to be on disk: a disk that takes longer costs the next daemon
// at most a row.
const SETTLE_MS = 500;
// How long the turn waits for a message before what was handed to the SDK counts as gone through.
const STARVED_MS = 250;
const EXIT_WAIT_MS = 3_000;
const KILL_WAIT_MS = 5_000;

// An answer given without a request to the model. The stream may sit on one for seconds before it says whether that was
// the turn's answer (claude-code-stream.ts SWALLOW_WAIT_MS), so it is done with only once the message after it is.
const satOn = (message: SDKMessage): boolean => message.type === "result" && message.subtype === "success" && message.num_turns === 0;

const behindLink = (link: HolderLink): Behind => ({ say: link.say, endInput: link.endInput, signal: link.signal, pause: link.pause, resume: link.resume });

/** The logs of an agent that ended while no daemon was there, played as its holder would have. */
export const sourceOfLogs = (logs: string, said: number): HeldSource => ({
    said,
    open: (events) => {
        const output = createReadStream(join(logs, HOLDER_FILES.output));
        output.on("data", (chunk) => events.output(chunk as Buffer));
        output.on("error", events.lost);
        output.on("close", () => {
            void Promise.all([readFile(join(logs, HOLDER_FILES.errors)), readFile(join(logs, HOLDER_FILES.exit), "utf8")]).then(([errors, exit]) => {
                events.errors(errors);
                const { code, signal } = exitOf(exit);
                events.exit(code, signal);
            }, events.lost);
        });
        return { say: async () => undefined, endInput: () => undefined, signal: () => undefined, pause: () => output.pause(), resume: () => output.resume() };
    },
    close: () => undefined,
});

/** An agent's holder, still there: connected before anything of the turn starts, so one that does not answer is found out first. */
export const sourceOfHolder = async (socket: string): Promise<HeldSource> => {
    let target: HolderEvents | undefined;
    let gone = false;
    const link = await connectHolder(socket, {
        output: (bytes) => target?.output(bytes),
        errors: (bytes) => target?.errors(bytes),
        exit: (code, signal) => target?.exit(code, signal),
        lost: () => {
            gone = true;
            target?.lost();
        },
    });
    return {
        said: link.said,
        open: (events) => {
            target = events;
            if (gone) {
                queueMicrotask(events.lost);
            } else {
                link.attach(0);
            }
            return behindLink(link);
        },
        close: link.close,
    };
};

export class HeldRun {
    /** The daemon's mount namespace, by a name that stays when the daemon goes. */
    mountNs: string | undefined;
    private readonly root: string;
    private readonly socket: string;
    private books: HeldBooks | undefined;
    private facts: HeldFacts | undefined;
    private record: HeldRecord | undefined;
    private process: HeldProcess | undefined;
    private lines: TakeoverLines | undefined;
    private carriedCostUsd = 0;
    private posture: { mode: PermissionMode } | undefined;
    private taint: Pick<TurnTaint, "source"> | undefined;
    private steering: SteeringQueue | undefined;
    // What was said into the turn and not to the agent yet, and whether the prompt has gone.
    private waiting: string[] = [];
    private prompted = false;
    // Everything the agent said up to here is in the rows.
    private at: number;
    // Part of the message after it is too, or a frame is being drawn right now: the rows are ahead of `at`.
    private partial = false;
    private drawing = false;
    // The turn is over but for its settlement, which another daemon does over.
    private closed = false;
    private abandoned = false;
    private failed = false;
    // The mode the rows stand in is the posture's again (`mark`'s until then).
    private caughtUp = false;
    private message: { readonly at: number; readonly satOn: boolean } | undefined;
    private readonly fromAgent = new WeakMap<AgentEvent, "played" | "new">();
    // Frames that did not come out of the agent's stream (a card, a page) and are not drawn yet; `unwritten`, or not on disk.
    private asides = 0;
    private drained: (() => void)[] = [];
    private unwritten = false;
    private playing = false;
    // The stream waits for the agent's next message, and since when nothing came of what it was handed.
    private reading = false;
    private starving: ReturnType<typeof setTimeout> | undefined;
    private starting: Promise<void> | undefined;
    private ending: Promise<void> | undefined;
    // Nobody listens to the agent any more, so its holder going is no news.
    private letGo = false;

    constructor(
        private readonly deps: HeldRunDeps,
        /** Set where this daemon goes on with an agent an earlier one started. */
        readonly takeover?: Takeover,
    ) {
        this.root = deps.root ?? heldRoot();
        this.socket = heldPaths(deps.run, this.root).socket;
        this.at = takeover?.mark.at ?? 0;
        this.record = takeover?.record;
        this.waiting = [...(takeover?.mark.said.waiting ?? [])];
        deps.conversations.holdings(HELD_RUNS).hold(deps.conversationId, deps.run, this);
    }

    /** The frame the turn is on is one the rows hold already. */
    get replaying(): boolean {
        return this.playing;
    }

    /** The turn is not this daemon's to write down: its spend was being written when it was cut, or it is given up and runs again. */
    get writtenElsewhere(): boolean {
        return this.failed || this.takeover?.record.settling === true;
    }

    /** The takeover did not hold, so the turn is to run again. */
    giveUp(): void {
        this.failed = true;
    }

    get givenUp(): boolean {
        return this.failed;
    }

    /** The run this is about, as it starts. */
    keptBy(books: HeldBooks): void {
        this.books = books;
    }

    /** What the turn knows of itself; only a turn that said so is held. */
    prepare(facts: HeldFacts, mountNs: string): void {
        this.facts = facts;
        this.mountNs = mountNs;
    }

    /** What of the running turn neither its rows nor its agent's output says. */
    watch(turn: { readonly posture: { mode: PermissionMode }; readonly carriedCostUsd: number }): void {
        this.posture = turn.posture;
        this.carriedCostUsd = turn.carriedCostUsd;
    }

    tainting(taint: Pick<TurnTaint, "source">): void {
        this.taint = taint;
    }

    /** What is said into the turn from here on, before anything is. */
    hearSteers(steering: SteeringQueue): void {
        const { takeover } = this;
        this.steering = steering;
        if (takeover === undefined) {
            steering.heard = (text) => this.waiting.push(text);
            return;
        }
        // What the agent was told is in its input log, which is ahead of the mark; what it was not is said now.
        const handed = Math.max(0, takeover.told.messages - 1);
        const missing = Math.max(0, takeover.mark.said.count - handed);
        const owed = missing === 0 ? [] : this.waiting.slice(-missing);
        this.waiting = [];
        steering.delivered = handed;
        steering.heard = (text) => this.waiting.push(text);
        for (const text of owed) {
            steering.push(text);
        }
    }

    /** A frame on its way into the turn from beside the agent's stream. */
    aside(): void {
        this.asides += 1;
        this.unwritten = true;
    }

    /** A row was drawn from outside the turn (a steer, a gate's card). */
    drawnBeside(): void {
        this.unwritten = true;
    }

    /** `queryFn` with the end of each message the agent sends put into the turn's queue. */
    following(queryFn: QueryFn, reached: (mark: Reached) => void): QueryFn {
        return (args) => {
            const query = queryFn(args);
            return new Proxy<AgentQuery>(query, {
                get: (target, key) => {
                    if (key === Symbol.asyncIterator) {
                        return () => this.follow(target[Symbol.asyncIterator](), reached);
                    }
                    const value: unknown = Reflect.get(target, key, target);
                    return typeof value === "function" ? (value as (...values: unknown[]) => unknown).bind(target) : value;
                },
            });
        };
    }

    // The stream asks for the next message once every frame of the last one was taken.
    private follow(messages: AsyncIterator<SDKMessage>, reached: (mark: Reached) => void): AsyncIterator<SDKMessage> {
        return {
            next: async () => {
                this.messageOver(reached);
                this.reading = true;
                this.mayStarve();
                const step = await messages.next().finally(() => (this.reading = false));
                if (step.done !== true) {
                    this.message = { at: endOf(step.value) ?? this.message?.at ?? 0, satOn: satOn(step.value) };
                }
                return step;
            },
            return: async (value) => (await messages.return?.(value)) ?? { done: true, value: undefined },
        };
    }

    // Counted from the last line handed over or the last message asked for, whichever was later.
    private mayStarve(): void {
        clearTimeout(this.starving);
        const { lines } = this;
        if (lines !== undefined && !lines.settled) {
            this.starving = setTimeout(() => {
                if (this.reading) {
                    lines.starved();
                }
            }, STARVED_MS);
        }
    }

    private messageOver(reached: (mark: Reached) => void): void {
        const past = this.message;
        if (past !== undefined && !past.satOn) {
            reached(new Reached(past.at));
        }
        const { takeover, posture } = this;
        if (!this.caughtUp && (takeover === undefined || (past?.at ?? 0) >= takeover.mark.at)) {
            this.caughtUp = true;
            // An approval moves the mode without the agent saying so, so what was played may have left it where it was before.
            const mode = takeover?.mark.mode;
            if (mode !== undefined && posture !== undefined) {
                posture.mode = mode as PermissionMode;
            }
        }
    }

    /** A frame out of the agent's stream, before it goes into the turn's queue. */
    streamed(event: AgentEvent): void {
        const from = this.takeover?.mark.at;
        this.fromAgent.set(event, from !== undefined && (this.message?.at ?? 0) <= from ? "played" : "new");
    }

    /** The turn's queue, keeping the position as the turn gets through it. */
    async *paced(queue: AsyncIterable<AgentEvent | Reached>): AsyncGenerator<AgentEvent> {
        for await (const item of queue) {
            if (item instanceof Reached) {
                this.reached(item.at);
                continue;
            }
            const from = this.fromAgent.get(item);
            if (from !== "played" && this.failed) {
                break;
            }
            this.playing = from === "played";
            this.drawing = true;
            this.partial ||= from === "new";
            this.closed ||= item.kind === "error" && endsTurn(item.code);
            yield item;
            this.playing = false;
            this.drawing = false;
            if (from === undefined) {
                this.asideDrawn();
            }
        }
        this.closed = true;
        if (this.failed) {
            throw new TakeoverFailed("its agent was gone before this daemon had all it had said");
        }
    }

    private reached(at: number): void {
        this.partial = false;
        const moved = at > this.at;
        this.at = Math.max(this.at, at);
        this.lines?.done(at);
        if (moved && this.marking) {
            this.books?.log.moved();
        }
    }

    private asideDrawn(): void {
        this.asides -= 1;
        if (this.asides === 0) {
            for (const resolve of this.drained.splice(0)) {
                resolve();
            }
        }
        if (this.marking && !this.partial) {
            this.books?.log.moved();
        }
    }

    private get marking(): boolean {
        return this.record !== undefined && !this.closed && !this.abandoned;
    }

    // Where the run stands, or undefined while the rows are ahead of anything that names.
    private mark(): RunMark | undefined {
        const { books, takeover } = this;
        if (books === undefined || !this.marking || this.drawing || this.partial) {
            return undefined;
        }
        return {
            at: this.at,
            rows: books.rows(),
            standing: books.standing(),
            ...opt("mode", this.caughtUp ? this.posture?.mode : takeover?.mark.mode),
            ...opt("tainted", this.taint?.source() ?? takeover?.mark.tainted),
            said: { count: this.steering?.delivered ?? takeover?.mark.said.count ?? 0, waiting: [...this.waiting] },
        };
    }

    /** The agent's CLI, held; its first start, or the one an earlier daemon started. Undefined for a second CLI of one run. */
    spawn(how: HeldSpawn): SpawnedProcess | undefined {
        if (this.facts === undefined || this.abandoned) {
            return undefined;
        }
        if (this.process !== undefined) {
            this.abandon();
            return undefined;
        }
        const process = new HeldProcess({ fromSdk: (line, say) => this.fromSdk(line, say), endForGood: () => this.endForGood() });
        this.process = process;
        this.ending = new Promise((resolve) => process.once("exit", () => resolve()));
        how.signal?.addEventListener("abort", () => process.kill(), { once: true });
        if (this.takeover === undefined) {
            this.starting = this.start(process, how, this.facts);
        } else {
            disposed(how);
            this.takeUp(process, how, this.takeover);
        }
        return process;
    }

    private async start(process: HeldProcess, how: HeldSpawn, facts: HeldFacts): Promise<void> {
        const { deps, socket } = this;
        let holder: ProcessIdentity | undefined;
        try {
            await mkdir(this.root, { recursive: true, mode: 0o700 });
            await mkdir(deps.logs, { recursive: true, mode: 0o700 });
            const started = await startHolder(how.workload, { ...how, logs: deps.logs, socket });
            holder = started.holder;
            const link = await connectHolder(socket, this.heard(process, how));
            const { anchor, ...known } = facts;
            this.record = {
                v: 1,
                run: deps.run,
                conversationId: deps.conversationId,
                ...known,
                carriedCostUsd: this.carriedCostUsd,
                ...started,
                ...opt("anchor", anchor),
                logs: deps.logs,
                settling: false,
                taken: [],
            };
            // On disk before the agent is told a word: one at work always has a record, and rows that say it did nothing yet.
            await writeHeldRecord(this.record, this.root);
            this.books?.log.marked(() => this.mark());
            await this.books?.log.settled(SETTLE_MS);
            process.once("exit", () => disposed(how));
            link.attach(0);
            process.open(behindLink(link));
        } catch (error) {
            killIdentity(holder);
            this.record = undefined;
            deps.logger.warn({ err: error, conversationId: deps.conversationId, run: deps.run }, "held agents: no holder started, so this turn's agent runs under the daemon as before and ends with it");
            await this.clear(deps.logs);
            this.startUnheld(process, how);
        }
    }

    // Under the daemon after all, as the turn's process already is what the SDK holds.
    private startUnheld(process: HeldProcess, how: HeldSpawn): void {
        const child = how.direct();
        const { stdin, stdout, stderr } = child;
        const ended = (code: number | null, signal: NodeJS.Signals | null): void => {
            disposed(how);
            process.ended(code, signal);
        };
        stdout?.on("data", (chunk: Buffer) => process.hand(chunk));
        stderr?.on("data", (chunk: Buffer) => how.onStderr(chunk.toString("utf8")));
        stdin?.on("error", () => undefined);
        child.once("error", (error) => {
            how.onStderr(error.message);
            ended(1, null);
        });
        child.once("exit", (code, signal) => {
            // The last of its output may still be in the pipe, which a process it left behind can hold open.
            const drained = stdout === null || stdout.readableEnded ? Promise.resolve() : new Promise<void>((resolve) => stdout.once("close", resolve));
            void within(drained, EXIT_WAIT_MS, undefined).then(() => ended(code, signal));
        });
        process.open({
            say: (bytes) => new Promise((resolve) => (stdin === null ? resolve() : stdin.write(bytes, () => resolve()))),
            endInput: () => stdin?.end(),
            signal: (signal) => child.kill(signal),
            pause: () => stdout?.pause(),
            resume: () => stdout?.resume(),
        });
    }

    private takeUp(process: HeldProcess, how: HeldSpawn, { told, source }: Takeover): void {
        // Nothing of the source arrives before this returns.
        const behind = source.open(this.heard(process, how));
        this.lines = new TakeoverLines(told, { toSdk: (bytes) => process.hand(bytes), toCli: (bytes) => void behind.say(bytes), said: source.said });
        this.books?.log.marked(() => this.mark());
        process.open(behind);
    }

    private heard(process: HeldProcess, how: Pick<HeldSpawn, "onStderr">): HolderEvents {
        const { deps } = this;
        const cutter = new LineCutter();
        return {
            output: (bytes) => {
                for (const { line, end } of cutter.take(bytes)) {
                    if (this.lines === undefined) {
                        process.hand(stamped(line, end));
                    } else {
                        this.lines.fromCli(line, end);
                    }
                }
                this.lines?.reached(cutter.taken);
                this.mayStarve();
            },
            errors: (bytes) => how.onStderr(bytes.toString("utf8")),
            exit: (code, signal) => process.ended(code, signal),
            lost: () => {
                if (this.letGo) {
                    process.ended(1, null);
                    return;
                }
                this.failed = this.takeover !== undefined && cutter.taken < this.takeover.source.said;
                deps.logger.warn({ conversationId: deps.conversationId, run: deps.run, taken: cutter.taken }, "held agents: the holder of this turn's agent went away, and the agent with it");
                this.endForGood();
                process.ended(1, null);
            },
        };
    }

    private async fromSdk(line: string, say: (bytes: Buffer) => Promise<void>): Promise<void> {
        const said = typeOf(line) === "user";
        const steer = said && this.prompted;
        this.prompted ||= said;
        if (steer) {
            // The row of what was said is drawn in the same breath as it is handed over, but behind it.
            await new Promise(setImmediate);
        }
        if (this.unwritten) {
            await this.settle();
        }
        const bytes = this.lines === undefined ? Buffer.from(`${line}\n`, "utf8") : this.lines.fromSdk(line);
        if (bytes !== undefined) {
            await say(bytes);
        }
        if (steer) {
            this.waiting.shift();
        }
    }

    // What the agent is about to be answered on is drawn and on disk first, so no daemon after this one asks or shows it again.
    private async settle(): Promise<void> {
        this.unwritten = false;
        if (this.asides > 0) {
            await within(new Promise<void>((resolve) => this.drained.push(resolve)), SETTLE_MS, undefined);
        }
        if (this.marking) {
            await this.books?.log.settled(SETTLE_MS);
        }
    }

    /** The turn's spend and its books are about to be written: a daemon after this one finishes the turn without them. */
    async settling(): Promise<void> {
        if (this.record === undefined || this.abandoned) {
            return;
        }
        const { deps } = this;
        this.record = { ...this.record, settling: true };
        // A record that cannot be written costs the next daemon the agent, never this one the turn.
        await writeHeldRecord(this.record, this.root).catch((error: Error) =>
            deps.logger.warn({ err: error, conversationId: deps.conversationId, run: deps.run }, "held agents: a held turn's record could not be written"),
        );
    }

    // From here on nobody takes this run over, though its agent may work on: a CLI a prune started goes on from a session of
    // its own (harness/prune/context-prune.ts), which the first one's logs know nothing of.
    private abandon(): void {
        this.abandoned = true;
        void this.clear(undefined);
    }

    private endForGood(): void {
        killIdentity(this.record?.holder);
    }

    /** The run is recorded, or gone: its agent ended, and nothing of it left. Never throws. */
    async over(): Promise<void> {
        const { deps } = this;
        deps.conversations.holdings(HELD_RUNS).drop(deps.run);
        // One stopped as it started has its holder and its files a moment later.
        await this.starting;
        const { record } = this;
        if (record === undefined) {
            return;
        }
        this.abandoned = true;
        await this.ended(EXIT_WAIT_MS);
        this.letGo = true;
        this.endForGood();
        await this.ended(KILL_WAIT_MS);
        this.takeover?.source.close();
        await this.clear(record.logs);
    }

    private async ended(withinMs: number): Promise<void> {
        if (this.ending !== undefined && this.process?.hasEnded === false) {
            await within(this.ending, withinMs, undefined);
        }
    }

    private async clear(logs: string | undefined): Promise<void> {
        const { deps } = this;
        await removeHeld(deps.run, logs, this.root).catch((error: Error) =>
            deps.logger.warn({ err: error, conversationId: deps.conversationId, run: deps.run }, "held agents: what a finished turn's holder kept could not be removed, the next start does it"),
        );
    }
}
