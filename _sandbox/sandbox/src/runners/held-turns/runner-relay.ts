import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { errorMessage } from "@intentic/base/errors";
import { serialLock } from "@intentic/base/async";
import { join } from "node:path";
import { z } from "zod";
import { ORPCError } from "@orpc/client";
import type { Logger } from "pino";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";
import type { RunnerClient, RunnerHub } from "../runner-peer.js";

/* A RUNNER TURN AS THE PARENT RELAYS IT, across however many sockets it takes. The runner runs the turn to its end
   whether or not anyone follows it (remote-turns.ts); this side counts every frame it has, and when the socket under the
   stream dies it waits for the runner to dial back in and reads on from the next frame. A turn used to end "stopped" the
   moment its socket did, while the runner kept working on it unseen (2026-11-04, a two-second network drop on omen). */

// How long a Stop pressed while the runner is out of reach stays owed to it: as long as the runner keeps the turn's frames
// (remote-turns.ts, its retention).
const RUNNER_REATTACH_MS = 24 * 60 * 60 * 1000;

/* A RUNNER NOTHING SAYS IS DOWN IS GIVEN UP ON WITHIN THE HOUR (2026-12-08). A turn used to wait out the runner's whole
   retention, a day, whenever the rule below could not decide: the runner's machine is not a connected device, or it
   stopped answering too (asleep, off its network, or down whole). A spawned child placed there read "running 1h · 0 tool
   calls" to the parent waiting on it, with nothing saying why, for up to that day. Now the turn stops waiting after this
   long with the runner away, as it does sooner when the machine answers, and loses nothing by it: whatever the runner
   still holds of the turn comes home with the conversation's next turn there (collectHeld). Stop ends the wait sooner. */
const RUNNER_GONE_MS = 60 * 60_000;

/* A RUNNER AWAY WHILE ITS MACHINE ANSWERS IS DOWN, NOT ASLEEP (2026-11-24). The longer wait is for a machine that slept
   or lost its network, where the runner carries the turn on unseen. When omen's C: drive filled, Docker Desktop died at
   05:12 with ten turns on its runner, while omen's own agent kept answering every heartbeat; each turn waited, read as
   running by the agents that spawned it, until they stopped it themselves an hour and more later. So once the runner has been away
   this long and its machine still answers, the turn stops following it. Nothing is lost by it: whatever the runner still
   holds of the turn comes home with the conversation's next turn there (collectHeld). */
const RUNNER_DOWN_ON_AWAKE_HOST_MS = 10 * 60_000;
// Past that, how often the wait asks again whether the machine answers: one that wakes with its runner dead is caught too.
const AWAKE_RECHECK_MS = 60_000;

// How often the parent tells the runner how many frames it has: what a parent that restarted mid-turn reads on from.
const ACK_EVERY_MS = 2_000;

/* WHAT THE RUNNER SAYS AFTER `done` IS READ TO ITS END (2026-12-29). Its `landed` frame, the word this sandbox lands the
   work on (runner-dispatch.ts), comes after `done`, while `done` is still being answered here: its branch and files brought
   home, a minute on a busy machine. A socket replaced in that minute took the unread word with it, the turn read as over all
   the same, and a hands-off sandbox landed nothing: the clash its close then only measured sat in Attention for a press.
   How long the end of a turn waits for its runner to come back and say the rest: a new socket takes seconds, and past this
   the branch does not come home either (deliverBranch), so there is nothing to land. */
const RUNNER_TAIL_MS = 120_000;

// Ceiling on asking the runner what it holds; a socket that does not answer within it is treated as gone.
const ASK_MS = 15_000;

// A few in a row is a runner that answers and then drops every stream it is handed: give up rather than spin.
const MAX_EMPTY_REATTACHES = 5;

const LINK_STATUS = "runner-link";

export interface RelayContext {
    readonly hub: Pick<RunnerHub, "client" | "reconnected">;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly runnerId: string;
    readonly conversationId: string;
    readonly signal: AbortSignal | undefined;
    // Where a Stop owed across a disconnect is persisted; absent for offloaded commands, which have their own stop path.
    readonly historyRoot?: string | undefined;
    // Whether the machine the runner runs on answers its heartbeat now (hosts/host-room.ts hostAnswering); absent, the
    // turn waits out RUNNER_GONE_MS with nothing asked.
    readonly hostAnswering?: (() => Promise<boolean>) | undefined;
    // RUNNER_DOWN_ON_AWAKE_HOST_MS unless a test says.
    readonly downAfterMs?: number | undefined;
    // RUNNER_GONE_MS unless a test says.
    readonly giveUpAfterMs?: number | undefined;
    // Told as the link drops, and told `undefined` once the runner is back or the turn stops following it: what a spawned
    // child's roster record keeps, so the parent waiting on it reads why it is quiet (wait-progress.ts).
    readonly onLink?: ((link: RunnerLinkLost | undefined) => void) | undefined;
}

