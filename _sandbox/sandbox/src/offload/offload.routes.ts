import { errorMessage } from "@intentic/base/errors";
import { type CommandSignature, commandSignature, lineWords } from "@intentic/constants/memory-room";
import {
    OFFLOAD_ANY_RUNNER,
    type OffloadFrame,
    type OffloadNeeds,
    type OffloadRecord,
    type OffloadTarget,
    type OffloadTargetInput,
} from "@intentic/sandbox-contract/schemas/offload";
import { offloadContract } from "@intentic/sandbox-contract/contracts/offload.contract";
import type { RunnerCommand } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { areasOf } from "../auth/principal.js";
import { type FleetAdviceDeps, fitsNeeds, fleetAdvice, fleetState, placeCommand, sessionUnfit } from "../runners/fleet-advice.js";
import { relayCommand, stopRemoteCommand } from "../runners/offload/command-relay.js";
import type { ExpectedRun } from "../system/resources/queue/command-peaks.js";
import { opt } from "../opt.js";

/* THIS SANDBOX'S SIDE OF AN OFFLOADED COMMAND (settings `offload`). The in-sandbox `offload-run` command asks whether the
   runner a kind of heavy work goes to can take it, snapshots the tree, then runs the line through here, which relays it
   to that runner (runners/runner-command.ts) and streams its frames back unchanged. Nothing here decides WHAT goes where:
   the Bash hook already put `offload-run --to <runner>` in front of the line from the setting. A runner that cannot take
   it answers with one refusal, and `offload-run` runs the line here instead. The one decision made here is for a kind
   sent to "any machine with room" (OFFLOAD_ANY_RUNNER) or asked for with `remote-run`: which runner, if any, at the
   moment the line starts, by what it needs (said, and measured on its earlier runs, here or there: system/resources/queue/command-peaks.ts) and
   how full each machine is (runners/fleet-advice.ts `placeCommand`). Each run's measurements go back into that record, and
   the disk its tree grew to goes with the next run, for the runner to judge whether it has room for another such tree. A
   link that drops mid-run is read through, on a runner that holds its runs (runners/offload/command-relay.ts). */

export type OffloadDeps = Pick<Services, "runners" | "runnerHub" | "logger" | "heavyCommands" | "commandPeaks"> & FleetAdviceDeps;

// Recent runs the runner card lists; a few dozen is enough to see what went where, and it is all in memory.
const RECORDS_KEPT = 40;
const COMMAND_SHOWN = 160;

// The word the owner picked the runner by: the machine that asked for it, else its own id.
const nameOf = async (deps: OffloadDeps, runner: string): Promise<string> => {
    const enrolled = (await deps.runners.list()).find((entry) => entry.id === runner);
    return enrolled?.host ?? runner;
};

// A line as the question and the run name it: the rule it matched, its words, and where it runs.
type OffloadedLine = Pick<OffloadTargetInput, "label" | "command" | "dir">;

// The record it is kept under, the one its runs in this sandbox's own queue are (workload/room-socket.ts).
const signatureOf = ({ label, command, dir }: OffloadedLine): CommandSignature | undefined =>
    label === undefined || command === undefined ? undefined : commandSignature({ rule: label, command: lineWords(command), ...opt("cwd", dir) });

// What this line took on its last runs, here or on a runner; undefined for one never measured or that says too little.
const expectedOf = async (deps: OffloadDeps, line: OffloadedLine): Promise<ExpectedRun | undefined> => {
    const signature = signatureOf(line);
    // allow(silent-catch): an unreadable record places and sizes the line by what was said alone
    return signature === undefined ? undefined : await deps.commandPeaks.expected(signature.key).catch(() => undefined);
};

// What the line needs: what its caller said, raised to what the same command held on its last runs.
const askOf = async (deps: OffloadDeps, input: OffloadTargetInput): Promise<{ readonly needs: OffloadNeeds; readonly durationMs?: number | undefined }> => {
    const expected = await expectedOf(deps, input);
    const memoryMb = Math.max(input.memoryMb ?? 0, expected?.peakMemoryMb ?? 0);
    return { needs: { ...opt("memoryMb", memoryMb > 0 ? memoryMb : undefined), ...opt("gpu", input.gpu === true ? true : undefined) }, durationMs: expected?.durationMs };
};

