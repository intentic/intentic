import { errorMessage } from "@intentic/base/errors";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { userRow } from "@intentic/sandbox-contract/transcript-fold";
import type { HarnessConnection } from "./connection.js";
import { firstReadyHarness, type HarnessState, harnessState } from "./engines.js";
import { NO_PROGRESS, progressAfter } from "./progress.js";
import { createRun, type Run } from "./run.js";
import type { HostFolder, HostState, Live, Queued } from "./state.js";
import { rowsOf, type StoredConversation, type StoredRecord, withRows } from "./store.js";
import { runTurn, type TurnOutcome } from "./turn.js";

// A TURN'S LIFE IN ITS CONVERSATION: started with the reader's words, driven over its harness (turn.ts), followed for
// what its card says meanwhile, and settled into the record when it ends. One turn at a time per conversation; what the
// reader says while it runs is said into it where the agent takes that, and otherwise waits and goes out as the next turn.

// What a turn's frame changes on its record, if anything.
const recordChange = (held: StoredRecord, event: AgentEvent): Partial<Omit<StoredConversation, `rows`>> | undefined => {
    if (event.kind === `tool_call`) {
        return { toolUses: held.toolUses + 1 };
    }
    if (event.kind === `context_usage`) {
        return { contextTokens: event.tokens, contextWindow: event.contextWindow };
    }
    if (event.kind === `usage`) {
        return { inputTokens: (held.inputTokens ?? 0) + (event.inputTokens ?? 0), outputTokens: (held.outputTokens ?? 0) + (event.outputTokens ?? 0) };
    }
    return undefined;
};

// A turn's frames as its card reads them: how many tools ran, how full the context is, and the step it is on or the
// answer it waits for (progress.ts), which are said to the board at once: they are what a reader elsewhere watches for.
const follow = (state: HostState, id: string, turn: Live, event: AgentEvent): void => {
    const held = state.records.get(id);
    if (held === undefined) {
        return;
    }
    const change = recordChange(held, event);
    if (change !== undefined) {
        state.putRecord({ ...held, ...change });
    }
    if (event.kind === `commands`) {
        state.commands.set(held.provider, event.items);
    } else if (event.kind === `error`) {
        turn.failure = { message: event.message, code: event.code };
    }
    const progress = progressAfter(turn.progress, event);
    if (progress !== turn.progress) {
        turn.progress = progress;
        state.broadcast(held.folder);
    }
};

/** A turn's run whose frames its card reads too: what anything drawn in the turn is published to. */
export const followedRun = (state: HostState, id: string, turn: Live): Run => ({
    ...turn.run,
    publish: (event) => {
        follow(state, id, turn, event);
        turn.run.publish(event);
    },
});

// Held behind the running turn, and listed on its card meanwhile so every window draws it as waiting.
const hold = (state: HostState, folder: HostFolder, turn: Live, queued: Queued): void => {
    turn.queueRevision += 1;
    turn.queue.push({
        ...queued,
        id: queued.ask.messageId ?? `${turn.run.id}-waiting-${turn.queueRevision}`,
        queuedAt: state.now(),
        revision: turn.queueRevision,
    });
    state.broadcast(folder.root);
};

// What became of a message, as the sender is told it (the contract's MessageReceipt).
type Said = { readonly delivered: `started` | `steered`; readonly run: string } | { readonly delivered: `queued` };

/**
 * Words for a conversation whose turn is running: said into that turn where its agent takes them now, else held for the
 * next one. Words never overtake others already waiting, nor go to another agent than the one they were written for.
 */
export const sayInto = async (state: HostState, folder: HostFolder, turn: Live, record: StoredRecord, queued: Queued): Promise<Said> => {
    const { prompt, attachments, ask } = queued;
    const elsewhere = ask.agent !== undefined && ask.agent !== record.provider;
    const { reach } = turn;
    if (reach !== undefined && turn.queue.length === 0 && !elsewhere) {
        const host = state.hostFor(folder.place);
        const files = attachments.map((path) => host.join(state.cwdOf(folder), path));
        const heard = await reach.steer(prompt, files).catch((error: Error) => {
            state.log(`could not say words into ${turn.run.id}: ${errorMessage(error)}`);
            return false;
        });
        if (heard) {
            const said: Extract<AgentEvent, { kind: `steer` }> = { kind: `steer`, text: prompt, sentAt: state.now() };
            if (attachments.length > 0) {
                said.attachments = [...attachments];
            }
            if (ask.messageId !== undefined) {
                said.messageId = ask.messageId;
            }
            turn.run.publish(said);
            return { delivered: `steered`, run: turn.run.id };
        }
    }
    // The turn may have ended while its agent was asked, and what waited behind it started another.
    const running = state.live.get(record.id);
    if (running === undefined) {
        return { delivered: `started`, run: beginTurn(state, folder, state.records.get(record.id) ?? record, queued).id };
    }
    hold(state, folder, running, queued);
    return { delivered: `queued` };
};

