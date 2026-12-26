import type { ServerDocument } from "@intentic/extension-api";
import { z } from "zod";
import { AlertKindSchema, ItemSchema, RepoStateSchema } from "../wire.js";

/* WHAT THE BACKEND KEEPS between rounds and restarts, in its own state directory (`api.document`, never the workspace):
   the last round's items per repository, what it already woke an automation on, the conversation such a wake opened,
   and what a person closed from here a moment ago. None of it is a credential: the token stays in the daemon's
   connection store, and the forge stays the source of truth for every item. */

// How long an item closed from here stays on the board, so Reopen is one press away.
const CLOSED_KEPT_MS = 24 * 60 * 60_000;

const StateSchema = z.object({
    repos: z.record(z.string(), RepoStateSchema).default({}),
    items: z.record(z.string(), z.array(ItemSchema)).default({}),
    // When each item was first seen, so a wake fires once, when it appears; a repository's first round only learns.
    seen: z.record(z.string(), z.number()).default({}),
    // The head commit a pull request's checks were last heard failing on, so a wake fires once per failing head.
    failing: z.record(z.string(), z.string()).default({}),
    // The conversation an automation's wake on an item opened (service.ts): its agent, when no press started one.
    woken: z.record(z.string(), z.string()).default({}),
    // Items closed from here, as they stood, with when (ms).
    closed: z.record(z.string(), ItemSchema).default({}),
    // The batches GitHub's security alerts were cut into (alerts.ts), by item id: when, and the alerts in each.
    batches: z.record(z.string(), z.object({ repo: z.string(), kind: AlertKindSchema, at: z.number(), alerts: z.array(z.number()) })).default({}),
    // Repositories whose dependency alerts are off on GitHub and stay so, on a person's word: never asked about again.
    leftOff: z.array(z.string()).default([]),
});
export type State = z.infer<typeof StateSchema>;

export const freshState = (): State => ({ repos: {}, items: {}, seen: {}, failing: {}, woken: {}, closed: {}, batches: {}, leftOff: [] });

export type StateDocument = ServerDocument<State>;

export const STATE_FILE = `state.json`;

export const stateOptions = {
    parse: (raw: Parameters<typeof StateSchema.safeParse>[0]): State | undefined => {
        const parsed = StateSchema.safeParse(raw);
        return parsed.success ? parsed.data : undefined;
    },
    fallback: freshState,
};

// Drops what no longer names anything: an item gone for a month, a wake of an item no longer listed, a close past a day.
const GONE_FOR_MS = 30 * 24 * 60 * 60_000;
export const pruned = (state: State, now: number): State => {
    const live = new Set(Object.values(state.items).flatMap((items) => items.map((item) => item.id)));
    const keep = <T>(record: Readonly<Record<string, T>>, keepIt: (key: string, value: T) => boolean): Record<string, T> =>
        Object.fromEntries(Object.entries(record).filter(([key, value]) => keepIt(key, value)));
    return {
        ...state,
        seen: keep(state.seen, (key, at) => live.has(key) || now - at < GONE_FOR_MS),
        failing: keep(state.failing, (key) => live.has(key)),
        woken: keep(state.woken, (key) => live.has(key) || state.closed[key] !== undefined),
        closed: keep(state.closed, (_key, item) => now - (item.closedAt ?? 0) < CLOSED_KEPT_MS),
    };
};