// "Any machine with room": the runner the fleet reading picks, else here, without a word while this sandbox has room
// (a calm sandbox running its own tests is not news), with one when the caller should hear why (`remote-run` that
// found no runner, a line no machine fits). A pick that fails the checks below by the time it is asked is said too.
const anyTarget = async (deps: OffloadDeps, input: OffloadTargetInput): Promise<OffloadTarget> => {
    const ask = await askOf(deps, input);
    let picked: Awaited<ReturnType<typeof placeCommand>>;
    try {
        picked = await placeCommand(deps, { ...ask, eager: input.eager === true });
    } catch (error) {
        deps.logger.warn({ err: error }, "offload: the fleet could not be read, the line runs here");
        picked = {};
    }
    if (picked.runner === undefined) {
        return { runner: OFFLOAD_ANY_RUNNER, name: "this sandbox", ready: false, ...opt("why", picked.why) };
    }
    return await offloadTarget(deps, { ...input, runner: picked.runner });
};

// A runner named outright is still checked against what the line needs: a build that needs a GPU is not sent to a
// machine without one because the setting named it.
// And a runner refusing disk work (its host wants its disk back, or it has no room: RunnerFacts `diskRefusal`) takes no
// line until that lifts, since it would refuse the tree the line runs in.
const shortOf = async (deps: OffloadDeps, input: OffloadTargetInput, runner: string, name: string): Promise<string | undefined> => {
    const facts = deps.runnerHub.state(runner).facts;
    if (facts?.diskRefusal !== undefined) {
        return `${name} takes no offloaded work right now: ${facts.diskRefusal.reason}`;
    }
    const { needs } = await askOf(deps, input);
    if (needs.memoryMb === undefined && needs.gpu !== true) {
        return undefined;
    }
    if (facts === undefined || fitsNeeds(facts, needs, "now")) {
        return undefined;
    }
    return needs.gpu === true && (facts.gpus ?? []).length === 0
        ? `${name} has no GPU this command can use`
        : `${name} has ${String(Math.round((facts.memoryFreeMb ?? facts.memoryMb) / 1024))} GiB free and this command needs ${String(Math.round((needs.memoryMb ?? 0) / 1024))} GiB`;
};

export const offloadTarget = async (deps: OffloadDeps, input: OffloadTargetInput): Promise<OffloadTarget> => {
    const { runner } = input;
    if (runner === OFFLOAD_ANY_RUNNER) {
        return await anyTarget(deps, input);
    }
    const name = await nameOf(deps, runner);
    const enrolled = (await deps.runners.list()).some((entry) => entry.id === runner);
    if (!enrolled) {
        return { runner, name, ready: false, why: `no runner "${runner}" is set up any more` };
    }
    if (deps.runnerHub.client(runner) === undefined) {
        return { runner, name, ready: false, why: `${name} is offline (the machine is asleep or its runner is stopped)` };
    }
    const short = await shortOf(deps, input, runner, name);
    return short === undefined ? { runner, name, ready: true } : { runner, name, ready: false, why: short };
};

// The line with the disk its tree grew to on earlier runs, for the runner to judge a new tree by (offload-trees.ts).
const sized = async (deps: OffloadDeps, command: RunnerCommand, dir: string | undefined): Promise<RunnerCommand> =>
    command.diskMb === undefined ? { ...command, ...opt("diskMb", (await expectedOf(deps, { ...command, dir }))?.diskMb) } : command;

// What a line took on a runner places the next run of the same command.
const remember = (deps: OffloadDeps, line: OffloadedLine, took: Extract<OffloadFrame, { kind: "exit" }>): void => {
    const signature = took.ran && (took.peakMemoryMb ?? took.durationMs ?? took.treeDiskMb) !== undefined ? signatureOf(line) : undefined;
    if (signature === undefined) {
        return;
    }
    deps.commandPeaks
        .recordAway(signature.key, signature.command, { peakMemoryMb: took.peakMemoryMb, durationMs: took.durationMs, treeDiskMb: took.treeDiskMb })
        .catch((error: Error) => deps.logger.warn({ err: error }, "offload: a run's measurements could not be kept"));
};

// A runner that predates offloading has no such procedure: its oRPC peer answers 404, which the client raises as
// NOT_FOUND. runCommand itself never throws that code, so a NOT_FOUND here is the procedure, never what it ran.
const isMissingProcedure = (error: unknown): boolean => error instanceof ORPCError && error.code === "NOT_FOUND";

// Which runner each live run is on, for a cancel to reach, and the stop that ends its wait while that runner is away.
type LiveRuns = Map<string, { readonly runner: string; readonly stop: AbortController }>;

