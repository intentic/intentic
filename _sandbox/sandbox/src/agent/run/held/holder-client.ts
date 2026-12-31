import type { SpawnOptions } from "node:child_process";
import { createConnection, type Socket } from "node:net";
import { constants } from "node:os";
import { within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { ProcessIdentity } from "@intentic/base/proc-stat";
import { programPath } from "../../../seams/program-root.js";
import { spawnAs, type Workload } from "../../../workload/workload-class.js";
import { identityOf, killIdentity } from "../../../sessions/held-files.js";

// The daemon's side of a run-holder (_sandbox/run-holder): starting one, and talking to one over its socket. Frames both
// ways are a letter, a 32-bit big-endian length, and that many bytes (its src/frames.blood says what each letter means).

const FRAME_HEAD = 5;

const frame = (letter: string, body: Buffer = Buffer.alloc(0)): Buffer => {
    const head = Buffer.alloc(FRAME_HEAD);
    head.write(letter, 0, "latin1");
    head.writeUInt32BE(body.length, 1);
    return Buffer.concat([head, body]);
};

const offset = (at: number): Buffer => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64BE(BigInt(at));
    return bytes;
};

export interface HolderEvents {
    readonly output: (bytes: Buffer) => void;
    readonly errors: (bytes: Buffer) => void;
    // How the program ended, once everything it said has been handed over.
    readonly exit: (code: number | null, signal: NodeJS.Signals | null) => void;
    // The holder went away without saying how the program ended.
    readonly lost: () => void;
}

export interface HolderLink {
    // How much the agent had been told and had said when this daemon arrived.
    readonly heard: number;
    readonly said: number;
    readonly attach: (from: number) => void;
    // Whole lines for the program; resolves once they are on their way.
    readonly say: (bytes: Buffer) => Promise<void>;
    readonly endInput: () => void;
    readonly signal: (signal: NodeJS.Signals) => void;
    readonly pause: () => void;
    readonly resume: () => void;
    readonly close: () => void;
}

const SIGNALS = new Map(Object.entries(constants.signals).map(([name, number]) => [number as number, name as NodeJS.Signals]));

/** How a program ended, as the holder writes it: its code, or the signal that ended it. */
export const exitOf = (text: string): { readonly code: number | null; readonly signal: NodeJS.Signals | null } => {
    const [code, signal] = text.trim().split(" ").map(Number);
    const named = signal === undefined || signal === 0 ? undefined : SIGNALS.get(signal);
    return named === undefined ? { code: code ?? 1, signal: null } : { code: null, signal: named };
};

// Frames out of a socket's chunks. What a chunk leaves unfinished waits as pieces, joined once the frame is whole, so a
// frame of many chunks costs one copy.
class Frames {
    private pieces: Buffer[] = [];
    private waiting = 0;

    *take(chunk: Buffer): Generator<{ readonly letter: string; readonly body: Buffer }> {
        this.pieces.push(chunk);
        this.waiting += chunk.length;
        for (;;) {
            const need = this.needed();
            if (need === undefined || this.waiting < need) {
                return;
            }
            const whole = this.joined();
            this.pieces = need === whole.length ? [] : [whole.subarray(need)];
            this.waiting -= need;
            yield { letter: String.fromCharCode(whole[0]!), body: whole.subarray(FRAME_HEAD, need) };
        }
    }

    private needed(): number | undefined {
        if (this.waiting < FRAME_HEAD) {
            return undefined;
        }
        const first = this.pieces[0]!;
        const head = first.length >= FRAME_HEAD ? first : this.joined();
        return FRAME_HEAD + head.readUInt32BE(1);
    }

    private joined(): Buffer {
        const [first] = this.pieces;
        if (this.pieces.length === 1 && first !== undefined) {
            return first;
        }
        const whole = Buffer.concat(this.pieces);
        this.pieces = [whole];
        return whole;
    }
}

const linked = (socket: Socket): Omit<HolderLink, "heard" | "said"> => ({
    attach: (from) => void socket.write(frame("A", offset(from))),
    say: (bytes) => new Promise((resolve) => socket.write(frame("I", bytes), () => resolve())),
    endInput: () => void socket.write(frame("C")),
    signal: (signal) => void socket.write(frame("K", Buffer.from([constants.signals[signal]]))),
    pause: () => void socket.pause(),
    resume: () => void socket.resume(),
    close: () => void socket.destroy(),
});

