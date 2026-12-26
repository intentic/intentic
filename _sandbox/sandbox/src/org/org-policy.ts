import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { sleep } from "@intentic/base/async";
import { errorMessage, isMissing } from "@intentic/base/errors";
import {
    ORG_SECTIONS,
    orgNextClose,
    type OrgPolicy,
    orgPolicyAt,
    OrgPolicySchema,
    type OrgPolicyState,
    orgUnknownPins,
} from "@intentic/sandbox-contract/schemas/organisation";
import type { Logger } from "pino";
import { z } from "zod";
import { opt } from "../opt.js";
import { writeJsonFile } from "../store/json-file.js";
import { parseJsonWith } from "@intentic/base/json";

/* Persist bound sandboxes' platform policy outside the workspace; failures retain it and only explicit null unbinds.
 * Serialized refreshes accept the platform's edition even when lower; enforce the in-memory copy, not subsequent file edits.
 * Unreadable held files enforce PROVISIONAL read-only; missing files briefly await the first platform answer before covered writes.
 * Missing file plus unreachable platform cannot be distinguished from personal use.
 * (2026-12-26) What an admin opened here for a while is part of the policy (`allowed`), read off the clock at every read,
 * so it closes on time whether or not the platform can be asked. */

export const ORG_POLICY_FILE = "org-policy.json";
// How often a personal sandbox asks again, and any sandbox whose platform holds no asks: what an admin sets reaches it
// within this.
const ORG_POLICY_POLL_MS = 5 * 60_000;
// (2026-12-26) How long a bound sandbox's ask may be held by the platform, which answers the moment something moves, and
// how long it waits before asking again when one failed or came straight back unmoved.
const HOLD_MS = 25_000;
const HOLD_RETRY_MS = 30_000;
const HELD_AT_LEAST_MS = 1_000;
// The longest a Node timer runs: a section that closes later than this is looked at again then.
const TIMER_MAX_MS = 2 ** 31 - 1;
// How long a covered change waits for the platform's first answer when nothing is held. One round trip when the
// platform is up; when it is down, the delay a personal sandbox pays once per boot before its first such change.
export const ORG_POLICY_FIRST_ANSWER_MS = 5_000;

// Asks the platform again until `signal` ends it, resting as long as each ask says before the next: not at all after one
// the platform held or answered with something new, else a beat.
const askAgain = async (first: Promise<number>, ask: () => Promise<number>, rest: (ms: number) => Promise<void>, signal: AbortSignal): Promise<void> => {
    let wait = await first;
    // allow(product-polling): the platform has no push channel to a sandbox's daemon; an admin's change reaches a bound sandbox at once only because an ask is held open for it, and a personal one within ORG_POLICY_POLL_MS.
    while (!signal.aborted) {
        await rest(wait);
        wait = signal.aborted ? 0 : await ask();
    }
};

const HeldSchema = z.object({ policy: OrgPolicySchema, receivedAt: z.string() });
type Held = z.infer<typeof HeldSchema> & { readonly provisional?: true };

// The organisation's name out of a file that does not otherwise read, for the refusal's wording only.
const NamedSchema = z.object({ policy: z.object({ orgName: z.string().min(1).max(120) }) });
const nameIn = (text: string): string | undefined => parseJsonWith(text, NamedSchema)?.policy.orgName;

// What a bound sandbox whose held record broke enforces until the platform answers: every section read-only. No pins
// and no roster fence: those change files and rosters, and a guess must never write anything down.
const provisionalPolicy = (orgName: string | undefined): OrgPolicy => ({
    orgId: "provisional",
    orgName: orgName ?? "Your organisation",
    version: 1,
    sections: Object.fromEntries(ORG_SECTIONS.map((section) => [section, "locked"])),
});

// What this sandbox says as it asks: the edition it holds, whether the organisation's admins may run it, and, where the
// ask may be held, the answer it already has and how long it will wait.
export interface OrgPolicyAsk {
    readonly applied?: number | undefined;
    readonly joined?: boolean | undefined;
    readonly tag?: string | undefined;
    readonly waitMs?: number | undefined;
}

// What the fetch loop calls the platform with; injected, so the loop and the decisions it makes are testable without one.
export type OrgPolicyFetch = (ask: OrgPolicyAsk, signal: AbortSignal) => Promise<{ readonly policy: OrgPolicy | null; readonly tag?: string | undefined } | undefined>;

