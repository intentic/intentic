import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import type { SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";

// The process an SDK is handed when its CLI is held outside this daemon: the SDK writes to it and reads from it as from a
// child of its own, from the moment it asks for one, while what is behind it (a holder's socket, a holder's finished logs,
// or a plain child where no holder would start) is still being found.

/** What is behind the process: where the SDK's words go and what its signals reach. */
export interface Behind {
    readonly say: (bytes: Buffer) => Promise<void>;
    readonly endInput: () => void;
    readonly signal: (signal: NodeJS.Signals) => void;
    readonly pause: () => void;
    readonly resume: () => void;
}

// A process told to end that has not by then is ended for good; the CLI's own unwinding, a hook's or an MCP server's end
// included, takes a second or two.
const END_GRACE_MS = 12_000;

export interface HeldProcessDeps {
    // One line the client says, passed on with `say` or not at all; the next one waits for it.
    readonly fromClient: (line: string, say: (bytes: Buffer) => Promise<void>) => Promise<void>;
    // Ends whatever is behind the process for good, when it did not end by itself.
    readonly endForGood: () => void;
}

// The SDK ends every process it was handed as this one exits, on an exit listener of its own. A held agent is what goes on past
// that: a daemon that stops in order leaves it to the next one, as one that is killed does.
let exiting = false;
process.prependListener("exit", () => {
    exiting = true;
});

export class HeldProcess extends EventEmitter implements SpawnedProcess {
    readonly stdin: Writable;
    readonly stdout: Readable;
    killed = false;
    exitCode: number | null = null;
    signalCode: NodeJS.Signals | null = null;
    private behind: Behind | undefined;
    private found: (behind: Behind) => void = () => undefined;
    private readonly whenFound = new Promise<Behind>((resolve) => {
        this.found = resolve;
    });
    private wanted: NodeJS.Signals | undefined;
    private unfinished = "";
    private over = false;
    private lastResort: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly deps: HeldProcessDeps) {
        super();
        this.stdout = new Readable({ read: () => this.behind?.resume() });
        this.stdin = new Writable({
            write: (chunk: Buffer | string, _encoding, done) => {
                this.said(chunk.toString("utf8")).then(() => done(), done);
            },
            final: (done) => {
                void this.whenFound.then((behind) => behind.endInput());
                done();
            },
        });
        // A CLI that ended takes nothing more, which its exit says; an unheard error here would end the daemon instead.
        this.stdin.on("error", () => undefined);
    }

    private async said(text: string): Promise<void> {
        const behind = await this.whenFound;
        const lines = `${this.unfinished}${text}`.split("\n");
        this.unfinished = lines.pop() ?? "";
        for (const line of lines) {
            if (!this.over) {
                await this.deps.fromClient(line, behind.say);
            }
        }
    }

    /** What the SDK said and asked so far goes to `behind`, and everything from now on. */
    open(behind: Behind): void {
        this.behind = behind;
        if (this.wanted !== undefined) {
            behind.signal(this.wanted);
        }
        this.found(behind);
    }

    /** Bytes for the SDK, as the CLI's output. */
    hand(bytes: Buffer): void {
        if (!this.over && !this.stdout.push(bytes)) {
            this.behind?.pause();
        }
    }

    /** The program is gone. `read`: its end is told once the client has read all it said, and not before. */
    ended(code: number | null, signal: NodeJS.Signals | null, { read = false }: { readonly read?: boolean } = {}): void {
        if (this.over) {
            return;
        }
        this.over = true;
        clearTimeout(this.lastResort);
        this.exitCode = code;
        this.signalCode = signal;
        if (read) {
            this.stdout.once("end", () => this.emit("exit", code, signal));
        }
        this.stdout.push(null);
        if (!read) {
            this.emit("exit", code, signal);
        }
    }

    get hasEnded(): boolean {
        return this.over;
    }

    kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
        if (this.over || exiting) {
            return false;
        }
        this.killed = true;
        this.wanted = signal;
        this.behind?.signal(signal);
        this.lastResort ??= setTimeout(() => this.deps.endForGood(), END_GRACE_MS);
        return true;
    }
}
