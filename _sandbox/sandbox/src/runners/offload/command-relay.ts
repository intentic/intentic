import { errorMessage } from "@intentic/base/errors";
import type { RunnerCommand, RunnerCommandFrame } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { OffloadFrame } from "@intentic/sandbox-contract/schemas/offload";
import { ORPCError } from "@orpc/client";
import type { Logger } from "pino";
import { awaitRunner, lasted, type RelayContext, utcClock } from "../held-turns/runner-relay.js";
import type { RunnerAnnounced, RunnerClient, RunnerHub } from "../runner-peer.js";
import { COMMAND_UNFOLLOWED_MS } from "./held-commands.js";

/* AN OFFLOADED RUN AS THE PARENT RELAYS IT, across however many sockets it takes (2026-12-15). On a runner whose hello
   names `held-commands` a run outlives its socket (held-commands.ts). This side counts every frame it has, and when the
   socket under the stream dies it waits for the runner to dial back in (the turn relay's own wait, held-turns/
   runner-relay.ts awaitRunner), reads on from the next frame, and says the gap: the command's caller sees one run, its
   output once, its outputs whole and its real exit code. Only a runner that came back without the run (it restarted) or
   never came back ends the run here, with an exit saying which. A runner whose build cannot hold a run still ends it at
   the drop, as every run ended before (offload.routes.ts says how). */

// How long a run waits for its runner to come back. Most drops are back within seconds (omen-runner's 55 in 8 days, most
// within 2 to 40 s), and the command's caller is blocked meanwhile. Inside the runner's own patience with a run nobody
// follows (COMMAND_UNFOLLOWED_MS), so a runner back in time always still holds it.
const RUNNER_COMMAND_GONE_MS = 10 * 60_000;

// Ceiling on the runner answering a re-attach; a socket that does not answer within it is treated as gone.
const ASK_MS = 15_000;

// A few in a row is a runner that answers and then drops every stream it is handed: give up rather than spin.
const MAX_EMPTY_REATTACHES = 5;

// A run stopped while its runner was away ends as one stopped there does (128 + SIGTERM).
const STOPPED_CODE = 143;

/** Whether a runner's build keeps a run past its socket and serves it again (RUNNER_CAPABILITIES `held-commands`). */
const holdsCommands = (announced: RunnerAnnounced | undefined): boolean => announced?.capabilities?.includes("held-commands") === true;

export interface CommandRelayContext {
    readonly hub: Pick<RunnerHub, "client" | "reconnected" | "state">;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly runnerId: string;
    // The machine's name, as every sentence to the caller says it.
    readonly name: string;
    // The caller's stop: ends a wait for the runner at once. The stop itself reaches the runner by stopRemoteCommand.
    readonly signal: AbortSignal | undefined;
    // RUNNER_COMMAND_GONE_MS unless a test says.
    readonly giveUpAfterMs?: number | undefined;
}

type Reattached = { readonly end: OffloadFrame } | { readonly client: RunnerClient; readonly stream: AsyncIterable<RunnerCommandFrame> };

const status = (text: string): OffloadFrame => ({ kind: "status", text });

// How a run the runner no longer gives ends: sent back to run here when none of it came (`refused`), else an exit.
const ending = (context: CommandRelayContext, runId: string, received: number, why: string, code = 1): OffloadFrame => {
    context.logger.warn({ runner: context.runnerId, runId, received, why }, "offload: the run was lost with its link");
    return received === 0 ? { kind: "refused", why } : { kind: "exit", code, ran: true, files: {}, failure: why };
};

// The runner's frames of the run after the first `after`, or why not: it holds no such run (`gone`), or the socket did not
// answer (`unreachable`). The ask's deadline never aborts a stream that opened.
const attachOn = async (client: RunnerClient, runId: string, after: number): Promise<AsyncIterable<RunnerCommandFrame> | "gone" | "unreachable"> => {
    const asked = new AbortController();
    const timer = setTimeout(() => asked.abort(new Error(`no answer within ${String(ASK_MS)}ms`)), ASK_MS);
    try {
        return await client.attachCommand({ runId, after }, { signal: asked.signal });
    } catch (error) {
        return error instanceof ORPCError && error.code === "NOT_FOUND" ? "gone" : "unreachable";
    } finally {
        clearTimeout(timer);
    }
};

