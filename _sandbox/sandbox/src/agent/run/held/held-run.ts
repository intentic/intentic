import type { ChildProcess } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { within } from "@intentic/base/async";
import type { ProcessIdentity } from "@intentic/base/proc-stat";
import { opt } from "../../../opt.js";
import { signalGroup, stopTree } from "../../../workload/process-group.js";
import type { Workload } from "../../../workload/workload-class.js";
import type { TurnSpec } from "../../providers/agent-request.js";
import { appendNote, besideSocket, heldPaths, type HeldRecord, heldRoot, HOLDER_FILES, killIdentity, removeHeld, writeHeldRecord } from "../../../sessions/held-files.js";
import { type HeldDeps, type HeldFacts, HELD_RUNS, type Takeover } from "./held.js";
import type { HeldEngine, HeldLines, HeldPast } from "./held-engine.js";
import { HeldPosition, SETTLE_MS, type ToldSteers } from "./held-position.js";
import { type Behind, HeldProcess } from "./held-process.js";
import { connectHolder, exitOf, type HolderEvents, type HolderLink, startHolder } from "./holder-client.js";
import { PastPlayed } from "./past-played.js";
import { LineCutter, stamped } from "./said-lines.js";

// ONE RUN WHOSE AGENT OUTLIVES THE DAEMON. The agent's CLI is held by a program outside the daemon (_sandbox/run-holder),
// and the run's log says how much of what it said its rows hold (held-position.ts). A daemon that comes after this one
// takes both up: it plays the agent's output from the first byte, so everything that folds it stands where it stood here,
// draws nothing of what the rows hold, and goes on from there. What the agent's lines mean is its engine's
// (held-engine.ts).

/** Where a taken-over agent's output comes from: its holder, or the logs a holder left when the agent ended by itself. */
export interface HeldSource {
    // What the agent had said when this daemon looked.
    readonly said: number;
    readonly open: (events: HolderEvents) => Behind;
    // Lets go of an agent nobody took over after all.
    readonly close: () => void;
}

/** An agent that runs a program of its own, as the daemon before left it. */
export interface HeldTakeover extends Takeover {
    readonly record: HeldRecord;
    readonly engine: HeldEngine;
    readonly past: HeldPast;
    readonly notes: readonly unknown[];
    readonly source: HeldSource;
}

export interface HeldSpawn {
    readonly workload: Workload;
    readonly command: string;
    readonly args: readonly string[];
    readonly cwd?: string | undefined;
    readonly env: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal | undefined;
    readonly onStderr: (text: string) => void;
    // Removes what the CLI reads at its startup.
    readonly dispose: () => Promise<void>;
    // It leads all it starts (its tool servers, a command's children), which end with it when it is stopped
    // (workload/process-group.ts).
    readonly tree?: true;
    // The CLI as a child of the daemon's, for where no holder starts.
    readonly direct: () => ChildProcess;
}

/** The turn's agent where it is held by its own pipes, for the runtime that starts it. */
export const heldProcessOf = ({ held }: Pick<TurnSpec, "held">): HeldRun | undefined => (held instanceof HeldRun ? held : undefined);

// What cannot be removed is the tmp sweep's to take.
const disposed = ({ dispose }: HeldSpawn): void => void dispose().catch(() => undefined);

interface HeldRunDeps extends HeldDeps {
    // Where the holder keeps its logs.
    readonly logs: string;
    readonly root?: string;
}

// How long the turn waits for a message before what was handed to the client counts as gone through.
const STARVED_MS = 250;
const EXIT_WAIT_MS = 3_000;
const KILL_WAIT_MS = 5_000;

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