export interface OrgPolicyHolder {
    // The policy in force now, once the file on disk has been read; undefined for a personal sandbox.
    readonly current: () => Promise<OrgPolicy | undefined>;
    readonly state: () => Promise<OrgPolicyState>;
    // Takes the platform's answer: a policy (in force from now if it differs from what is held) or null (unbound).
    readonly accept: (policy: OrgPolicy | null) => Promise<void>;
    // Asks the platform now and takes its answer, cutting short an ask it is holding; a failure keeps what is held.
    readonly refresh: (signal?: AbortSignal) => Promise<void>;
    // Whether the loop's first ask is still out: until it is answered, nothing held may only mean nothing heard yet.
    readonly waiting: () => boolean;
    // Resolves once the loop's first ask has been answered or failed, or after `waitMs`; at once when no ask is out.
    readonly settled: (waitMs: number) => Promise<void>;
    // Resolves with the platform's next answer, whatever it says: when something it did not hear is worth saying again.
    readonly heard: () => Promise<void>;
    // Calls `listener` with the policy in force once the held file has been read, then after every change to it, a section
    // closing again included (undefined: none). A listener's failure is logged, never the holder's.
    readonly onChange: (listener: (policy: OrgPolicy | undefined) => Promise<void> | void) => () => void;
    readonly start: () => void;
    readonly stop: () => void;
}

