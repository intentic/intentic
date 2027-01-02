import { errorMessage } from "@intentic/base/errors";
import { newConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentNext } from "@intentic/sandbox-contract/schemas/agent-next";
import type { Backlog, BacklogItem, BacklogItemAdd, BacklogItemState, BacklogPace, BacklogSummary, BatchSession } from "@intentic/sandbox-contract/schemas/backlogs";
import type { Zone } from "@intentic/sandbox-contract/time/zone";
import type { Logger } from "pino";
import { opt } from "../opt.js";
import { type DueAt, nudgedPass } from "../workload/nudged-pass.js";
import { batchBrief } from "./backlog-brief.js";
import { answered, type BatchEnd, ended, goesOn, inLine, isSettled, nextStep, paced, settledItems, type Settling, type Step, summaryOf, taken, withItems } from "./backlog-rules.js";
import type { BacklogLedger, BacklogsStore } from "./backlogs-store.js";

/* THE BACKLOGS' PUMP: which list takes a batch now, one at a time each, and what its ledger says once that batch is over.
   A batch is one turn of the backlog's own chat, begun with a fresh session: the list is the memory, so the hundredth
   batch reads as clearly as the first and costs as much. */

// Batches one chat holds before the next opens its own, so no transcript grows without end.
const CHAT_BATCHES = 50;
// Times a batch comes back after the daemon died under it, as loops do.
const RESUMES = 2;

export interface BatchTurn {
    readonly backlog: Pick<Backlog, "id" | "title" | "actsAs">;
    readonly conversationId: string;
    readonly prompt: string;
    // Aborted once its pace goes off, so a turn waiting for its allowance is let go rather than run later.
    readonly signal: AbortSignal;
    // Whether another batch follows this one at once.
    readonly goesOn: () => boolean;
}

export interface BacklogsDeps {
    readonly store: BacklogsStore;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly zone: () => Promise<Zone>;
    // Runs one batch's turn to its end, its work landed.
    readonly run: (turn: BatchTurn) => Promise<BatchEnd>;
    // Whether a turn is running in the chat, a person's among them: a batch waits for it.
    readonly busy: (conversationId: string) => boolean;
    // Whether the chat still takes a batch: not filed away or deleted.
    readonly open: (conversationId: string) => boolean;
    // What moves the batch's session on by itself (AgentSummary.next) while no run is live in it.
    readonly nextOf: (conversationId: string) => AgentNext | undefined;
    // Tells of a session's change (conversation event, run began/settled), so a hold or a resume moves the list's standing at once.
    readonly observeSession: (listener: (conversationId: string) => void) => () => void;
    // Pushes `backlogs` to open windows for a change no ledger write pushes on its own (a session held or let go between batches).
    readonly moved: () => void;
    readonly now?: () => number;
}

export interface Backlogs {
    readonly list: () => Promise<readonly BacklogSummary[]>;
    readonly get: (id: string) => Promise<Backlog | undefined>;
    readonly items: (id: string, query: { readonly state?: BacklogItemState | undefined; readonly group?: string | undefined; readonly limit: number }) => Promise<{ items: BacklogItem[]; total: number } | undefined>;
    readonly save: (backlog: Backlog) => Promise<BacklogSummary>;
    readonly remove: (id: string) => Promise<boolean>;
    // Each of these answers undefined for a backlog that is not there.
    readonly add: (id: string, items: readonly BacklogItemAdd[]) => Promise<{ added: number; known: number } | undefined>;
    readonly settle: (id: string, settling: Settling) => Promise<Settled | undefined>;
    readonly answer: (id: string, items: readonly string[], go: boolean) => Promise<Settled | undefined>;
    readonly setPace: (id: string, pace: BacklogPace, group?: string | null) => Promise<BacklogSummary | undefined>;
    // The soonest moment a batch is promised for, over every list (bootstrap/promised-wakes.ts).
    readonly nextAt: () => Promise<number | undefined>;
    // The lists whose batch a restart cut, and how each goes on.
    readonly cut: () => Promise<readonly string[]>;
    readonly recover: (id: string, resume: boolean, detail: string) => Promise<void>;
    // A turn of this conversation ended, which a batch may have waited for.
    readonly turnEnded: (conversationId: string) => void;
    readonly start: () => void;
    readonly stop: () => void;
    // One pass now, and the batches it began seen to their end, for tests.
    readonly pass: () => Promise<void>;
    readonly settledBatches: () => Promise<void>;
}