// The socket under the stream died: wait for the runner (the same socket first, since a stream can die alone), then read
// on from frame `received`. Says so while it waits, and how long the gap was once it is back.
async function* reattach(context: CommandRelayContext, previous: RunnerClient, runId: string, received: number): AsyncGenerator<OffloadFrame, Reattached> {
    const { name } = context;
    const lostAt = Date.now();
    const deadline = lostAt + (context.giveUpAfterMs ?? RUNNER_COMMAND_GONE_MS);
    const waiting: RelayContext = { hub: context.hub, logger: context.logger, runnerId: context.runnerId, conversationId: runId, signal: context.signal };
    yield status(`lost the link to ${name}; the command carries on there and is picked back up here when its runner reconnects (this run stops waiting at ${utcClock(deadline)} if it has not)`);
    let candidate: RunnerClient | "down" | undefined = previous;
    let tried: RunnerClient | undefined;
    for (;;) {
        candidate ??= await awaitRunner(waiting, tried, { downAt: deadline, deadline });
        if (candidate === undefined || candidate === "down") {
            return context.signal?.aborted === true
                ? { end: ending(context, runId, received, `stopped while the link to ${name} was down; the stop reaches its runner when it reconnects`, STOPPED_CODE) }
                : {
                      end: ending(
                          context,
                          runId,
                          received,
                          `the link to ${name} dropped and its runner has not come back in ${lasted(Date.now() - lostAt)}, so this run stops waiting for it; the runner stops the command itself once nobody follows it`,
                      ),
                  };
        }
        // A build changes only with a restart, which loses every run it held.
        const attempt = holdsCommands(context.hub.state(context.runnerId).announced) ? await attachOn(candidate, runId, received) : "gone";
        if (attempt === "unreachable") {
            tried = candidate;
            candidate = undefined;
            continue;
        }
        if (attempt === "gone") {
            return {
                end: ending(
                    context,
                    runId,
                    received,
                    received === 0
                        ? `the command never reached ${name}: the link dropped as it was sent`
                        : `${name}'s runner restarted while the link was down and no longer holds this run: the command was cut short there, and what it did after the drop does not come back`,
                ),
            };
        }
        context.logger.info({ runner: context.runnerId, runId, after: received, awayMs: Date.now() - lostAt }, "offload: picked the run back up");
        yield status(`the link to ${name} was down for ${lasted(Date.now() - lostAt)}; the command carried on there, and its output from then on follows`);
        return { client: candidate, stream: attempt };
    }
}

/**
 * The run's frames from `client`, as the runner sends them, then, whenever the stream dies short of the exit, from
 * wherever the runner reads on; a run the runner no longer gives ends in an exit (or a refusal, before any of it came)
 * saying why. On a runner without `held-commands` the stream is the run: its failure is thrown, as before.
 */
export async function* relayCommand(context: CommandRelayContext, client: RunnerClient, command: RunnerCommand): AsyncGenerator<OffloadFrame> {
    if (!holdsCommands(context.hub.state(context.runnerId).announced)) {
        yield* await client.runCommand(command);
        return;
    }
    const { runId } = command;
    let current = client;
    let stream: AsyncIterable<RunnerCommandFrame> | undefined;
    try {
        stream = await current.runCommand({ ...command, reattach: true });
    } catch (error) {
        // An answer is the runner's own (it predates offloading, or refused the line); only a dead socket is read on from.
        if (error instanceof ORPCError) {
            throw error;
        }
        context.logger.info({ reason: errorMessage(error), runner: context.runnerId, runId }, "offload: the run's stream would not open");
    }
    let received = 0;
    let empty = 0;
    for (;;) {
        const before = received;
        try {
            for await (const frame of stream ?? []) {
                received += 1;
                yield frame;
                if (frame.kind === "exit") {
                    // allow(silent-catch): an ack only gives the run's tree back sooner; the runner lets a run nobody follows go by itself
                    void current.ackCommand({ runId }).catch(() => undefined);
                    return;
                }
            }
        } catch (error) {
            context.logger.info({ reason: errorMessage(error), runner: context.runnerId, runId, received }, "offload: the run's stream dropped");
        }
        empty = received === before ? empty + 1 : 0;
        if (empty > MAX_EMPTY_REATTACHES) {
            yield ending(context, runId, received, `${context.name}'s runner keeps dropping this run's stream as soon as it is opened, so this run stops following it`);
            return;
        }
        const back = yield* reattach(context, current, runId, received);
        if ("end" in back) {
            yield back.end;
            return;
        }
        current = back.client;
        stream = back.stream;
    }
}

/** The caller's stop, reaching the runner now, or as soon as it is back while it would still hold the run. */
export const stopRemoteCommand = (hub: Pick<RunnerHub, "client" | "reconnected">, runnerId: string, runId: string): void => {
    const owe = (previous: RunnerClient | undefined): void =>
        void hub
            .reconnected(runnerId, previous, COMMAND_UNFOLLOWED_MS)
            .then((back) => back?.cancelCommand({ runId }))
            // allow(silent-catch): a stop that cannot be delivered meets a run the runner stops by itself once nobody follows it
            .catch(() => undefined);
    const live = hub.client(runnerId);
    if (live === undefined) {
        owe(undefined);
        return;
    }
    void live.cancelCommand({ runId }).catch(() => owe(live));
};
