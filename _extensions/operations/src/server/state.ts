import type { ServerDocument } from "@intentic/extension-api";
import { fixAttemptOf, fnvDigest } from "@intentic/sandbox-contract/ids/conversation-ids";
import { closingsOfSteps, type KeptFixClosing, KeptFixClosingSchema } from "@intentic/sandbox-contract/state/fix-closing";
import { z } from "zod";
import { SeveritySchema } from "../wire.js";
import type { FeedProblem } from "./feeds.js";

/* WHAT THE BACKEND KEEPS between reads and restarts: how each watched thing stood, and the problems open on them. A check
   is told once it has been wrong for its `for`, and closed once it has been right for as long, so one lost request is
   nobody's problem and a service going up and down is one. */

const OpenSchema = z.object({
    id: z.string(),
    // The watch it was found on, and the feed's own id for it when a feed told it.
    watch: z.string(),
    told: z.string().optional(),
    where: z.string(),
    severity: SeveritySchema,
    title: z.string(),
    detail: z.string(),
    url: z.string().optional(),
    hint: z.string().optional(),
    since: z.number(),
});
export type Open = z.infer<typeof OpenSchema>;

const StandingSchema = z.object({
    readAt: z.number().optional(),
    failingSince: z.number().optional(),
    okSince: z.number().optional(),
});

const BeforeSchema = z.object({ conversationId: z.string(), closedAt: z.number(), closing: KeptFixClosingSchema });
export type Before = z.infer<typeof BeforeSchema>;

export const StateSchema = z
    .object({
        watches: z.record(z.string(), StandingSchema).default({}),
        open: z.array(OpenSchema).default([]),
        // Put out of sight by the owner, by problem.
        hidden: z.array(z.string()).default([]),
        // What an agent's last turn came to, by conversation.
        closings: z.record(z.string(), KeptFixClosingSchema).default({}),
        // What the last agent on a problem that has closed came to, by what went wrong (`matterOf`): the same thing going
        // wrong again starts from it.
        before: z.record(z.string(), BeforeSchema).default({}),
        // Until 2026-12-30 the step alone was kept.
        ownerSteps: z.record(z.string(), z.string()).default({}),
    })
    .transform(({ ownerSteps, ...state }) => ({ ...state, closings: { ...closingsOfSteps(ownerSteps), ...state.closings } }));
export type State = z.infer<typeof StateSchema>;
export type StateDocument = ServerDocument<State>;

export const STATE_FILE = `state.json`;
export const stateOptions = {
    parse: (raw: Parameters<typeof StateSchema.safeParse>[0]): State | undefined => StateSchema.safeParse(raw).data,
    fallback: (): State => ({ watches: {}, open: [], hidden: [], closings: {}, before: {} }),
};

/** Something watched, as far as a read of it is judged. */
export interface Watched {
    readonly key: string;
    readonly where: string;
    readonly severity: Open["severity"];
    // The problem when it is wrong.
    readonly title: string;
    readonly url?: string | undefined;
    readonly hint?: string | undefined;
    readonly holdMs: number;
}
export interface Reading {
    readonly watched: Watched;
    // What is wrong with it; empty when it is right.
    readonly faults: readonly string[];
    // What a feed listed, when it could be read.
    readonly problems?: readonly FeedProblem[] | undefined;
}

export const PROBLEM_PREFIX = `ops-`;
// One occurrence, and the conversation its first agent runs in.
const problemId = (key: string, since: number): string => `${PROBLEM_PREFIX}${fnvDigest(`${key}@${since}`)}${fnvDigest(`ops:${key}@${since}`)}`;

const ownOf = (state: State, key: string): Open | undefined => state.open.find((open) => open.watch === key && open.told === undefined);

interface Judged {
    readonly standing: z.infer<typeof StandingSchema>;
    readonly open?: Open;
}

