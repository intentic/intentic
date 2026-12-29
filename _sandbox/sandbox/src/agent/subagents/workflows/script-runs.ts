import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { isInside } from "@intentic/base/contained";
import { whenAborted } from "@intentic/base/async";
import { DisposableStore } from "@intentic/base/lifecycle";
import { errorMessage } from "@intentic/base/errors";
import type { Services } from "../../../composition.js";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { expectWords, type Holding } from "../../../conversations/actor/conversation-holdings.js";
import { WORDS_SAID, wordsSaid } from "../waiting/work-wait.js";
import { wakeParent } from "../../../conversations/land/child-lands.js";
import { opt } from "../../../opt.js";
import type { ResultValue } from "../child-result.js";
import { type ChildParent, spawnDepthOf } from "../children.js";
import { agentCall, cancelWorker, forgetWorker, placesFor, resetCallsForTest, type RunContext } from "./script-run-calls.js";
import { type Cache, cacheOf, keepRun, type LiveRun, runFiles, runOnFile, type ScriptCall, type ScriptDefaults, type ScriptRun } from "./script-run-store.js";
import { ScriptMetaSchema, splitScript } from "./script-source.js";
import { readLiteral, runScript } from "./script-vm.js";
import { addLiveRun, dropLiveRun, liveRun, resetLiveRunsForTest, type RunStop, showRunsOf, stopLiveRun } from "./live-runs.js";
import { defineInFlight } from "../../../seams/restart/in-flight.js";

/* Run coordination scripts independently of the parent; each agent() works in its own child worktree and lands into the parent's checkout.
 * Schema results may retry twice; only the fan-out's final result wakes the parent, not each child's ending.
 * Persist calls by prompt, work-changing options and occurrence count, replaying completed results regardless of completion order.
 * Resume existing in-flight children after restart; edited scripts reuse unchanged calls rather than spawning or paying twice. */

// How many of a run's workers may run at once unless it asks for fewer, and at most.
export const DEFAULT_CONCURRENCY = 8;
export const MAX_CONCURRENCY = 20;
// Log lines kept on a run, and how long each may be.
const LOG_KEPT = 200;
const LOG_LINE_CHARS = 500;
// How much of a run's result its parent's wake carries before pointing at the status tool.
const WAKE_RESULT_CHARS = 8_000;

export interface ScriptRunRequest {
    // The script itself, or a path to it in the parent's working tree.
    readonly script?: string;
    readonly scriptPath?: string;
    readonly args?: ResultValue;
    readonly defaults?: ScriptDefaults;
    readonly concurrency?: number;
    // A finished run of this parent's whose calls this one may hand back unchanged.
    readonly resume?: string;
}

export type ScriptRunStart = { readonly ok: true; readonly run: string; readonly note: string } | { readonly ok: false; readonly message: string };

// What a run stopped from outside its script ends on, by who stopped it.
const STOPPED_BY: Record<RunStop, string> = {
    agent: "The fan-out was stopped.",
    owner: "A person stopped it from the board. Start it again only if they ask: resume with its id keeps every call it finished.",
    left: "Its conversation left the board.",
};

// The wake a run's parent gets as it ends, said once, into its live turn or a turn of its own.
const endingWords = (run: string, record: ScriptRun): string => {
    const calls = record.calls.length;
    const cached = record.calls.filter((call) => call.cached === true).length;
    const failed = record.calls.filter((call) => call.state === "failed").length;
    const head =
        record.state === "done" ? "finished" : record.state === "stopped" ? "was stopped" : "failed";
    const counts = `${calls} agent call${calls === 1 ? "" : "s"}${cached > 0 ? `, ${cached} handed back from an earlier run` : ""}${failed > 0 ? `, ${failed} failed` : ""}`;
    const result = record.result === undefined ? "" : JSON.stringify(record.result, undefined, 2);
    const body =
        record.state === "done"
            ? result.length <= WAKE_RESULT_CHARS
                ? ["What it returned:", "```json", result, "```"]
                : [`What it returned is ${result.length} characters: read it whole with wait (target: "${run}").`]
            : [record.error ?? ""];
    return [
        `Fan-out \`${record.name}\` (run \`${run}\`) ${head}: ${counts}.`,
        "",
        ...body,
        "",
        "Its workers' changes reached your checkout the way any subagent's do. What it returned is its workers' own account: check what matters before you build on it.",
    ].join("\n");
};