/** A runner's link down under a turn: which runner, when it dropped, and when the turn stops waiting for it at the latest
 *  (sooner if the runner's machine answers while the runner stays away). */
export interface RunnerLinkLost {
    readonly runner: string;
    readonly lostAt: number;
    readonly givesUpAt: number;
}

/** The runner came back and holds the turn no more: it restarted with the turn on it (`restarted`, the turn ran there),
 *  or the turn never reached it (`unsent`, nothing ran). Said by whoever relayed the turn, which may instead send it
 *  there again (runner-dispatch.ts); `why` is what the turn ends on when it does not. */
export interface RunnerLetGo {
    readonly kind: "restarted" | "unsent";
    readonly why: string;
}

// How a relay ended: the turn said `done` (or the runner holds nothing more of it), Stop was pressed, or the turn is
// gone (the runner restarted, is too old to pick it back up, or never came back). `client` is the socket it ended on.
// `letGo` is set, and nothing said yet, when the runner was back and no longer held the turn.
export interface RelayEnd {
    readonly outcome: "done" | "stopped" | "lost";
    readonly client: RunnerClient | undefined;
    readonly letGo?: RunnerLetGo;
}

type PickUp =
    | { readonly kind: "attached"; readonly stream: AsyncIterable<AgentEvent> }
    | { readonly kind: "over" }
    | { readonly kind: "gone"; readonly why: string; readonly letGo?: RunnerLetGo["kind"] }
    | { readonly kind: "unreachable" };

const askOptions = () => ({ signal: AbortSignal.timeout(ASK_MS) });

const status = (text: string | null): AgentEvent => ({ kind: "agent_status", key: LINK_STATUS, text });

const notice = (text: string, level: "info" | "warning" = "info"): AgentEvent => ({ kind: "agent_notice", level, text });

export const lasted = (ms: number): string => {
    const seconds = Math.max(1, Math.round(ms / 1000));
    return seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
};

export const utcClock = (at: number): string => `${new Date(at).toISOString().slice(11, 16)} UTC`;

// Every frame the parent has of the turn, and the runner told so every few seconds.
class RelayCursor {
    sawDone = false;
    private lastAck = 0;

    constructor(
        private readonly conversationId: string,
        public received: number,
    ) {}

    saw(event: AgentEvent, client: RunnerClient): void {
        // A gap marker represents every frame the runner let go, so the next re-attach cannot replay retained frames.
        this.received += event.kind === "agent_notice" ? (event.skipped ?? 1) : 1;
        if (event.kind === "done") {
            this.sawDone = true;
        }
        if (Date.now() - this.lastAck >= ACK_EVERY_MS || this.sawDone) {
            this.ack(client);
        }
    }

    ack(client: RunnerClient | undefined): void {
        this.lastAck = Date.now();
        // an ack is advisory; a runner too old to take one, or a socket mid-drop, costs only the count
        // a restarted parent would read on from.
        void client?.ackTurn({ conversationId: this.conversationId, after: this.received }).catch(() => undefined);
    }
}

// Asks the runner (on `client`) whether it still holds the turn, and opens a stream reading on after `received`.
const pickUp = async (client: RunnerClient, context: RelayContext, received: number): Promise<PickUp> => {
    const { conversationId, signal } = context;
    let held;
    try {
        held = await client.heldTurn({ conversationId }, askOptions());
    } catch (error) {
        return error instanceof ORPCError && error.code === "NOT_FOUND"
            ? {
                  kind: "gone",
                  why: "This runner's build cannot pick a turn back up after a dropped link; update it to match this sandbox. What the turn did there after the drop is not shown here; what it committed comes back with this turn's push.",
              }
            : { kind: "unreachable" };
    }
    if (held.state === "none") {
        return received === 0
            ? { kind: "gone", letGo: "unsent", why: "The turn never reached the runner: the link dropped as it was sent. Send it again." }
            : {
                  kind: "gone",
                  letGo: "restarted",
                  why: "The runner no longer holds this turn: it restarted while the link was down. What the turn did there after the drop is not shown here; what it committed comes back with this turn's push.",
              };
    }
    if (held.state === "finished" && held.events <= received) {
        return { kind: "over" };
    }
    try {
        return { kind: "attached", stream: await client.attachTurn({ conversationId, after: received }, signal === undefined ? {} : { signal }) };
    } catch (error) {
        return error instanceof ORPCError && error.code === "NOT_FOUND"
            ? { kind: "gone", why: "The runner let go of this turn as the link came back." }
            : { kind: "unreachable" };
    }
};

