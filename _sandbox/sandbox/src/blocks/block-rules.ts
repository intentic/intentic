import { type InputParameter, type ParameterRef, sameParameter, serviceOf } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import type { Block } from "@intentic/sandbox-contract/schemas/blocks";

/* WHAT A BLOCK STOPS, AND HOW FAR AN AGENT'S OWN GOES (2026-12-24), as plain comparisons: no model, no pattern, no
   guess. An agent that read a stranger's words may be misled by them, so what it may block is narrow and ends by itself;
   what stands until somebody lifts it is a person's, or a second offence. */

const HOUR_MS = 60 * 60_000;
export const DAY_MS = 24 * HOUR_MS;

// How long an agent's block lasts: on one sender, and on a value many senders may stand behind.
const ONE_LASTS_MS = 30 * DAY_MS;
const SHARED_LASTS_MS = DAY_MS;
// How far back an input is remembered: what a shared value is tried on, and what a list counts.
export const INPUTS_KEPT_MS = 30 * DAY_MS;
// A person lifted it: how long agents may not make it again.
const LIFT_HOLDS_MS = 30 * DAY_MS;

// Many accounts at once: blocking them one by one loses to somebody who makes a new one each time.
export const NEWCOMERS = { flagged: 5, withinMs: HOUR_MS, lastsMs: DAY_MS } as const;

export const stands = (block: Pick<Block, "endsAt" | "liftedAt">, now: number): boolean =>
    block.liftedAt === undefined && (block.endsAt === undefined || block.endsAt > now);

/** One thing an input came in as, with when this sandbox first saw it; undefined for one it never did. */
export type FirstSeen = (parameter: ParameterRef) => number | undefined;

/** Whether an input that came in as `parameters` is one this block names, trust left to whoever asks. */
export const names = (block: Pick<Block, "all" | "newcomers">, parameters: readonly InputParameter[], firstSeen: FirstSeen): boolean => {
    if (block.newcomers !== undefined) {
        const { service, since } = block.newcomers;
        const senders = parameters.filter(({ name, size }) => size === "one" && serviceOf(name) === service);
        return senders.length > 0 && senders.every((sender) => (firstSeen(sender) ?? Number.POSITIVE_INFINITY) >= since);
    }
    return block.all.length > 0 && block.all.every((wanted) => parameters.some((carried) => sameParameter(wanted, carried)));
};

/** Why the services themselves vouch for whoever brought this input, for a block nobody but an agent or the sandbox made:
 *  somebody who works here is never stopped by one. A person's block holds whoever it names. */
export const vouchedFor = (block: Pick<Block, "all" | "by" | "newcomers">, parameters: readonly InputParameter[]): string | undefined => {
    if (block.by.kind === "person") {
        return undefined;
    }
    const about = block.newcomers === undefined ? parameters.filter((carried) => block.all.some((wanted) => sameParameter(wanted, carried))) : parameters;
    return about.find(({ trusted }) => trusted !== undefined)?.trusted;
};

const sameMatch = (left: readonly ParameterRef[], right: readonly ParameterRef[]): boolean =>
    left.length === right.length && left.every((one) => right.some((other) => sameParameter(one, other)));

/** The standing block on exactly these values. */
export const standingOn = (blocks: readonly Block[], all: readonly ParameterRef[], now: number): Block | undefined =>
    blocks.find((block) => block.newcomers === undefined && stands(block, now) && sameMatch(block.all, all));

/** Why an agent may not block these values together, by their sizes and what became of an earlier block; undefined lets it. */
export const agentRefusal = (all: readonly InputParameter[], blocks: readonly Block[], now: number): string | undefined => {
    const trusted = all.find((parameter) => parameter.trusted !== undefined);
    if (trusted !== undefined) {
        return `${trusted.shown ?? trusted.value} works here: ${trusted.trusted ?? ""}. Only a person can block them.`;
    }
    if (all.every(({ size }) => size === "place")) {
        return "A place (a repository, a channel) only narrows a block on a sender. Only a person can block a whole place.";
    }
    const lifted = blocks.findLast((block) => sameMatch(block.all, all) && block.liftedBy?.kind === "person" && (block.liftedAt ?? 0) > now - LIFT_HOLDS_MS);
    return lifted === undefined ? undefined : `A person lifted this block at ${new Date(lifted.liftedAt ?? 0).toISOString().slice(0, 16).replace("T", " ")} UTC. For 30 days only a person can make it again.`;
};

/** When an agent's block ends: 30 days for one sender, a day for a value many share. One flagged again after a block on it
 *  ran out stands until somebody lifts it (undefined). */
export const agentBlockEnds = (all: readonly InputParameter[], blocks: readonly Block[], now: number): number | undefined => {
    if (!all.some(({ size }) => size === "one")) {
        return now + SHARED_LASTS_MS;
    }
    const before = blocks.some((block) => sameMatch(block.all, all) && block.liftedAt === undefined && !stands(block, now));
    return before ? undefined : now + ONE_LASTS_MS;
};

/** One recorded input, as far as these rules read it. */
export interface SeenInput {
    readonly at: number;
    readonly parameters: readonly InputParameter[];
    // The conversations it started or went into; none for one that started nothing.
    readonly conversations: readonly string[];
}

/** Why a value many share may not be blocked by an agent, tried on what arrived lately: it would have stopped somebody who
 *  works here, or something a person took up. */
export const trialRefusal = (all: readonly InputParameter[], seen: readonly SeenInput[], takenUp: (conversationId: string) => boolean): string | undefined => {
    const caught = seen.filter(({ parameters }) => names({ all: [...all] }, parameters, () => undefined));
    const vouched = caught.filter(({ parameters }) => parameters.some(({ trusted }) => trusted !== undefined)).length;
    const answered = caught.filter(({ conversations }) => conversations.some(takenUp)).length;
    if (vouched === 0 && answered === 0) {
        return undefined;
    }
    const why = [vouched === 0 ? undefined : `${vouched} from somebody who works here`, answered === 0 ? undefined : `${answered} a person took up`].filter((part) => part !== undefined).join(" and ");
    return `Tried on the last 30 days it would have stopped ${caught.length} inputs, ${why}. Flag the sender instead.`;
};

/** The service whose new senders should wait: enough different ones flagged by agents within the hour, and more than half
 *  of the new senders an agent was started on in it. The second half keeps a busy mailbox's everyday spam from shutting
 *  out everybody who writes for the first time. */
export const floodedBy = (blocks: readonly Block[], seen: readonly SeenInput[], firstSeen: FirstSeen, service: string, now: number): boolean => {
    const since = now - NEWCOMERS.withinMs;
    const sendersOf = (parameters: readonly ParameterRef[]): string[] => parameters.filter(({ name }) => serviceOf(name) === service).map(({ name, value }) => `${name}\n${value}`);
    const flagged = new Set(
        blocks
            .filter((block) => block.by.kind === "agent" && block.at >= since && block.liftedAt === undefined)
            .flatMap((block) => sendersOf(block.all.filter(({ size }) => size === "one"))),
    );
    if (flagged.size < NEWCOMERS.flagged) {
        return false;
    }
    const started = new Set(
        seen
            .filter(({ at, conversations }) => at >= since && conversations.length > 0)
            .flatMap(({ parameters }) => sendersOf(parameters.filter((parameter) => parameter.size === "one" && (firstSeen(parameter) ?? now) >= since))),
    );
    return flagged.size * 2 > started.size;
};