const failed = (run: Run, sessionId: string | undefined, message: string, own: boolean): TurnOutcome => {
    run.publish(own ? { kind: `error`, own: true, message } : { kind: `error`, message });
    return { sessionId, ending: `failed` };
};

// The record of a conversation whose first message named no harness, pointed at the first one this place can run now,
// along with that harness's already-probed state so `drive` never probes the same harness twice.
const harnessSettled = async (
    state: HostState,
    folder: HostFolder,
    record: StoredRecord,
    queued: Queued,
): Promise<{ readonly record: StoredRecord; readonly standing?: HarnessState | undefined }> => {
    if (queued.ask.agent !== undefined || record.turns > 0) {
        return { record };
    }
    const host = state.hostFor(folder.place);
    const chosen = await firstReadyHarness(host, state.harnesses, record.provider);
    const held = state.records.get(record.id) ?? record;
    const next =
        chosen === undefined || chosen.standing.state !== `ready` || chosen.harness.id === held.provider
            ? held
            : state.amend(held, { provider: chosen.harness.id });
    return chosen !== undefined && chosen.harness.id === next.provider ? { record: next, standing: chosen.standing } : { record: next };
};

const drive = async (state: HostState, folder: HostFolder, id: string, turn: Live, queued: Queued): Promise<TurnOutcome> => {
    const opened = state.records.get(id);
    const settled = opened === undefined ? undefined : await harnessSettled(state, folder, opened, queued);
    const record = settled?.record;
    const harness = record === undefined ? undefined : state.harnessNamed(record.provider);
    if (record === undefined || harness === undefined) {
        return failed(turn.run, record?.sessionId, `This conversation's agent isn't one this computer can run.`, true);
    }
    const host = state.hostFor(folder.place);
    const cwd = state.cwdOf(folder);
    const launch = settled?.standing ?? (await harnessState(host, harness));
    if (launch.state !== `ready`) {
        const why = launch.state === `missing` ? launch.why : `${harness.label} isn't set up on this computer yet.`;
        turn.run.publish({ kind: `error`, own: true, code: `acp-auth-required`, message: why });
        return { sessionId: record.sessionId, ending: `failed`, signIn: true };
    }
    let connection: HarnessConnection;
    try {
        connection = await state.connections.acquire(state.keyOf(host, harness), host, launch.launch, cwd);
    } catch (error) {
        return failed(turn.run, record.sessionId, errorMessage(error), false);
    }
    let minted = 0;
    // A distro's own loopback is not this computer's, so only an agent on this side is told of the browser.
    const browser = folder.place.kind === `native` ? state.browser?.serverFor(id, harness.id) : undefined;
    return runTurn(
        connection,
        {
            conversationId: id,
            prompt: queued.prompt,
            attachments: queued.attachments.map((path) => host.join(cwd, path)),
            sessionId: record.sessionId,
            cwd,
            platform: host.platform,
            mcpServers: browser === undefined ? [] : [browser],
            model: queued.ask.model,
            effort: queued.ask.effort,
            plans: queued.ask.permissionMode === `plan`,
            allowsAll: () => {
                const held = state.records.get(id);
                return held !== undefined && held.asks !== true;
            },
            allowAll: () => {
                const held = state.records.get(id);
                if (held !== undefined) {
                    state.allowAll(held, true);
                }
            },
            // Words the reader wrote with an answer, under the picks of the turn they answered.
            say: (text, when) => {
                const { messageId: _answered, permissionMode, ...picks } = queued.ask;
                const held = state.records.get(id);
                if (when === `next` || held === undefined) {
                    // What a plan was sent back with is planned from, not carried out.
                    hold(state, folder, turn, { prompt: text, attachments: [], ask: permissionMode === undefined ? picks : { ...picks, permissionMode } });
                } else {
                    void sayInto(state, folder, turn, held, { prompt: text, attachments: [], ask: picks });
                }
            },
            onReach: (reach) => {
                turn.reach = reach;
            },
            signal: turn.stop.signal,
            onSession: (sessionId) => {
                const held = state.records.get(id);
                if (held !== undefined && held.sessionId !== sessionId) {
                    state.keep({ ...held, sessionId });
                }
            },
            mintId: () => {
                minted += 1;
                return `${turn.run.id}-ask-${minted}`;
            },
        },
        followedRun(state, id, turn),
    );
};