// The runner's next socket, or why none came: the hour ran out or Stop was pressed (`undefined`), or the runner stayed
// away past the line while its machine answered (`down`). Without a machine to ask, one wait to the deadline; with one, to
// the line and then a minute at a time, so one that wakes with its runner dead is caught too.
export const awaitRunner = async (
    context: RelayContext,
    tried: RunnerClient | undefined,
    clock: { readonly downAt: number; readonly deadline: number },
): Promise<RunnerClient | "down" | undefined> => {
    // allow(product-polling): the runner's reconnect is awaited as an event; past the down line its machine is asked once a minute, which pushes nothing.
    for (;;) {
        const now = Date.now();
        const until = context.hostAnswering === undefined ? clock.deadline : Math.min(clock.deadline, now < clock.downAt ? clock.downAt : now + AWAKE_RECHECK_MS);
        const client = await context.hub.reconnected(context.runnerId, tried, until - now, context.signal);
        if (client !== undefined || context.signal?.aborted === true || Date.now() >= clock.deadline) {
            return client;
        }
        if (Date.now() >= clock.downAt && (await context.hostAnswering?.()) === true) {
            return "down";
        }
    }
};

// What a turn whose runner is down says, and logs, as it stops following it.
const runnerDown = (context: RelayContext, lostAt: number): AgentEvent => {
    context.logger.warn(
        { id: context.conversationId, runner: context.runnerId, awayMs: Date.now() - lostAt },
        "runner dispatch: the runner stayed away while its machine answered, so the turn stops following it",
    );
    return {
        kind: "error",
        message:
            `The runner "${context.runnerId}" has not come back for ${lasted(Date.now() - lostAt)} while its machine still answers: ` +
            "the runner's container or the machine's Docker engine is down (a full disk or a crash). Whatever the runner still holds " +
            "of this turn comes back with the next turn sent there once it is up; to carry on now, run the task in this sandbox.",
    };
};

// What a turn whose runner never came back says, and logs, as it stops waiting for it.
const runnerGone = (context: RelayContext, lostAt: number): AgentEvent => {
    context.logger.warn(
        { id: context.conversationId, runner: context.runnerId, awayMs: Date.now() - lostAt },
        "runner dispatch: the runner never came back, so the turn stops waiting for it",
    );
    return {
        kind: "error",
        message:
            `The runner "${context.runnerId}" never came back: it has been out of reach for ${lasted(Date.now() - lostAt)}, so this turn stops waiting for it. ` +
            "Whatever the runner still holds of this turn comes back with the next turn sent there once it is up; to carry on now, run the task in this sandbox.",
    };
};