// The watch's own problem after a read: opened, kept with what is wrong now, or closed.
const judged = (state: State, { watched, faults }: Reading, now: number): Judged => {
    const before = state.watches[watched.key];
    const open = ownOf(state, watched.key);
    if (faults.length === 0) {
        const okSince = before?.okSince ?? now;
        const closes = open === undefined || now - okSince >= watched.holdMs;
        return closes ? { standing: { readAt: now, okSince } } : { standing: { readAt: now, okSince, failingSince: before?.failingSince }, open };
    }
    const failingSince = before?.failingSince ?? now;
    const standing = { readAt: now, failingSince };
    if (open === undefined && now - failingSince < watched.holdMs) {
        return { standing };
    }
    const { where, severity, title, url, hint } = watched;
    return { standing, open: { id: open?.id ?? problemId(watched.key, failingSince), watch: watched.key, where, severity, title, detail: faults.join(`\n`), url, hint, since: failingSince } };
};

// What a feed lists now. One without a time of its own is dated by when it was first listed.
const listed = (state: State, { watched, problems }: Reading, now: number): readonly Open[] => {
    const before = state.open.filter((open) => open.watch === watched.key && open.told !== undefined);
    return problems === undefined
        ? before
        : problems.map(({ id, title, detail, severity, url, since }) => {
              const started = since ?? before.find((open) => open.told === id)?.since ?? now;
              return { id: problemId(`${watched.key}:${id}`, started), watch: watched.key, told: id, where: watched.where, severity, title, detail, url, hint: watched.hint, since: started };
          });
};

/** What went wrong, whichever time it is: a check, or one thing a feed tells. */
const matterOf = ({ watch, told }: Open): string => (told === undefined ? watch : `${watch}\n${told}`);
export const beforeOf = (state: State, open: Open): Before | undefined => state.before[matterOf(open)];

/** What each agent on this occurrence came to, the first one first. */
export const closingsOn = (state: State, id: string): { readonly conversationId: string; readonly closing: KeptFixClosing }[] =>
    Object.entries(state.closings)
        .flatMap(([conversationId, closing]) => {
            const attempt = fixAttemptOf(id, conversationId);
            return attempt === undefined ? [] : [{ attempt, conversationId, closing }];
        })
        .toSorted((left, right) => left.attempt - right.attempt)
        .map(({ conversationId, closing }) => ({ conversationId, closing }));

const BEFORE_KEPT_MS = 31 * 24 * 60 * 60_000;

// A problem that closes leaves what its last agent came to; one nobody was on leaves what stood before it.
const rememberedOf = (state: State, ids: ReadonlySet<string>, live: ReadonlySet<string>, now: number): State["before"] => {
    const closed = state.open.flatMap((open) => {
        const last = ids.has(open.id) ? undefined : closingsOn(state, open.id).at(-1);
        return last === undefined ? [] : [[matterOf(open), { ...last, closedAt: now }] as const];
    });
    const watchOf = (matter: string): string => matter.split(`\n`)[0] ?? matter;
    return Object.fromEntries([...Object.entries(state.before), ...closed].filter(([matter, { closedAt }]) => live.has(watchOf(matter)) && now - closedAt < BEFORE_KEPT_MS));
};

/** The state after a round. `live` is every watch there is: what is no longer watched leaves with its problems. */
export const after = (state: State, readings: readonly Reading[], live: ReadonlySet<string>, now: number): State => {
    const watches = Object.fromEntries(Object.entries(state.watches).filter(([key]) => live.has(key)));
    const read = new Set(readings.map(({ watched }) => watched.key));
    const open = state.open.filter((each) => live.has(each.watch) && !read.has(each.watch));
    for (const reading of readings) {
        const { standing, open: own } = judged(state, reading, now);
        watches[reading.watched.key] = standing;
        open.push(...(own === undefined ? [] : [own]), ...listed(state, reading, now));
    }
    const ids = new Set(open.map((each) => each.id));
    const standing = (conversationId: string): boolean => [...ids].some((id) => conversationId.startsWith(id));
    return {
        watches,
        open,
        hidden: state.hidden.filter((id) => ids.has(id)),
        closings: Object.fromEntries(Object.entries(state.closings).filter(([conversationId]) => standing(conversationId))),
        before: rememberedOf(state, ids, live, now),
    };
};