// A run a person stopped wakes nobody: a turn it opened would read the ending as news and might start the run again,
// the very thing the press stopped. Its record says who stopped it, for the next turn that waits on it.
const tellParent = async (services: Services, run: string, record: ScriptRun, stoppedBy?: RunStop): Promise<void> => {
    if (stoppedBy === "owner") {
        services.logger.info({ run, parent: record.parent }, "workflow run: a person stopped it, so its ending wakes nobody");
        return;
    }
    await wakeParent(services, record.parent, endingWords(run, record), { source: "workflows" });
};

// Runs a run's script to its end, then settles it: its calls still open stopped, its file written, its parent told.
const execute = async (services: Services, live: LiveRun, cache: Cache): Promise<void> => {
    const record = live.record;
    const context: RunContext = {
        services,
        live,
        parent: { conversationId: record.parent },
        cache,
        places: placesFor(record.concurrency),
        asked: new Map(),
    };
    const parts = splitScript(record.source);
    const ended =
        "fault" in parts
            ? { error: parts.fault }
            : await runScript(
                  parts.body,
                  record.args,
                  {
                      agent: (prompt, options) => agentCall(context, prompt, options),
                      phase: (title) => {
                          record.phase = title.slice(0, 120);
                          keepRun(services, live);
                      },
                      log: (line) => {
                          record.log = [...record.log, line.slice(0, LOG_LINE_CHARS)].slice(-LOG_KEPT);
                          keepRun(services, live);
                      },
                  },
                  live.stop.signal,
              );
    record.state = live.stop.signal.aborted ? "stopped" : "value" in ended ? "done" : "failed";
    if ("value" in ended) {
        record.result = ended.value;
    } else {
        record.error = live.stoppedBy === undefined ? ended.error : STOPPED_BY[live.stoppedBy];
    }
    record.endedAt = Date.now();
    // A call the script never waited for has nobody to read it: its worker stops, its work stays in its worktree. Not
    // waited for: a worker's turn unwinds in its own time, and the run has ended either way.
    for (const call of record.calls) {
        if (call.state === "running") {
            call.state = "failed";
            call.error = "The fan-out ended before this call.";
            if (call.child !== undefined) {
                forgetWorker(call.child);
                void cancelWorker(services, context.parent, call.child);
            }
        }
    }
    // Its parent reads as woken from the moment the run is off its card until the ending is said: at rest between the two,
    // it read for that moment as one nothing wakes, asking the owner to land what the turn on its way lands.
    const said = live.stoppedBy === "owner" ? undefined : expectWords(services.conversations, record.parent, "fanout-ending", "sandbox");
    // Off the live list before the last write, so the write that files its ending takes it off its parent's card too.
    dropLiveRun(live.id);
    keepRun(services, live);
    live.ended.resolve();
    try {
        await tellParent(services, live.id, record, live.stoppedBy);
    } finally {
        said?.();
    }
};

const launch = (services: Services, id: string, record: ScriptRun, cache: Cache): LiveRun => {
    const live: LiveRun = { id, record, stop: new AbortController(), ended: Promise.withResolvers<void>() };
    addLiveRun(live);
    keepRun(services, live);
    void (async (): Promise<void> => {
        try {
            await execute(services, live, cache);
        } catch (error) {
            services.logger.error({ err: error, run: id }, "workflow run: ended on a fault of the daemon's");
            dropLiveRun(id);
            showRunsOf(services, record.parent);
            live.ended.resolve();
        }
    })();
    return live;
};

