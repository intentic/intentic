import { within } from "@intentic/base/async";
import { briefDuration } from "@intentic/base/format";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { RunnerSyncLine, RunnerSyncWork } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Services } from "../composition.js";

/* WHAT A TURN SHOWS WHILE ITS RUNNER'S COPY OF THE WORKSPACE IS BROUGHT LEVEL. The line said that it was under way and
   nothing more, for two seconds or for sixteen minutes (2026-12-28); now it says what the runner is doing as it says it
   (how far each download is), and for how long it has been at it. */

// The status entry a pull's words replace one another in.
const PULL_STATUS = "runner-pull";

// A pull shorter than this is not timed on screen, and one with nothing new to say is redrawn this often.
const TICK_MS = 5_000;

// What one sync came to: why it failed, if it did, and the conversation's work it reported handling (RunnerSyncWork).
export interface SyncOutcome {
    readonly failure: string | undefined;
    readonly works: readonly RunnerSyncWork[];
}

type SyncLog = Pick<Services["logger"], "info">;

// Reads a sync to what it came to, yielding what it is doing right now as that changes. Its other lines go to the log, not
// the transcript: they are operations plumbing (per-repo acks), and the transcript's own worktree frame already tells the
// user where things stand. The work a line reports is the exception, said in the conversation by whoever drained it
// (workNotice).
async function* readSync(logger: SyncLog, stream: AsyncIterable<RunnerSyncLine>): AsyncGenerator<string, SyncOutcome> {
    const works: RunnerSyncWork[] = [];
    for await (const line of stream) {
        if (line.kind !== "line") {
            return { failure: line.ok ? undefined : (line.detail ?? "the runner's workspace sync failed without saying why"), works };
        }
        if (line.progress === true) {
            yield line.text;
            continue;
        }
        logger.info({ line: line.text }, "runner sync");
        if (line.work !== undefined) {
            works.push(line.work);
        }
    }
    return { failure: "the runner's sync stream ended without an outcome — the link likely dropped", works };
}

/** Reads a sync nobody watches to what it came to. */
export const drainSync = async (logger: SyncLog, stream: AsyncIterable<RunnerSyncLine>): Promise<SyncOutcome> => {
    const reading = readSync(logger, stream);
    for (;;) {
        const step = await reading.next();
        if (step.done === true) {
            return step.value;
        }
    }
};

const statusText = (runnerId: string, doing: string, ms: number): string => {
    const spent = ms < TICK_MS ? "" : ` (${briefDuration(Math.floor(ms / 1000))})`;
    return `Bringing the workspace on the runner "${runnerId}" up to date${spent}${doing === "" ? "" : `: ${doing}`}`;
};

/** A turn's pull, shown while it runs and cleared when it ends, however it does; answers what it came to. */
export async function* showPull(
    logger: SyncLog,
    runnerId: string,
    pull: () => Promise<AsyncIterable<RunnerSyncLine>>,
    tickMs = TICK_MS,
): AsyncGenerator<AgentEvent, SyncOutcome> {
    const from = Date.now();
    let doing = "";
    const status = (): AgentEvent => ({ kind: "agent_status", key: PULL_STATUS, text: statusText(runnerId, doing, Date.now() - from) });
    yield status();
    try {
        const reading = readSync(logger, await pull());
        const read = (): ReturnType<typeof reading.next> => {
            const step = reading.next();
            // Nobody waits on it while a status is on its way out; its failure is thrown by the wait that comes next.
            step.catch(() => undefined);
            return step;
        };
        let next = read();
        for (;;) {
            const step = await within(next, tickMs, undefined);
            if (step?.done === true) {
                return step.value;
            }
            if (step !== undefined) {
                doing = step.value;
                next = read();
            }
            yield status();
        }
    } finally {
        yield { kind: "agent_status", key: PULL_STATUS, text: null };
    }
}