export class HeldRun extends HeldPosition<HeldTakeover> {
    /** The daemon's mount namespace, by a name that stays when the daemon goes. */
    mountNs: string | undefined;
    private readonly root: string;
    private readonly socket: string;
    private engine: HeldEngine | undefined;
    private facts: HeldFacts | undefined;
    private record: HeldRecord | undefined;
    private process: HeldProcess | undefined;
    private lines: HeldLines | undefined;
    // The prompt has gone to the agent.
    private prompted = false;
    // Since when nothing came of what the client was handed.
    private starving: ReturnType<typeof setTimeout> | undefined;
    private starting: Promise<void> | undefined;
    private ending: Promise<void> | undefined;
    // Nobody listens to the agent any more, so its holder going is no news.
    private letGo = false;
    private tree = false;
    // The agent is started, or never will be here: notes have their place, or none.
    private begin: () => void = () => undefined;
    private readonly begun = new Promise<void>((resolve) => {
        this.begin = resolve;
    });
    private readonly played: PastPlayed | undefined;

    constructor(
        protected override readonly deps: HeldRunDeps,
        takeover?: HeldTakeover,
    ) {
        super(deps, takeover);
        this.root = deps.root ?? heldRoot();
        this.socket = heldPaths(deps.run, this.root).socket;
        this.record = takeover?.record;
        this.engine = takeover?.engine;
        this.played = takeover === undefined ? undefined : new PastPlayed(takeover.source.said);
    }

    /** Resolves once the turn stands where its agent does, for whatever answers a call the agent makes beside its output. */
    get pastPlayed(): Promise<void> {
        return this.played?.done ?? Promise.resolve();
    }

    /** What the turn knows of itself, and the program it runs; only a turn that said so is held. */
    prepare(facts: HeldFacts, mountNs: string, engine: HeldEngine): void {
        this.facts = facts;
        this.mountNs = mountNs;
        this.engine = engine;
    }

    /** Where the agent reaches the daemon's door, in place of its own address; undefined for one that goes there itself. */
    get relayOrigin(): string | undefined {
        return this.facts?.relay?.origin;
    }

    protected get known(): boolean {
        return this.record !== undefined;
    }

    protected override get opened(): boolean {
        return this.takeover === undefined || this.prompted;
    }

    protected toldSteers({ past }: HeldTakeover): ToldSteers {
        return { count: past.steered, again: past.again ?? [] };
    }

    protected override handled(at: number): void {
        this.lines?.done(at);
        this.played?.reached(at);
    }