// The script a request names: given inline, or read from the parent's working tree and nowhere else.
const scriptOf = async (request: ScriptRunRequest, cwd: string): Promise<{ readonly source: string } | { readonly fault: string }> => {
    if ((request.script === undefined) === (request.scriptPath === undefined)) {
        return { fault: "Give the fan-out exactly one of `script` (the script itself) or `scriptPath` (a file in your working tree)." };
    }
    if (request.script !== undefined) {
        return { source: request.script };
    }
    const path = resolve(cwd, request.scriptPath ?? "");
    try {
        const [real, root] = await Promise.all([realpath(path), realpath(cwd)]);
        if (!isInside(root, real)) {
            return { fault: `${request.scriptPath ?? ""} is outside your working tree.` };
        }
        return { source: await readFile(real, "utf8") };
    } catch (error) {
        return { fault: `${request.scriptPath ?? ""} could not be read: ${errorMessage(error)}` };
    }
};

// What an earlier run of this parent's hands a resumed one: its finished calls.
const resumedCache = async (services: Services, parent: string, run: string | undefined): Promise<Cache | { readonly fault: string }> => {
    if (run === undefined) {
        return new Map();
    }
    if (liveRun(run) !== undefined) {
        return { fault: `Run ${run} is still running: stop it first, or wait for it.` };
    }
    const earlier = await runOnFile(services, run);
    if (earlier === undefined || earlier.parent !== parent) {
        return { fault: `No run ${run} of this conversation's to resume.` };
    }
    return cacheOf(earlier.calls);
};

/** The parent of a run, and its live turn's folder, which a script's path is read against. */
type ScriptParent = ChildParent & { readonly cwd: string };

// A spawned child is offered no fan-out (harness-servers.ts spawnedTurn), but a runner from before 2026-12-28 offers it
// one, not knowing its conversation was spawned, and hands the call here.
const SPAWNED_FAN_OUT =
    "This conversation may not start a fan-out: another conversation spawned it, and a fan-out stays with the conversation nobody spawned. Use `spawn` for the helpers you need, or report what is left to your parent.";

/** Starts a fan-out for a parent: its script read and checked, its first call made, its id answered at once. */
export const startScriptRun = async (services: Services, parent: ScriptParent, request: ScriptRunRequest): Promise<ScriptRunStart> => {
    if (spawnDepthOf(services.conversations, parent.conversationId) > 0) {
        return { ok: false, message: SPAWNED_FAN_OUT };
    }
    const script = await scriptOf(request, parent.cwd);
    if ("fault" in script) {
        return { ok: false, message: script.fault };
    }
    const parts = splitScript(script.source);
    if ("fault" in parts) {
        return { ok: false, message: parts.fault };
    }
    const literal = await readLiteral(parts.metaLiteral);
    const meta = "fault" in literal ? undefined : ScriptMetaSchema.safeParse(literal.value);
    if (meta === undefined || !meta.success) {
        return { ok: false, message: "fault" in literal ? literal.fault : "Its `meta` needs a `name` (and may have a `description` and `phases`)." };
    }
    const cache = await resumedCache(services, parent.conversationId, request.resume);
    if ("fault" in cache) {
        return { ok: false, message: cache.fault };
    }
    const id = `wfr-${randomUUID().slice(0, 13)}`;
    const now = Date.now();
    const record: ScriptRun = {
        parent: parent.conversationId,
        cwd: parent.cwd,
        name: meta.data.name,
        ...opt("description", meta.data.description),
        ...opt("phases", meta.data.phases),
        source: script.source,
        args: request.args ?? null,
        ...opt("defaults", request.defaults),
        concurrency: Math.min(MAX_CONCURRENCY, Math.max(1, request.concurrency ?? DEFAULT_CONCURRENCY)),
        ...opt("resumedFrom", request.resume),
        state: "running",
        log: [],
        calls: [],
        startedAt: now,
        at: now,
    };
    launch(services, id, record, cache);
    return {
        ok: true,
        run: id,
        note: `Running. Its workers show under you on the board; its ending wakes this conversation with what it returned, so you need not wait on it. wait (target: "${id}", timeoutSeconds: 0) says where it is; stop (target: "${id}") stops it.`,
    };
};

/** One worker of a run, as its status lists it. */
export interface ScriptWorkerStatus {
    readonly label: string;
    readonly state: ScriptCall["state"];
    readonly child?: string;
    readonly phase?: string;
    readonly error?: string;
}