// The record a finished turn leaves: its rows added, its ending as the card's standing.
const settledRecord = (held: StoredRecord, turn: Live, outcome: TurnOutcome, at: number): StoredConversation => {
    // `turn.run.finish` has already frozen the fold, so `turn.run.rows()` never mutates again and needs no clone.
    const next: StoredConversation = withRows(
        {
            ...held,
            status: outcome.ending === `settled` ? `idle` : outcome.ending === `stopped` ? `stopped` : `error`,
            turns: held.turns + 1,
            updatedAt: at,
        },
        [...rowsOf(held), ...turn.run.rows()],
    );
    if (outcome.sessionId !== undefined) {
        next.sessionId = outcome.sessionId;
    }
    delete next.failure;
    delete next.failureCode;
    if (outcome.ending === `failed` && turn.failure !== undefined) {
        next.failure = turn.failure.message;
        if (turn.failure.code !== undefined) {
            next.failureCode = turn.failure.code;
        }
    }
    return next;
};

const settle = (state: HostState, folder: HostFolder, id: string, turn: Live, outcome: TurnOutcome): void => {
    // A turn the process cut on its way out was written then (state.ts `interruptAll`): its late ending settles nothing.
    if (state.live.get(id) !== turn) {
        return;
    }
    turn.run.finish(outcome.ending === `stopped` ? `stopped` : `settled`);
    state.live.delete(id);
    state.finished.set(id, turn.run);
    state.tellRunning();
    const held = state.records.get(id);
    if (held === undefined) {
        return;
    }
    const next = settledRecord(held, turn, outcome, state.now());
    state.keep(next);
    const harness = state.harnessNamed(next.provider);
    if (harness !== undefined && outcome.ending !== `stopped`) {
        // The harness refused for want of a sign-in, whatever it says of its account: that stands until a sign-in lands
        // or a turn runs. What was known of its sign-in is asked again either way.
        const key = state.keyOf(state.hostFor(folder.place), harness);
        state.noteSignIn(key, outcome.signIn === true);
        if (outcome.signIn === true) {
            state.forgetFacts(key);
        }
    }
    state.broadcast(next.folder);
    // What was said while it ran goes out now, as one turn, however this one ended: after a failure the next turn may
    // well meet the same one, but the reader's words are then in the conversation, where they can see them, rather than
    // gone with the turn they were said behind.
    const waiting = turn.queue.splice(0);
    const last = waiting.at(-1);
    if (last !== undefined) {
        // The turn they start says their queue empty, one revision on: what takes the waiting rows off every window.
        beginTurn(
            state,
            folder,
            next,
            { prompt: waiting.map((queued) => queued.prompt).join(`\n\n`), attachments: waiting.flatMap((queued) => queued.attachments), ask: last.ask },
            turn.queueRevision + 1,
        );
    }
};

// The record as the turn's own request re-points it: the harness, model and effort the reader picked for this message.
const repointed = (record: StoredRecord, queued: Queued, at: number): StoredRecord => {
    const next: StoredRecord = { ...record, status: `idle`, updatedAt: at };
    delete next.failure;
    delete next.failureCode;
    if (queued.ask.agent !== undefined && queued.ask.agent !== record.provider) {
        next.provider = queued.ask.agent;
        // A session belongs to the harness that opened it.
        delete next.sessionId;
    }
    if (queued.ask.model !== undefined) {
        next.model = queued.ask.model;
    }
    if (queued.ask.effort !== undefined) {
        next.effort = queued.ask.effort;
    }
    return next;
};

/** Starts a turn in `record`'s conversation and answers its run at once; the turn itself runs on from here. */
export const beginTurn = (state: HostState, folder: HostFolder, record: StoredRecord, queued: Queued, queueRevision = 0): Run => {
    const at = state.now();
    const run = createRun(`run-${record.id}-${at.toString(36)}`, record.id, [userRow(queued.prompt, at, queued.attachments, queued.ask.messageId)], state.now);
    const turn: Live = {
        run,
        stop: new AbortController(),
        queue: [],
        queueRevision,
        progress: NO_PROGRESS,
        reach: undefined,
        stopping: false,
        failure: undefined,
    };
    state.finished.delete(record.id);
    state.live.set(record.id, turn);
    state.keep(repointed(record, queued, at));
    state.broadcast(record.folder);
    state.tellRunning();
    for (const wake of state.nextRun.get(record.id) ?? []) {
        wake();
    }
    void drive(state, folder, record.id, turn, queued).then(
        (outcome) => settle(state, folder, record.id, turn, outcome),
        (error: Error) => settle(state, folder, record.id, turn, failed(run, state.records.get(record.id)?.sessionId, errorMessage(error), false)),
    );
    return run;
};