export const createOrgPolicyHolder = (deps: {
    readonly authRoot: string;
    readonly logger: Logger;
    readonly fetch?: OrgPolicyFetch | undefined;
    // Whether the organisation's admins may run this sandbox (org-ownership.ts), said with every ask.
    readonly joined?: ((orgId: string) => Promise<boolean>) | undefined;
}): OrgPolicyHolder => {
    const path = join(deps.authRoot, ORG_POLICY_FILE);
    let held: Held | undefined;
    type Listener = (policy: OrgPolicy | undefined) => Promise<void> | void;
    const listeners = new Set<Listener>();
    const inForce = (): OrgPolicy | undefined => (held === undefined ? undefined : orgPolicyAt(held.policy, Date.now()));
    const tell = (listener: Listener): Promise<void> =>
        Promise.resolve()
            .then(() => listener(inForce()))
            .catch((error: Error) => deps.logger.warn({ err: error }, "org policy: a listener failed on the policy now in force"));
    const changed = async (): Promise<void> => {
        for (const listener of listeners) {
            // in order, each after the last: a roster reconcile and a drift check must not race
            await tell(listener);
        }
    };
    // Reads need no timer; the listeners do, since what they keep in step closes with the section.
    let closing: NodeJS.Timeout | undefined;
    const watchClose = (): void => {
        clearTimeout(closing);
        const at = orgNextClose(held?.policy, Date.now());
        if (at !== undefined) {
            closing = setTimeout(() => void changed().then(watchClose), Math.min(at - Date.now() + 1, TIMER_MAX_MS));
            closing.unref();
        }
    };

    const loaded = readFile(path, "utf8").then(
        (text) => {
            const read = parseJsonWith(text, HeldSchema);
            if (read !== undefined) {
                held = read;
                watchClose();
                return;
            }
            held = { policy: provisionalPolicy(nameIn(text)), receivedAt: new Date().toISOString(), provisional: true };
            deps.logger.warn({ path }, "org policy: the held policy does not read; every section is held read-only until the platform answers");
        },
        (error: Error) => {
            if (isMissing(error)) {
                return;
            }
            held = { policy: provisionalPolicy(undefined), receivedAt: new Date().toISOString(), provisional: true };
            deps.logger.warn({ err: error, path }, "org policy: the held policy cannot be read; every section is held read-only until the platform answers");
        },
    );

    const accept = async (policy: OrgPolicy | null): Promise<void> => {
        await loaded;
        if (policy === null) {
            if (held !== undefined) {
                deps.logger.info({ org: held.policy.orgId }, "org policy: this sandbox no longer belongs to an organisation");
                held = undefined;
                watchClose();
                await rm(path, { force: true });
                await changed();
            }
            return;
        }
        // The whole policy, never the edition alone or a list of its fields: a held file edited at the same edition, in
        // a rule nobody listed here, would otherwise outlive every answer.
        if (held !== undefined && held.provisional !== true && isDeepStrictEqual(held.policy, policy)) {
            return;
        }
        if (held !== undefined && held.provisional !== true && held.policy.orgId === policy.orgId && policy.version < held.policy.version) {
            // The platform is the policy; a held edition ahead of it was edited or restored from somewhere else.
            deps.logger.warn(
                { org: policy.orgId, held: held.policy.version, platform: policy.version },
                "org policy: the held edition was ahead of the platform's; taking the platform's",
            );
        }
        const next = { policy, receivedAt: new Date().toISOString() };
        await writeJsonFile(path, next, 0o600);
        held = next;
        watchClose();
        deps.logger.info({ org: policy.orgId, version: policy.version, unenforced: orgUnknownPins(policy) }, "org policy: applied");
        await changed();
    };

    // The platform's name for the answer held, which it holds the next ask against; none from a platform that holds none.
    let tag: string | undefined;
    const hearing = new Set<() => void>();
    // The loop's ask while the platform may be holding it, or its rest: a refresh ends either, since a held ask would keep
    // the refresh waiting in the queue, and what the refresh brings may be what the loop rests for want of.
    let idling: AbortController | undefined;
    // One ask at a time, in the order they were asked for. Answers how long the loop waits before the next.
    let queue: Promise<unknown> = Promise.resolve();
    const askOnce = async (signal: AbortSignal, waitMs?: number): Promise<number> => {
        if (deps.fetch === undefined) {
            return ORG_POLICY_POLL_MS;
        }
        await loaded;
        // A provisional hold is not an edition this sandbox was given, so it is not reported as one.
        const mine = held?.provisional === true ? undefined : held?.policy;
        const known = waitMs === undefined || mine === undefined ? undefined : tag;
        const askedAt = Date.now();
        const said: OrgPolicyAsk = {
            ...opt("applied", mine?.version),
            ...opt("joined", mine === undefined ? undefined : await deps.joined?.(mine.orgId)),
            ...(known === undefined ? {} : { tag: known, waitMs }),
        };
        const answer = await deps.fetch(said, signal).catch((error: Error) => {
            if (!signal.aborted) {
                deps.logger.debug({ err: errorMessage(error) }, "org policy: the platform could not be asked; keeping what is held");
            }
            return undefined;
        });
        if (signal.aborted) {
            // Cut short by a refresh, which is next in the queue, or by stop().
            return 0;
        }
        if (answer === undefined) {
            return tag === undefined ? ORG_POLICY_POLL_MS : HOLD_RETRY_MS;
        }
        await accept(answer.policy);
        const heard = [...hearing];
        hearing.clear();
        for (const resolve of heard) {
            resolve();
        }
        // Only once it is taken: an answer that could not be written is asked for again, not held against.
        tag = answer.policy === null ? undefined : answer.tag;
        if (tag === undefined) {
            return ORG_POLICY_POLL_MS;
        }
        // A hold that came straight back with nothing new is one something between here and the platform does not keep.
        return known === tag && Date.now() - askedAt < HELD_AT_LEAST_MS ? HOLD_RETRY_MS : 0;
    };
    const inTurn = (signal: AbortSignal, waitMs?: number): Promise<number> => {
        const run = queue.then(() => askOnce(signal, waitMs));
        // the caller is handed `run` and sees its failure; the queue only needs to move on.
        queue = run.catch(() => undefined);
        return run;
    };
    const refresh = async (signal: AbortSignal = new AbortController().signal): Promise<void> => {
        idling?.abort();
        await inTurn(signal);
    };
    const cuttable = (signal: AbortSignal): AbortSignal => {
        idling = new AbortController();
        return AbortSignal.any([signal, idling.signal]);
    };
    // The loop's own asks: the first one answered at once, every other held where the platform holds them.
    const loopAsk = (signal: AbortSignal, waitMs?: number): Promise<number> =>
        inTurn(signal, waitMs).catch((error: Error) => {
            deps.logger.warn({ err: error }, "org policy: could not apply the platform's answer");
            return HOLD_RETRY_MS;
        });
    const rest = async (ms: number, signal: AbortSignal): Promise<void> => {
        if (ms > 0) {
            // the wait rejects only when a refresh or stop() cuts it, which is the loop being told to go on.
            await sleep(ms, { signal: cuttable(signal) }).catch(() => undefined);
        }
    };

    let running: AbortController | undefined;
    let first: Promise<void> | undefined;
    let firstDone = false;

    return {
        current: async () => {
            await loaded;
            return inForce();
        },
        state: async () => {
            await loaded;
            if (held === undefined) {
                return { bound: false };
            }
            const state: OrgPolicyState = { bound: true, policy: orgPolicyAt(held.policy, Date.now()), receivedAt: held.receivedAt };
            if (held.provisional === true) {
                state.provisional = true;
            }
            const unknown = orgUnknownPins(held.policy);
            if (unknown.length > 0) {
                state.unenforced = unknown;
            }
            return state;
        },
        accept,
        refresh,
        waiting: () => first !== undefined && !firstDone,
        settled: async (waitMs) => {
            if (first === undefined || firstDone) {
                return;
            }
            let timer: NodeJS.Timeout | undefined;
            await Promise.race([first, new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)))]);
            clearTimeout(timer);
        },
        heard: () => new Promise((resolve) => void hearing.add(resolve)),
        onChange: (listener) => {
            listeners.add(listener);
            void loaded.then(() => tell(listener));
            return () => listeners.delete(listener);
        },
        start: () => {
            if (running === undefined) {
                running = new AbortController();
                // The loop's first ask is the first answer `settled` waits for.
                const { signal } = running;
                const asked = loopAsk(signal);
                first = asked.then(() => {
                    firstDone = true;
                });
                void askAgain(asked, () => loopAsk(cuttable(signal), HOLD_MS), (ms) => rest(ms, signal), signal);
            }
        },
        stop: () => {
            running?.abort();
            running = undefined;
            clearTimeout(closing);
        },
    };
};
