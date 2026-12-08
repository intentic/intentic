import { accessSync, constants } from "node:fs";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import type { QueuedRun } from "./checker.js";

// THE SANDBOX'S HEAVY-COMMAND QUEUE FOR A CHECK SOMEONE ASKED FOR (2026-12-08). The native compiler over a large project
// is as heavy as anything an agent runs: on `_sandbox/sandbox` that day it took 13-16 s and 5.6-6.8 GiB resident. The
// heavy-command table (@intentic/constants heavy-rules.cjs) catches node programs and the wrapped native ones (pnpm, bun,
// cargo) as they start; this binary, spawned by its path, is neither, so `lsp diag` ran it unqueued into whatever memory
// was free, under the post-edit hook's 30 s limit, and from 2026-11-24 to 12-08 that refused it in 9 conversations with
// "the checker did not answer within 30s" while the host was short of memory. So the CLI starts it behind queue-run,
// as heavy-slot.mjs does for a script the table cannot name: the memory gate first (the daemon prices a run at what the
// same check took last time), then a slot in a lane of its own, so it never waits behind a build.

// A lane of its own, two at once: the table's `vue-typecheck-changed`, a Vue package's changed-files check, has the same
// shape for the same kind of work.
const POOL = "lsp-diag";
const LIMIT = 2;
// The table's shipped settings (heavy-rules.cjs), for a spec that leaves one out.
const SHIPPED = { waitSeconds: 900, memoryGateSeconds: 120, maxHoldSeconds: 1800 };

/** How long a run the queue holds may take, its waits included: up to the table's 900 s for a slot and, short of memory,
 *  as long again at the gate's floor, then the run itself. It ends a hang, it does not cap honest work: vue-check.ts gives
 *  its queued runs the same 30 minutes. */
export const QUEUED_RUN_TIMEOUT_MS = 30 * 60_000;

type JsonObject = { readonly [key: string]: JsonValue };

const isObject = (value: JsonValue | undefined): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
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
        // allow(silent-catch): absent or not executable is exactly "no queue here"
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