// The socket under the stream died: wait for the runner (the same socket first, since a stream can die alone), then read
// on. Says so while it waits, and how long the gap was once it is back; `onLink` hears of the gap from start to end.
async function* reattach(
    context: RelayContext,
    previous: RunnerClient,
    received: number,
): AsyncGenerator<AgentEvent, { readonly end: RelayEnd } | { readonly client: RunnerClient; readonly stream: AsyncIterable<AgentEvent> }> {
    const lostAt = Date.now();
    const clock = { downAt: lostAt + (context.downAfterMs ?? RUNNER_DOWN_ON_AWAKE_HOST_MS), deadline: lostAt + (context.giveUpAfterMs ?? RUNNER_GONE_MS) };
    context.onLink?.({ runner: context.runnerId, lostAt, givesUpAt: clock.deadline });
    try {
        yield status(
            `Lost the link to the runner "${context.runnerId}". The turn carries on there; it is picked back up here when the runner reconnects, ` +
                `and this turn stops waiting for it at ${utcClock(clock.deadline)} if it has not. Stop ends the wait.`,
        );
        let candidate: RunnerClient | "down" | undefined = previous;
        let tried: RunnerClient | undefined;
        for (;;) {
            candidate ??= await awaitRunner(context, tried, clock);
            if (candidate === "down") {
                yield status(null);
                yield runnerDown(context, lostAt);
                return { end: { outcome: "lost", client: undefined } };
            }
            if (candidate === undefined) {
                yield status(null);
                if (context.signal?.aborted === true) {
                    return { end: { outcome: "stopped", client: undefined } };
                }
                yield runnerGone(context, lostAt);
                return { end: { outcome: "lost", client: undefined } };
            }
            const attempt = await pickUp(candidate, context, received);
            if (attempt.kind === "unreachable") {
                tried = candidate;
                candidate = undefined;
                continue;
            }
            yield status(null);
            if (attempt.kind === "gone") {
                // A runner back without the turn is the caller's to say, or to send the turn to again.
                if (attempt.letGo !== undefined) {
                    return { end: { outcome: "lost", client: candidate, letGo: { kind: attempt.letGo, why: attempt.why } } };
                }
                yield { kind: "error", message: attempt.why };
                return { end: { outcome: "lost", client: candidate } };
            }
            if (attempt.kind === "over") {
                return { end: { outcome: "done", client: candidate } };
            }
            context.logger.info({ id: context.conversationId, runner: context.runnerId, after: received, awayMs: Date.now() - lostAt }, "runner dispatch: picked the turn back up");
            yield notice(`The link to the runner was down for ${lasted(Date.now() - lostAt)}. The turn carried on there, and everything it did meanwhile is shown above.`);
            return { client: candidate, stream: attempt.stream };
        }
    } finally {
        context.onLink?.(undefined);
    }
}

// A stream that would not open, or died, on an answer of the runner's own (an ORPCError: a refused input, a handler that
// threw) rather than a socket that went: the runner was reached and said no, so there is nothing to pick back up.
type Refused = { readonly refused: ORPCError<string, unknown> };

const opened = async (context: RelayContext, open: () => Promise<AsyncIterable<AgentEvent>>): Promise<AsyncIterable<AgentEvent> | Refused | undefined> => {
    try {
        return await open();
    } catch (error) {
        context.logger.warn({ err: error, id: context.conversationId }, "runner dispatch: the turn's stream would not open");
        return error instanceof ORPCError ? { refused: error } : undefined;
    }
};

const isRefused = (stream: AsyncIterable<AgentEvent> | Refused | undefined): stream is Refused => stream !== undefined && "refused" in stream;

// What a turn the runner refused ends on: its own reason, never "the link dropped" nor a send again.
const refusedTurn = (context: RelayContext, refused: ORPCError<string, unknown>): AgentEvent => {
    context.logger.warn({ id: context.conversationId, runner: context.runnerId, code: refused.code, reason: refused.message }, "runner dispatch: the runner refused the turn");
    return { kind: "error", message: `The runner "${context.runnerId}" refused this turn: ${refused.message}` };
};

// What a relay does with each frame before it goes on: the frames relayed for it (none drops it), once whatever it waits
// on is done (a page or a picture it shows brought home, runner-pages.ts and runner-pictures.ts).
export type RelayFrame = (event: AgentEvent) => readonly AgentEvent[] | Promise<readonly AgentEvent[]>;

// One stream's frames, relayed until it ends or dies; a death is logged, not thrown, since the caller reads on elsewhere.
// Returns what it died of, for a first stream the runner refused before its first frame.
async function* drain(
    context: RelayContext,
    stream: AsyncIterable<AgentEvent> | undefined,
    seen: { readonly cursor: RelayCursor; readonly client: RunnerClient },
    frame: RelayFrame,
): AsyncGenerator<AgentEvent, unknown> {
    try {
        for await (const event of stream ?? []) {
            seen.cursor.saw(event, seen.client);
            yield* await frame(event);
        }
        return undefined;
    } catch (error) {
        context.logger.info({ reason: errorMessage(error), id: context.conversationId }, "runner dispatch: the turn's stream dropped");
        return error;
    }
}

// What a stream that ended leaves the relay to do: finish, or read on (counting streams that brought nothing).
const afterStream = (context: RelayContext, cursor: RelayCursor, client: RunnerClient, empty: number): RelayEnd | "reattach" => {
    if (cursor.sawDone) {
        return { outcome: "done", client };
    }
    if (context.signal?.aborted === true) {
        return { outcome: "stopped", client };
    }
    return empty > MAX_EMPTY_REATTACHES ? { outcome: "lost", client } : "reattach";
};