    protected override awaited(): void {
        this.played?.moved();
        this.mayStarve();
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

    /** The agent's CLI, held; its first start, or the one an earlier daemon started. Undefined for a second CLI of one run. */
    spawn(how: HeldSpawn): HeldProcess | undefined {
        if (this.facts === undefined || this.abandoned) {
            return undefined;
        }
        if (this.process !== undefined) {
            this.abandon();
            return undefined;
        }
        const process = new HeldProcess({ fromClient: (line, say) => this.fromClient(line, say), endForGood: () => this.endForGood() });
        this.process = process;
        this.tree = how.tree === true;
        this.ending = new Promise((resolve) => process.once("exit", () => resolve()));
        how.signal?.addEventListener("abort", () => process.kill(), { once: true });
        if (this.takeover === undefined) {
            this.starting = this.start(process, how, this.facts).finally(this.begin);
        } else {
            disposed(how);
            this.takeUp(process, how, this.takeover);
            this.begin();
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
            process.open(this.stopping(behindLink(link)));
        } catch (error) {
            killIdentity(holder);
            this.record = undefined;
            deps.logger.warn({ err: error, conversationId: deps.conversationId, run: deps.run }, "held agents: no holder started, so this turn's agent runs under the daemon as before and ends with it");
            await this.clear(deps.logs);
            this.startUnheld(process, how);
        }
    }

    // Under the daemon after all, as the turn's process already is what the client holds.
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
            signal: (signal) => (how.tree === true ? stopTree(child) : child.kill(signal)),
            pause: () => stdout?.pause(),
            resume: () => stdout?.resume(),
        });
    }

    private takeUp(process: HeldProcess, how: HeldSpawn, { past, source }: HeldTakeover): void {
        const toClient = (bytes: Buffer): void => {
            process.hand(bytes);
            this.played?.moved();
        };
        // Nothing of the source arrives before this returns.
        const behind = source.open(this.heard(process, how));
        this.lines = past.lines({ toClient, toAgent: (bytes) => void behind.say(bytes), said: source.said });
        this.books?.log.marked(() => this.mark());
        process.open(this.stopping(behind));
    }

    // The holder passes a signal on to its program alone.
    private stopping(behind: Behind): Behind {
        return {
            ...behind,
            signal: (signal) => {
                behind.signal(signal);
                this.signalTree(signal);
            },
        };
    }

    private signalTree(signal: NodeJS.Signals): void {
        const { agent } = this.record ?? {};
        if (this.tree && agent !== undefined) {
            try {
                signalGroup(agent.pid, signal);
            } catch (error) {
                this.deps.logger.warn({ err: error, conversationId: this.deps.conversationId, run: this.deps.run }, "held agents: what a stopped agent had started could not be ended with it");
            }
        }
    }

    private heard(process: HeldProcess, how: Pick<HeldSpawn, "onStderr">): HolderEvents {
        const { deps } = this;
        const cutter = new LineCutter();
        let allCame = false;
        return {
            output: (bytes) => {
                for (const { line, end } of cutter.take(bytes)) {
                    if (this.lines === undefined) {
                        process.hand(stamped(line, end));
                    } else {
                        this.lines.fromAgent(line, end);
                    }
                }
                this.lines?.reached(cutter.taken);
                this.mayStarve();
                if (!allCame && this.takeover !== undefined && cutter.taken >= this.takeover.source.said) {
                    allCame = true;
                    void (this.lines?.passed?.() ?? Promise.resolve()).then(() => this.played?.allHanded());
                }
            },
            errors: (bytes) => how.onStderr(bytes.toString("utf8")),
            exit: (code, signal) => {
                const passed = this.lines?.passed?.();
                if (passed === undefined) {
                    process.ended(code, signal);
                } else {
                    void passed.then(() => process.ended(code, signal, { read: true }));
                }
            },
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

    private async fromClient(line: string, say: (bytes: Buffer) => Promise<void>): Promise<void> {
        const says = this.engine?.says(line, this.waiting);
        const steers = says !== undefined && this.prompted ? says : 0;
        this.prompted ||= says !== undefined;
        if (steers > 0) {
            // The row of what was said is drawn in the same breath as it is handed over, but behind it.
            await new Promise(setImmediate);
        }
        if (this.engine?.answers?.(line) === true) {
            this.drawnThrough();
        }
        await this.written();
        const bytes = this.lines === undefined ? Buffer.from(`${line}\n`, "utf8") : this.lines.fromClient(line);
        if (bytes !== undefined) {
            await say(bytes);
            this.waiting.splice(0, steers);
        }
    }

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

    /** Keeps what the daemon after this one has to know and neither the logs nor the rows say; an agent that is not held keeps nothing. */
    async note(note: unknown): Promise<void> {
        await this.begun;
        const { deps, record } = this;
        if (record === undefined || this.abandoned) {
            return;
        }
        await appendNote(record.logs, note).catch((error: Error) => {
            deps.logger.warn({ err: error, conversationId: deps.conversationId, run: deps.run }, "held agents: a turn's notes could not be written, so no later daemon goes on with its agent");
            this.abandon();
        });
    }

    /**
     * Where a program the turn runs beside its agent is held, by the `name` a note says it under: one whose output the agent
     * waits for has to outlive the daemon as well. Undefined for an agent that is not held. Its logs and its socket go with
     * the run's.
     */
    async placeBeside(name: string): Promise<{ readonly logs: string; readonly socket: string } | undefined> {
        await this.begun;
        return this.record === undefined || this.abandoned ? undefined : { logs: join(this.record.logs, name), socket: besideSocket(this.deps.run, name, this.root) };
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

    async over(): Promise<void> {
        const { deps } = this;
        deps.conversations.holdings(HELD_RUNS).drop(deps.run);
        // One stopped as it started has its holder and its files a moment later.
        await this.starting;
        const { record } = this;
        if (record === undefined) {
            killIdentity(this.facts?.relay);
            return;
        }
        this.abandoned = true;
        await this.ended(EXIT_WAIT_MS);
        this.letGo = true;
        this.endForGood();
        await this.ended(KILL_WAIT_MS);
        this.signalTree("SIGKILL");
        killIdentity(this.facts?.relay);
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