/** Connects to the holder listening at `path`; rejects where nobody answers. Nothing is sent to `events` before `attach`. */
export const connectHolder = (path: string, events: HolderEvents, waitMs = 5_000): Promise<HolderLink> =>
    new Promise((resolve, reject) => {
        const socket = createConnection(path);
        const frames = new Frames();
        let greeted = false;
        let ended = false;
        const timer = setTimeout(() => socket.destroy(new Error(`the holder at ${path} did not answer`)), waitMs);
        const over = (error?: Error): void => {
            clearTimeout(timer);
            if (!greeted) {
                greeted = true;
                reject(error ?? new Error(`the holder at ${path} hung up`));
            } else if (!ended) {
                ended = true;
                events.lost();
            }
        };
        socket.on("error", over);
        socket.on("close", () => over());
        socket.on("data", (chunk: Buffer) => {
            for (const { letter, body } of frames.take(chunk)) {
                switch (letter) {
                    case "H":
                        clearTimeout(timer);
                        greeted = true;
                        resolve({ ...linked(socket), heard: Number(body.readBigUInt64BE(0)), said: Number(body.readBigUInt64BE(8)) });
                        break;
                    case "O":
                        events.output(body);
                        break;
                    case "E":
                        events.errors(body);
                        break;
                    case "X": {
                        ended = true;
                        const { code, signal } = exitOf(body.toString("latin1"));
                        events.exit(code, signal);
                        socket.end();
                        break;
                    }
                    default:
                        // a letter a newer holder says and this daemon has no use for.
                        break;
                }
            }
        });
    });

// The holder's program in the image, beside netd (_tools/scripts/image/build-netd.sh); a test names its own build.
export const holderBinary = (): string => process.env["INTENTIC_RUN_HOLDER_BINARY"] ?? programPath("/opt/sandbox/netd/intentic-run-holder");

/** An agent nobody listens to is ended after this long: a daemon that has not come back by then is not coming. */
const NOBODY_CAME_MS = 10 * 60_000;

/** Past this much said, the holder starts its log over once its client has everything, and the agent can no longer be taken over. */
const LOG_MAX_BYTES = 256 * 1024 * 1024;

const START_MS = 15_000;

export interface Started {
    readonly holder: ProcessIdentity;
    readonly agent: ProcessIdentity;
}

/**
 * Starts `command` under a holder that outlives this daemon: a session of its own, so neither a signal to the daemon's
 * group nor netd's reaches it. Resolves once the program runs and the holder listens; rejects with its reason otherwise,
 * and then nothing of it is left.
 */
export const startHolder = async (
    workload: Workload,
    { logs, socket, command, args, cwd, env }: { readonly logs: string; readonly socket: string; readonly command: string; readonly args: readonly string[]; readonly cwd?: string | undefined; readonly env: SpawnOptions["env"] },
): Promise<Started> => {
    const child = spawnAs(
        workload,
        holderBinary(),
        ["--dir", logs, "--socket", socket, "--idle-ms", String(NOBODY_CAME_MS), "--max-log-bytes", String(LOG_MAX_BYTES), "--", command, ...args],
        { ...(cwd === undefined ? {} : { cwd }), env, detached: true, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    let words = "";
    let refusal = "";
    const ready = new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => reject(new Error(refusal.trim() === "" ? `the holder ended at its start (${String(code ?? signal)})` : refusal.trim())));
        child.stderr!.on("data", (chunk: Buffer) => {
            refusal += chunk.toString("utf8");
        });
        child.stdout!.on("data", (chunk: Buffer) => {
            words += chunk.toString("utf8");
            const pid = /^ready (\d+)\n/u.exec(words)?.[1];
            if (pid !== undefined) {
                resolve(Number(pid));
            }
        });
    });
    try {
        const pid = await within(ready, START_MS, undefined);
        const holder = child.pid === undefined ? undefined : identityOf(child.pid);
        // An agent gone this soon is told by the holder like any other end; its pid is only for the sweeps to spare.
        const agent = pid === undefined ? undefined : (identityOf(pid) ?? { pid, startTimeTicks: 0 });
        if (holder === undefined || agent === undefined) {
            throw new Error(pid === undefined ? "the holder did not say it was ready" : "the holder was gone as it said it was ready");
        }
        return { holder, agent };
    } catch (error) {
        if (child.pid !== undefined) {
            killIdentity(identityOf(child.pid));
        }
        throw new Error(errorMessage(error), { cause: error });
    } finally {
        // The holder says nothing more on either, and must not keep this daemon's loop alive.
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
    }
};