// The frames after `done` of a turn whose stream died before its end, read on whichever socket the runner has now. Nothing
// is said of the gap: to whoever reads the turn it is over. Answers with the socket it ended on.
async function* readTail(context: RelayContext, cursor: RelayCursor, last: RunnerClient, frame: RelayFrame): AsyncGenerator<AgentEvent, RunnerClient> {
    const deadline = Date.now() + RUNNER_TAIL_MS;
    let client = last;
    // The socket held now first, the very one the stream died on included: a stream can die alone.
    let next = context.hub.client(context.runnerId);
    for (;;) {
        next ??= await context.hub.reconnected(context.runnerId, client, deadline - Date.now(), context.signal);
        if (next === undefined) {
            break;
        }
        client = next;
        next = undefined;
        const attempt = await pickUp(client, context, cursor.received);
        if (attempt.kind === "over") {
            return client;
        }
        if (attempt.kind === "gone") {
            break;
        }
        if (attempt.kind === "attached" && (yield* drain(context, attempt.stream, { cursor, client }, frame)) === undefined) {
            return client;
        }
    }
    if (context.signal?.aborted !== true) {
        context.logger.warn(
            { id: context.conversationId, runner: context.runnerId, after: cursor.received },
            "runner dispatch: what the runner said after the turn's done was not heard, so work it finished waits on its branch",
        );
    }
    return client;
}

/**
 * The turn's frames from `first.open`, then, whenever the stream dies, from wherever the runner reads on, past `done`
 * included. `frame` maps each frame to what is relayed for it (none drops it); every frame counts toward the cursor either way.
 */
export async function* relayTurn(
    context: RelayContext,
    first: { readonly client: RunnerClient; readonly open: (client: RunnerClient) => Promise<AsyncIterable<AgentEvent>>; readonly received?: number },
    frame: RelayFrame = (event) => [event],
): AsyncGenerator<AgentEvent, RelayEnd> {
    const cursor = new RelayCursor(context.conversationId, first.received ?? 0);
    let client = first.client;
    const firstOpened = await opened(context, () => first.open(client));
    if (isRefused(firstOpened)) {
        yield refusedTurn(context, firstOpened.refused);
        return { outcome: "lost", client };
    }
    let stream: AsyncIterable<AgentEvent> | undefined = firstOpened;
    let firstStream = true;
    let empty = 0;
    for (;;) {
        const before = cursor.received;
        const died = yield* drain(context, stream, { cursor, client }, frame);
        // The runner's own answer before the turn's first frame: refused, as when it would not open at all.
        if (firstStream && cursor.received === 0 && died instanceof ORPCError) {
            yield refusedTurn(context, died);
            return { outcome: "lost", client };
        }
        firstStream = false;
        empty = cursor.received === before ? empty + 1 : 0;
        const next = afterStream(context, cursor, client, empty);
        if (next !== "reattach") {
            if (next.outcome === "lost") {
                yield { kind: "error", message: `The runner "${context.runnerId}" keeps dropping this turn's stream as soon as it is opened, so this turn stops following it.` };
            }
            if (next.outcome === "done" && died !== undefined && context.signal?.aborted !== true) {
                return { outcome: "done", client: yield* readTail(context, cursor, client, frame) };
            }
            return next;
        }
        const back = yield* reattach(context, client, cursor.received);
        if ("end" in back) {
            return back.end;
        }
        client = back.client;
        stream = back.stream;
    }
}

/* COLLECTING A TURN THE PARENT LOST: one the runner still holds for the conversation when the next turn is dispatched,
   because the parent restarted, gave up waiting, or was stopped while the runner was out of reach. Its frames are relayed
   into the new turn ahead of the new message, from the count the parent last acknowledged, so what the agent did there
   is shown and its branch comes back before the checkout is touched (runner-dispatch.ts). */

// The frames that are the earlier turn's work, which earn the notice saying whose they are.
const WORK = new Set<AgentEvent["kind"]>(["delta", "thinking", "tool_call", "terminal", "subagent", "todos"]);

const collectedNote = (live: boolean): string =>
    live
        ? "The runner is still running this conversation's previous turn, which carried on there after this sandbox lost track of it. It is followed to its end here, then your message runs."
        : "This conversation's previous turn carried on on the runner after this sandbox lost track of it. What it did there:";

