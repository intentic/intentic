import { accessSync, constants } from "node:fs";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import type { QueuedRun } from "./checker.js";
import { isObject, type JsonObject } from "./json-object.js";

// The sandbox's heavy-command queue, for a check someone asked for. The heavy-command table (@intentic/constants
// heavy-rules.cjs) catches commands as a shell or node starts them; a checker spawned by its path is neither, so the CLI
// starts it behind queue-run itself, as heavy-slot.mjs does for a script the table cannot name: the memory gate first
// (the daemon prices a run at what the same check took last time), then a slot in a lane of its own, so it never waits
// behind a build. Unqueued, checks started into whatever memory was free and were refused at their time limit in 9
// conversations between 2026-11-24 and 12-08.

// A lane of its own, two at once.
const POOL = "lsp-diag";
const LIMIT = 2;
// The table's shipped settings (heavy-rules.cjs), for a spec that leaves one out.
const SHIPPED = { waitSeconds: 900, memoryGateSeconds: 120, maxHoldSeconds: 1800 };

/** How long a run the queue holds may take, its waits included: up to the table's 900 s for a slot and, short of memory,
 *  as long again at the gate's floor, then the run itself. It ends a hang, it does not cap honest work. */
export const QUEUED_RUN_TIMEOUT_MS = 30 * 60_000;

const isSeconds = (value: JsonValue | undefined): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isPath = (value: JsonValue | undefined): value is string => typeof value === "string" && value !== "";

// What this reads of the table the daemon hands every command an agent runs, in INTENTIC_HEAVY (heavy-turn.cjs reads the
// same): queue-run, when the owner's queue is on, and the table's settings for how long a command waits and holds.
interface HandedQueue {
    readonly queueRun: string;
    readonly seconds: Readonly<Record<keyof typeof SHIPPED, number>>;
}

const handedQueue = (raw: string | undefined): HandedQueue | undefined => {
    const spec = raw === undefined ? undefined : parseJsonOr(raw, undefined);
    if (!isObject(spec) || spec["queue"] !== true || !isPath(spec["queueRun"])) {
        return undefined;
    }
    const rules: JsonObject = isObject(spec["rules"]) ? spec["rules"] : {};
    const setting = (key: keyof typeof SHIPPED): number => {
        const value = rules[key];
        return isSeconds(value) ? value : SHIPPED[key];
    };
    return {
        queueRun: spec["queueRun"],
        seconds: { waitSeconds: setting("waitSeconds"), memoryGateSeconds: setting("memoryGateSeconds"), maxHoldSeconds: setting("maxHoldSeconds") },
    };
};

const runnable = (path: string): boolean => {
    try {
        accessSync(path, constants.X_OK);
        return true;
    } catch {
        // absent or not executable is exactly "no queue here"
        return false;
    }
};

/** The queue a compiler run starts behind, or undefined to start it at once: off the sandbox (no table handed down),
 *  with the owner's queue switched off, and inside a run that already holds a slot, which nothing below is judged again
 *  for. What the queue says while it holds the run goes to `say`. */
export const sandboxQueue = (say: (text: string) => void, env: NodeJS.ProcessEnv = process.env): QueuedRun | undefined => {
    if (env["INTENTIC_HEAVY_HELD"] !== undefined || env["INTENTIC_QUEUE_SLOT"] !== undefined) {
        return undefined;
    }
    const handed = handedQueue(env["INTENTIC_HEAVY"]);
    if (handed === undefined || !runnable(handed.queueRun)) {
        return undefined;
    }
    const { seconds } = handed;
    return {
        command: handed.queueRun,
        args: [
            "--pool",
            POOL,
            "--limit",
            String(LIMIT),
            "--wait",
            String(seconds.waitSeconds),
            "--memory-gate",
            String(seconds.memoryGateSeconds),
            "--max-hold",
            String(seconds.maxHoldSeconds),
            "--on-deadline",
            "run",
            "--label",
            POOL,
            "--",
        ],
        say,
    };
};