// A caller that goes away (the command stopped, its terminal closed) stops the line on the runner too, now or once the
// runner is back (runners/offload/command-relay.ts).
const cancelOf =
    (deps: OffloadDeps, live: LiveRuns) =>
    (runId: string): void => {
        const run = live.get(runId);
        if (run !== undefined) {
            run.stop.abort();
            stopRemoteCommand(deps.runnerHub, run.runner, runId);
        }
    };

export const createOffloadRoutes = (deps: OffloadDeps) => {
    const i = implement(offloadContract).$context<OrpcContext>();
    const records: OffloadRecord[] = [];
    const live: LiveRuns = new Map();
    const cancel = cancelOf(deps, live);

    const record = (entry: OffloadRecord): OffloadRecord => {
        records.unshift(entry);
        records.splice(RECORDS_KEPT);
        return entry;
    };

    return {
        target: i.target.handler(async ({ input }) => await offloadTarget(deps, input)),
        run: i.run.handler(async function* ({ input, signal }): AsyncGenerator<OffloadFrame> {
            const { runner, dir, ...command } = input;
            const target = await offloadTarget(deps, { runner });
            const client = deps.runnerHub.client(runner);
            if (!target.ready || client === undefined) {
                yield { kind: "refused", why: target.why ?? `${target.name} cannot take it right now` };
                return;
            }
            const entry = record({
                runId: command.runId,
                runner,
                name: target.name,
                label: command.label,
                command: command.command.length > COMMAND_SHOWN ? `${command.command.slice(0, COMMAND_SHOWN - 1)}…` : command.command,
                startedAt: Date.now(),
            });
            const stop = new AbortController();
            live.set(command.runId, { runner, stop });
            const leave = (): void => cancel(command.runId);
            signal?.addEventListener("abort", leave, { once: true });
            let started = false;
            try {
                const relayed = relayCommand({ hub: deps.runnerHub, logger: deps.logger, runnerId: runner, name: target.name, signal: stop.signal }, client, await sized(deps, command, dir));
                for await (const frame of relayed) {
                    started = true;
                    if (frame.kind === "exit") {
                        Object.assign(entry, {
                            endedAt: Date.now(),
                            code: frame.code,
                            ...opt("failure", frame.failure),
                            ...opt("peakMemoryMb", frame.peakMemoryMb),
                            ...opt("durationMs", frame.durationMs),
                            ...opt("treeDiskMb", frame.treeDiskMb),
                        });
                        remember(deps, { ...command, dir }, frame);
                    }
                    yield frame;
                }
            } catch (error) {
                const why = isMissingProcedure(error)
                    ? `the runner on ${target.name} predates offloading; update it from Devices`
                    : `the link to ${target.name} failed: ${errorMessage(error)}`;
                Object.assign(entry, { endedAt: Date.now(), failure: why });
                deps.logger.warn({ err: error, runner, runId: command.runId }, "offload: run failed");
                // Before anything ran there, the line can still run here; after, the output already came from there.
                yield started ? { kind: "exit", code: 1, failure: why, ran: true, files: {} } : { kind: "refused", why };
            } finally {
                signal?.removeEventListener("abort", leave);
                live.delete(command.runId);
            }
        }),
        cancel: i.cancel.handler(({ input }) => {
            cancel(input.runId);
            return { ok: true } as const;
        }),
        runs: i.runs.handler(() => ({ runs: records.map((entry) => ({ ...entry })) })),
        // Which machine a new session should start on; the caller's own area limit decides whether a runner can take it.
        placement: i.placement.handler(async ({ input, context }) => await fleetAdvice(deps, input, areasOf(context.identity))),
        // Its two halves, for an editor that shares one read of the machines across every draft open at once.
        fleet: i.fleet.handler(async () => await fleetState(deps)),
        fit: i.fit.handler(async ({ input, context }) => ({ ...opt("unfit", await sessionUnfit(deps, input, areasOf(context.identity))) })),
        // The rules the queue applies, less the ones that exempt a line from it (a search, a dev server): those never
        // queue, so they are never heavy work to send anywhere.
        kinds: i.kinds.handler(async () => ({
            // Never an install: it writes this sandbox's own dependencies, and a runner installs into its copy and hands
            // back only a patch, so the tree here would stay uninstalled.
            kinds: (await deps.heavyCommands.read()).rules
                .filter((rule) => rule.exempt !== true && rule.pool !== "install")
                .map(({ id, pattern, scripts }) => ({ id, pattern: pattern ?? scripts?.join(", ") ?? "" })),
        })),
    };
};