// An earlier turn's end is not this turn's end, nor its failure this turn's: only its work crosses over.
const collectedFrames = (live: boolean): ((event: AgentEvent) => readonly AgentEvent[]) => {
    let announced = false;
    return (event) => {
        if (event.kind === "done" || event.kind === "init" || event.kind === "error") {
            return [];
        }
        if (announced || !WORK.has(event.kind)) {
            return [event];
        }
        announced = true;
        return [notice(collectedNote(live)), event];
    };
};

const withCollected =
    (first: RelayFrame, then: (event: AgentEvent) => readonly AgentEvent[]) =>
    async (event: AgentEvent): Promise<readonly AgentEvent[]> =>
        (await first(event)).flatMap(then);

/**
 * Relays what the runner still holds of an earlier turn on this conversation. `collected` says whether there was one,
 * which the caller then delivers (push and mirror) before pulling; `end` is how its relay ended, when it ran one.
 */
export async function* collectHeld(
    context: RelayContext,
    client: RunnerClient,
    // What every frame passes through first, as the dispatch's own relay does (the cards it notes).
    relayed: RelayFrame,
): AsyncGenerator<AgentEvent, { readonly collected: boolean; readonly end?: RelayEnd }> {
    const { conversationId, signal } = context;
    let held;
    try {
        held = await client.heldTurn({ conversationId }, askOptions());
    } catch {
        // a runner too old to say holds nothing it could hand over; its pull guards a live turn itself.
        return { collected: false };
    }
    if (held.state === "none") {
        return { collected: false };
    }
    if (held.state === "finished" && held.events <= held.acked) {
        return { collected: true };
    }
    context.logger.info({ id: conversationId, runner: context.runnerId, state: held.state, after: held.acked, events: held.events }, "runner dispatch: collecting a turn the runner still holds");
    const end = yield* relayTurn(
        context,
        { client, open: (current) => current.attachTurn({ conversationId, after: held.acked }, signal === undefined ? {} : { signal }), received: held.acked },
        withCollected(relayed, collectedFrames(held.state === "live")),
    );
    if (end.letGo !== undefined) {
        yield { kind: "error", message: end.letGo.why };
    }
    return { collected: true, end };
}

/* STOP, WHEREVER THE RUNNER IS. Pressed while the runner is out of reach, it is owed to it: delivered when the runner
   dials back in, or by the next dispatch on the conversation, whichever comes first. */

const owedStops = new Map<string, Map<string, string>>();
// The roots whose stored stops are in `owedStops` already: one recorded before that is added to them, never in their place.
const readRoots = new Set<string>();
const stopStoreLock = serialLock();
// The stops still owed, by conversation (or `command:` and an offloaded run), each with the runner it is owed to.
export const runnerStopsDocument = defineDocument({
    root: "history",
    path: "runner-stops.json",
    // About turns on this sandbox's own runners, which a moved sandbox pairs anew.
    portability: "derived",
    schema: z.record(z.string(), z.string()),
});
const stopFile = (historyRoot: string) => openDocument(runnerStopsDocument, join(historyRoot, runnerStopsDocument.path), { fallback: () => ({}) });
export const RUNNER_COMMAND_STOP_PREFIX = "command:";

// A test can isolate the process-local cache without sharing another root's persisted records.
export const resetDeferredStopsForTest = (): void => {
    owedStops.clear();
    readRoots.clear();
};

const loadStops = async (historyRoot: string): Promise<Map<string, string>> => {
    const existing = owedStops.get(historyRoot);
    if (existing !== undefined && readRoots.has(historyRoot)) {
        return existing;
    }
    const stored = await stopFile(historyRoot).read();
    // Merge after the document read: a stop owed while it was in flight is added to, never replaced by, the file's contents.
    const owed = owedStops.get(historyRoot) ?? new Map<string, string>();
    for (const [key, runnerId] of Object.entries(stored)) {
        if (!owed.has(key)) {
            owed.set(key, runnerId);
        }
    }
    owedStops.set(historyRoot, owed);
    readRoots.add(historyRoot);
    return owed;
};

export const readStopStore = (historyRoot: string): Promise<Map<string, string>> => stopStoreLock(() => loadStops(historyRoot));