/** Where a run stands, as its parent reads it. */
export interface ScriptRunStatus {
    readonly run: string;
    readonly name: string;
    readonly state: ScriptRun["state"];
    readonly calls: { readonly total: number; readonly running: number; readonly done: number; readonly failed: number; readonly cached: number };
    readonly workers: readonly ScriptWorkerStatus[];
    readonly log: readonly string[];
    readonly phase?: string;
    readonly phases?: readonly string[];
    readonly result?: ResultValue;
    readonly error?: string;
    // Present when `waitSeconds` was asked: why the wait ended before the run did.
    readonly waitOutcome?: "message" | "timeout" | "ended" | "aborted";
    readonly note?: string;
}

/** A move on a run this conversation does not have, or not in a state to take it. */
export interface ScriptRunRefusal {
    readonly ok: false;
    readonly message: string;
}

/** What stopping a run answers. */
export interface ScriptRunStopped {
    readonly ok: boolean;
    readonly message: string;
}

/** Where a run stands, as its parent reads it. */
const scriptRunStatus = async (services: Services, parent: string, run: string): Promise<ScriptRunStatus | ScriptRunRefusal> => {
    const record = liveRun(run)?.record ?? (await runOnFile(services, run));
    if (record === undefined || record.parent !== parent) {
        return { ok: false, message: `No run ${run} of this conversation's.` };
    }
    const count = (state: ScriptCall["state"]): number => record.calls.filter((call) => call.state === state).length;
    return {
        run,
        name: record.name,
        state: record.state,
        calls: { total: record.calls.length, running: count("running"), done: count("done"), failed: count("failed"), cached: record.calls.filter((call) => call.cached === true).length },
        // Its own workers, the newest forty; one handed back from an earlier run did no work this time.
        workers: record.calls
            .filter((call) => call.cached !== true)
            .slice(-40)
            .map((call) => ({ label: call.label, state: call.state, ...opt("child", call.child), ...opt("phase", call.phase), ...opt("error", call.error) })),
        log: record.log.slice(-20),
        ...opt("phase", record.phase),
        ...opt("phases", record.phases?.map((phase) => phase.title)),
        ...opt("result", record.result),
        ...opt("error", record.error),
    };
};

type WaitOutcome = NonNullable<ScriptRunStatus["waitOutcome"]>;

// A parent parked under `waitSeconds`, as `subagents.wait` parks one (subagent-waits.ts waitingParentIds): it runs nothing
// until its run ends.
const RUN_WAITERS: Holding<true> = { name: "fan-out waits" };

/** Every parent conversation currently parked in a fan-out's `waitSeconds`. */
export const parentsAwaitingRuns = (actors: Pick<ConversationActors, "holdings">): ReadonlySet<string> => {
    const waiters = actors.holdings(RUN_WAITERS);
    return new Set(waiters.entries().flatMap(([id]) => waiters.holder(id) ?? []));
};

// The park under `waitSeconds`: the run ending, the timeout, the turn's stop, or words said into the turn (as the wait
// tool does, so an owner's message or a watch's wake is not left unread for up to half an hour) (2026-10-20). Every
// listener goes with the park, the turn's abort listener included.
const parkOnRun = (ended: Promise<unknown>, ms: number, signal: AbortSignal, heard: { readonly actors: Pick<ConversationActors, "holdings">; readonly parent: string } | undefined): Promise<WaitOutcome> =>
    new Promise<WaitOutcome>((settle) => {
        const held = new DisposableStore();
        const done = new AbortController();
        let settled = false;
        const finish = (outcome: WaitOutcome): void => {
            if (settled) {
                return;
            }
            settled = true;
            done.abort();
            held.dispose();
            settle(outcome);
        };
        const timer = setTimeout(() => finish("timeout"), ms);
        timer.unref();
        held.push(() => clearTimeout(timer));
        held.push(whenAborted(signal, () => finish("aborted")));
        void ended.then(() => finish("ended"));
        if (heard !== undefined) {
            const waiters = heard.actors.holdings(RUN_WAITERS);
            const waiter = randomUUID();
            waiters.hold(heard.parent, waiter, true);
            held.push(() => waiters.drop(waiter));
            // Its own signal ends with the park, so the steer listener does not outlive it to the turn's end.
            void wordsSaid(heard.actors, heard.parent, done.signal).then((said) => {
                if (said.outcome === "message") {
                    finish("message");
                }
            });
        }
    });