export interface Settled {
    readonly settled: string[];
    readonly unknown: string[];
}

export const createBacklogs = ({ store, logger, zone, run, busy, open, nextOf, observeSession, moved, now = Date.now }: BacklogsDeps): Backlogs => {
    // The lists with a batch in progress in this process.
    const running = new Map<string, { readonly abort: AbortController; readonly done: Promise<void> }>();
    // Each ledger as last written here, for what has to be answered without waiting for a file.
    const written = new Map<string, BacklogLedger>();
    // Chats a batch is due in while somebody is talking there.
    const waitedOn = new Set<string>();

    const update = async (id: string, change: (ledger: BacklogLedger) => BacklogLedger): Promise<BacklogLedger> => {
        const ledger = await store.update(id, change);
        written.set(id, ledger);
        rememberBatch(id, ledger);
        moved();
        return ledger;
    };

    const sessionOf = (conversationId: string): BatchSession => {
        if (busy(conversationId)) {
            return { live: true };
        }
        const next = nextOf(conversationId);
        return { live: false, ...(next === undefined ? {} : { next }) };
    };

    const summary = async (backlog: Backlog, ledger?: BacklogLedger): Promise<BacklogSummary> => {
        const current = ledger ?? (await store.ledger(backlog.id));
        const session = current.batch === undefined ? undefined : sessionOf(current.batch.conversationId);
        return summaryOf(backlog, current, now(), await zone(), session);
    };

    // WHICH CHATS HAVE AN OPEN BATCH, and each's session fingerprint (`live` vs what it holds next). Only these chats'
    // events are looked at, so a busy fleet's stream costs one Set lookup per event while no batch is open.
    const chatByBacklog = new Map<string, string>();
    const openBatchChats = new Set<string>();
    const sessionKeys = new Map<string, string>();
    const sessionKey = (conversationId: string): string => (busy(conversationId) ? "live" : JSON.stringify(nextOf(conversationId) ?? null));

    const seenAt = new Map<string, number>();
    let seq = 0;
    const rememberBatch = (id: string, ledger: BacklogLedger, at: number = ++seq): void => {
        if ((seenAt.get(id) ?? 0) > at) {
            return;
        }
        seenAt.set(id, at);
        const after = ledger.batch?.conversationId;
        if (after === undefined) {
            chatByBacklog.delete(id);
        } else {
            chatByBacklog.set(id, after);
            sessionKeys.set(after, sessionKey(after));
        }
        // Rebuilt from the map so a chat another list still uses stays watched, and an ended one drops out.
        openBatchChats.clear();
        for (const chat of chatByBacklog.values()) {
            openBatchChats.add(chat);
        }
    };

    const pendingChats = new Set<string>();
    let checkQueued = false;
    let unobserve: (() => void) | undefined;
    const flushChats = (): void => {
        checkQueued = false;
        const chats = [...pendingChats];
        pendingChats.clear();
        let changed = false;
        for (const chatId of chats) {
            if (!openBatchChats.has(chatId)) {
                continue;
            }
            const key = sessionKey(chatId);
            if (sessionKeys.get(chatId) !== key) {
                sessionKeys.set(chatId, key);
                changed = true;
            }
        }
        if (changed) {
            moved();
        }
    };
    const hearSession = (conversationId: string): void => {
        // On microtask, as loop-round.ts does: a run is held or let go as its claim is answered, just after the event.
        if (!openBatchChats.has(conversationId) || pendingChats.has(conversationId)) {
            return;
        }
        pendingChats.add(conversationId);
        if (!checkQueued) {
            checkQueued = true;
            queueMicrotask(flushChats);
        }
    };

    // One batch, already on the ledger, seen to its end.
    const drive = (backlog: Backlog, batch: NonNullable<BacklogLedger["batch"]>): void => {
        const abort = new AbortController();
        const work = async (): Promise<void> => {
            const ledger = await store.ledger(backlog.id);
            const wanted = new Set(batch.items);
            // What a cut batch had already recorded is not asked for again.
            const items = ledger.items.filter((item) => wanted.has(item.id) && item.state === "working");
            const end = items.length === 0
                ? ({ kind: "ended" } as const)
                : await run({
                      backlog,
                      conversationId: batch.conversationId,
                      prompt: batchBrief(backlog, items),
                      signal: abort.signal,
                      goesOn: () => !abort.signal.aborted && goesOn(backlog, written.get(backlog.id) ?? ledger, now()),
                  }).catch((error: unknown) => ({ kind: "failed" as const, detail: errorMessage(error) }));
            await update(backlog.id, (current) => ended(current, end, now()));
            logger.info({ backlog: backlog.id, conversationId: batch.conversationId, items: items.length, end: end.kind }, "backlog: a batch ended");
        };
        const done = work()
            .catch((error: unknown) => logger.warn({ err: error, backlog: backlog.id }, "backlog: a batch could not be recorded"))
            .finally(() => {
                running.delete(backlog.id);
                pump.nudge();
            });
        running.set(backlog.id, { abort, done });
    };

    const take = async (backlog: Backlog, ledger: BacklogLedger, step: Extract<Step, { kind: "take" }>): Promise<void> => {
        const chat = ledger.chat;
        const same = chat !== undefined && chat.batches < CHAT_BATCHES && open(chat.conversationId);
        const conversationId = same ? chat.conversationId : newConversationId();
        if (same && busy(conversationId)) {
            waitedOn.add(conversationId);
            return;
        }
        const { batch } = await update(backlog.id, (current) => taken(current, step, conversationId, now()));
        if (batch !== undefined) {
            drive(backlog, batch);
        }
    };

    const look = async (backlog: Backlog, at: Zone, due: DueAt): Promise<void> => {
        const ledger = await store.ledger(backlog.id);
        if (running.has(backlog.id) || ledger.batch !== undefined) {
            return;
        }
        const step = nextStep(backlog, ledger, now(), at);
        switch (step.kind) {
            case "take":
                await take(backlog, ledger, step);
                return;
            case "wait":
                due(step.at);
                return;
            case "skip":
                await update(backlog.id, (current) => ({ ...current, dayAt: step.day }));
                pump.nudge();
                return;
            case "reached":
                await update(backlog.id, (current) => ({ ...current, pace: { kind: "off" } }));
                return;
            case "rest":
        }
    };

    const pump = nudgedPass(
        async (_now, due) => {
            const at = await zone();
            for (const backlog of await store.list()) {
                try {
                    await look(backlog, at, due);
                } catch (error) {
                    // One list that cannot be read holds up no other.
                    logger.warn({ err: error, backlog: backlog.id }, "backlog: could not be looked at");
                }
            }
        },
        { failed: (error) => logger.warn({ err: error }, "backlogs: a pass failed") },
    );

    // One change to a backlog that is there, and a look at what it makes due.
    const change = async <T>(id: string, work: (backlog: Backlog) => Promise<T>): Promise<T | undefined> => {
        const backlog = await store.get(id);
        if (backlog === undefined) {
            return undefined;
        }
        const made = await work(backlog);
        pump.nudge();
        return made;
    };

    const named = (ledger: BacklogLedger, items: readonly string[]): Settled => {
        const known = new Set(ledger.items.map(({ id }) => id));
        return { settled: items.filter((id) => known.has(id)), unknown: items.filter((id) => !known.has(id)) };
    };

    return {
        list: async () => Promise.all((await store.list()).map((backlog) => summary(backlog))),
        get: store.get,
        items: async (id, { state, group, limit }) => {
            const backlog = await store.get(id);
            if (backlog === undefined) {
                return undefined;
            }
            const ledger = await store.ledger(id);
            const wanted = ({ state: is, group: from }: BacklogItem): boolean => (state === undefined || is === state) && (group === undefined || from === group);
            // What the pace reaches, in the order its batches take it, so the first few are what comes next; then the rest of
            // the line, which a pace kept to one source or month leaves out; then what is settled, newest first.
            const next = inLine(backlog, ledger);
            const taken = new Set(next.map((item) => item.id));
            const line = [...next, ...inLine(backlog, { items: ledger.items, pace: { kind: "off" } }).filter((item) => !taken.has(item.id))];
            const rest = ledger.items.filter((item) => item.state !== "waiting");
            const now_ = rest.filter((item) => !isSettled(item));
            const past = rest.filter(isSettled).toSorted((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0));
            const all = [...now_, ...line, ...past].filter(wanted);
            return { items: all.slice(0, limit), total: all.length };
        },
        save: async (backlog) => {
            await store.save(backlog);
            pump.nudge();
            return summary(backlog);
        },
        remove: async (id) => {
            running.get(id)?.abort.abort();
            const removed = await store.remove(id);
            written.delete(id);
            return removed;
        },
        add: (id, items) =>
            change(id, async () => {
                let added = 0;
                await update(id, (ledger) => {
                    const next = withItems(ledger, items, now());
                    ({ added } = next);
                    return next.ledger;
                });
                return { added, known: items.length - added };
            }),
        settle: (id, settling) => change(id, async () => named(await update(id, (ledger) => settledItems(ledger, settling, now())), settling.items)),
        answer: (id, items, go) => change(id, async () => named(await update(id, (ledger) => answered(ledger, items, go, now())), items)),
        setPace: (id, pace, group) =>
            change(id, async (backlog) => {
                const ledger = await update(id, (current) => paced(current, pace, group, now()));
                if (pace.kind === "off") {
                    running.get(id)?.abort.abort();
                }
                return summary(backlog, ledger);
            }),
        nextAt: async () => {
            const moments = (await Promise.all((await store.list()).map((backlog) => summary(backlog)))).flatMap(({ nextAt }) => nextAt ?? []);
            return moments.length === 0 ? undefined : Math.min(...moments);
        },
        cut: async () => {
            const lists = await Promise.all((await store.list()).map(async ({ id }) => ({ id, ledger: await store.ledger(id) })));
            return lists.flatMap(({ id, ledger }) => (ledger.batch === undefined ? [] : [id]));
        },
        recover: async (id, resume, detail) => {
            const backlog = await store.get(id);
            if (backlog === undefined || running.has(id)) {
                return;
            }
            const { batch } = await update(id, (ledger) => {
                if (ledger.batch === undefined) {
                    return ledger;
                }
                const again = resume && ledger.batch.resumed < RESUMES;
                return again
                    ? { ...ledger, batch: { ...ledger.batch, resumed: ledger.batch.resumed + 1 } }
                    : { ...ended(ledger, { kind: "stopped" }, now()), ...opt("trouble", resume ? `The sandbox went down under this batch ${ledger.batch.resumed + 1} times.` : detail) };
            });
            if (batch !== undefined) {
                drive(backlog, batch);
            }
        },
        turnEnded: (conversationId) => {
            if (waitedOn.delete(conversationId)) {
                pump.nudge();
            }
        },
        start: () => {
            if (unobserve === undefined) {
                unobserve = observeSession(hearSession);
            }
            void (async () => {
                for (const backlog of await store.list()) {
                    const at = ++seq;
                    rememberBatch(backlog.id, await store.ledger(backlog.id), at);
                }
            })().catch((error: unknown) => logger.warn({ err: error }, "backlogs: could not read open batches at start"));
            pump.start();
            pump.nudge();
        },
        stop: () => {
            unobserve?.();
            unobserve = undefined;
            pendingChats.clear();
            pump.stop();
        },
        pass: () => pump.run(),
        settledBatches: async () => {
            while (running.size > 0) {
                await Promise.all([...running.values()].map(({ done }) => done));
            }
        },
    };
};