export const writeStopStore = async (historyRoot: string): Promise<void> =>
    stopStoreLock(async () => {
        const stored = await loadStops(historyRoot);
        await stopFile(historyRoot).update(() => Object.fromEntries(stored));
    });

const payTo = async (client: RunnerClient, runnerId: string, conversationId: string, historyRoot: string | undefined): Promise<void> => {
    try {
        await client.interrupt({ conversationId });
    } catch {
        // Still owed: the next reconnect or dispatch tries again, never deleted before the runner acknowledged it.
        return;
    }
    owedStops.get(historyRoot ?? "")?.delete(conversationId);
    if (historyRoot !== undefined) {
        await writeStopStore(historyRoot).catch(() => undefined);
    }
};

const oweStop = (context: Pick<RelayContext, "hub" | "runnerId" | "conversationId" | "historyRoot">, previous: RunnerClient | undefined): void => {
    const { hub, runnerId, conversationId, historyRoot } = context;
    const root = historyRoot ?? "";
    const stored = owedStops.get(root) ?? new Map<string, string>();
    stored.set(conversationId, runnerId);
    owedStops.set(root, stored);
    if (historyRoot !== undefined) {
        void writeStopStore(historyRoot).catch(() => undefined);
    }
    void hub.reconnected(runnerId, previous, RUNNER_REATTACH_MS).then((back) => {
        if (back !== undefined && owedStops.get(root)?.get(conversationId) === runnerId) {
            void payTo(back, runnerId, conversationId, historyRoot);
        }
    });
};

// The person's Stop, reaching through to the runner now or as soon as it can be reached.
export const stopRemoteTurn = (context: Pick<RelayContext, "hub" | "runnerId" | "conversationId" | "historyRoot">): void => {
    const live = context.hub.client(context.runnerId);
    if (live === undefined) {
        oweStop(context, undefined);
        return;
    }
    void live.interrupt({ conversationId: context.conversationId }).catch(() => oweStop(context, live));
};

// A stop still owed to this conversation's turn on this runner, delivered before anything else runs there.
export const payOwedStop = async (context: Pick<RelayContext, "runnerId" | "conversationId" | "historyRoot">, client: RunnerClient): Promise<void> => {
    if (context.historyRoot !== undefined) {
        await readStopStore(context.historyRoot);
    }
    if (owedStops.get(context.historyRoot ?? "")?.get(context.conversationId) === context.runnerId) {
        await payTo(client, context.runnerId, context.conversationId, context.historyRoot);
    }
};

/** Lets go of a stop still owed to a conversation whose next turn is about to be sent: it was for the turn before, and
 *  delivered later (this sandbox restarting) it would stop the new one. A stop pressed for the new one is kept. */
export const supersedeOwedStop = async ({ conversationId, historyRoot, signal }: Pick<RelayContext, "conversationId" | "historyRoot" | "signal">): Promise<void> => {
    if (signal?.aborted === true || owedStops.get(historyRoot ?? "")?.delete(conversationId) !== true || historyRoot === undefined) {
        return;
    }
    await writeStopStore(historyRoot).catch(() => undefined);
};

/** Replays stops owed when this daemon stopped, once each runner dials back in. */
export const resumeDeferredStops = async (services: { readonly config: { readonly historyRoot: string }; readonly runnerHub: Pick<RunnerHub, "reconnected"> }): Promise<void> => {
    if (services.config.historyRoot === "") {
        return;
    }
    const root = services.config.historyRoot;
    const stored = await readStopStore(root);
    await Promise.all(
        [...stored].map(async ([conversationId, runnerId]) => {
            const client = await services.runnerHub.reconnected(runnerId, undefined, RUNNER_REATTACH_MS);
            if (client === undefined || owedStops.get(root)?.get(conversationId) !== runnerId) {
                return;
            }
            if (conversationId.startsWith(RUNNER_COMMAND_STOP_PREFIX)) {
                try {
                    await client.cancelCommand({ runId: conversationId.slice(RUNNER_COMMAND_STOP_PREFIX.length) });
                } catch (error) {
                    // A missing procedure/run can never accept this stop, so it is not owed at every later boot. A dropped
                    // link or any other refusal stays durable and retries.
                    if (!(error instanceof ORPCError && error.code === "NOT_FOUND")) {
                        return;
                    }
                }
                owedStops.get(root)?.delete(conversationId);
                await writeStopStore(root).catch(() => undefined);
                return;
            }
            await payTo(client, runnerId, conversationId, root);
        }),
    );
};