/** Waits up to `ms` for a run of this parent's to end, then says where it stands, and why the wait ended. */
export const awaitScriptRun = async (
    services: Services,
    parent: string,
    run: string,
    ms: number,
    signal: AbortSignal,
    actors?: Pick<ConversationActors, "holdings">,
): Promise<ScriptRunStatus | ScriptRunRefusal> => {
    const live = liveRun(run);
    const waitOutcome =
        live !== undefined && live.record.parent === parent && ms > 0
            ? await parkOnRun(live.ended.promise, ms, signal, actors === undefined ? undefined : { actors, parent })
            : undefined;
    const status = await scriptRunStatus(services, parent, run);
    if ("ok" in status && status.ok === false) {
        return status;
    }
    return { ...status, ...opt("waitOutcome", waitOutcome), ...opt("note", waitOutcome === "message" ? WORDS_SAID : undefined) };
};

/** Stops a run of this parent's: its script ends, its workers still working are stopped; their work stays. */
export const stopScriptRun = (parent: string, run: string, why: RunStop = "agent"): ScriptRunStopped => {
    const live = liveRun(run);
    if (live === undefined || live.record.parent !== parent) {
        return { ok: false, message: `No running run ${run} of this conversation's.` };
    }
    stopLiveRun(live, why);
    return { ok: true, message: "Stopping: its workers still working are stopped, and what they wrote stays in their worktrees. Its ending wakes you as usual." };
};

/** What a turn reaches its fan-outs through: its parent's own, from its moves (waiting/moves.ts). */
export interface ScriptRunDoor {
    readonly start: (request: ScriptRunRequest) => Promise<ScriptRunStart>;
    readonly status: (run: string, waitMs: number, signal: AbortSignal) => Promise<ScriptRunStatus | ScriptRunRefusal>;
    readonly stop: (run: string) => ScriptRunStopped;
}

export const scriptRunDoor = (services: Services, parent: ScriptParent): ScriptRunDoor => ({
    start: (request) => startScriptRun(services, parent, request),
    status: (run, waitMs, signal) => awaitScriptRun(services, parent.conversationId, run, waitMs, signal, services.conversations),
    stop: (run) => stopScriptRun(parent.conversationId, run),
});

/**
 * At boot, once the spawned children are back (bootstrap/restart/in-flight-kinds.ts): every run a restart cut goes on where it was, its
 * finished calls handed back and its workers still working waited on, or, where the owner's restart answer resumes
 * nothing, ends saying so.
 */
export const scriptRunsInFlight = defineInFlight({
    name: "scripted workflow runs",
    claim: "roots",
    read: async (services: Services) => (await runFiles(services).list()).entries.filter((run) => run.state === "running"),
    recover: async (services: Services, left, policy) => {
        for (const entry of left) {
            const { id, ...record } = entry;
            const parent = services.agents.entry(record.parent);
            if (parent === undefined || parent.archivedAt !== undefined || !policy.resume) {
                record.state = "failed";
                record.error =
                    parent === undefined || parent.archivedAt !== undefined
                        ? "Its conversation left the board while the sandbox restarted."
                        : `The sandbox restarted, and this restart resumes nothing. Run it again with resume: "${id}" to keep its finished calls.`;
                record.endedAt = Date.now();
                const settled: LiveRun = { id, record, stop: new AbortController(), ended: Promise.withResolvers<void>() };
                keepRun(services, settled);
                await tellParent(services, id, record);
                continue;
            }
            services.logger.info({ run: id, calls: record.calls.length }, "workflow run: picked up where the restart cut it");
            launch(services, id, record, cacheOf(record.calls));
        }
    },
});

/** For a suite: every run in this process forgotten. */
export const resetScriptRunsForTest = (): void => {
    resetLiveRunsForTest();
    resetCallsForTest();
};
