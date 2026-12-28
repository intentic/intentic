import { errorMessage } from "@intentic/base/errors";
import { parseJsonWith } from "@intentic/base/json";
import {
    HELD_STATUS_FIELD,
    RUNNER_FLEET_CONVERSATION_HEADER,
    RUNNER_FLEET_DOOR_HEADER,
    RUNNER_FLEET_MOVE_HERE,
    RUNNER_FLEET_SENDER_TURN_HEADER,
    RunnerFleetNotPlacedSchema,
    type RunnerFleetWrite,
    runnerFleetUrl,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Context } from "hono";
import { z } from "zod";
import { type AppEnv, personOfRequest } from "../../app-env.js";
import type { Services } from "../../composition.js";
import type { LiveTaint } from "../../guard/turn-taint.js";
import { opt } from "../../opt.js";
import { provesOwner } from "../../seams/workload-stamp.js";
import type { RunnerIdentity } from "../runner-identity.js";

/* A RUNNER'S TURN READS THE FLEET AT ITS PARENT (2026-11-22). Its `agents ls|find|show|bundle` reach this daemon, which
   holds only the turns this runner ran: asked here, a session on a runner could not see what any other conversation did,
   nor this one's own turns that ran at the parent, and could not help with the rest of the work. The parent holds every
   record, so a read a proven turn makes is asked of the parent's fleet door (runner-fleet.routes.ts) for its conversation,
   and answered as the parent answered. A conversation the parent did not place here, a person at this runner, a shell
   naming no turn, and a parent too old to have the door are all read here, as before.
   AND WRITES THERE (2026-12-08). `agents message|resume|loop|continue` stayed here, so every one a runner's turn made
   named a conversation this runner had never heard of: "No conversation answers to" its own parent and siblings, from
   six subagents on omen in one day. The same proven turn's writes go to the same door, sent as that conversation; a
   message's `--wait` parks at the parent, whose link is given the wait and a minute more. */

// A search across a large fleet takes a while; a parent past this is one to say is not answering.
const FLEET_READ_TIMEOUT_MS = 60_000;
// A write that does not wait (a message steered or a turn opened, a press of Continue, a loop started) is answered well
// within this, admission included, as a children tool's plain call is (agent/subagents/waiting/parent-forward.ts).
const FLEET_WRITE_TIMEOUT_MS = 300_000;
// One a person may be asked about first: the longest a call is held for them (guard/queue/queued-asks.ts), and a minute.
const FLEET_ASKED_TIMEOUT_MS = 600_000;
// A message's wait: its default and ceiling (fleet-writes.ts), and how long past it the parent is given to answer.
const WAIT_DEFAULT_S = 600;
const WAIT_MAX_S = 1800;
const ANSWER_MARGIN_MS = 60_000;

/** What a door of the parent's says to one ask. */
export type ParentDoorAnswer =
    | { readonly kind: "answered"; readonly status: number; readonly body: string }
    // The parent placed no such conversation on this runner: it is this runner's own, served here.
    | { readonly kind: "not-placed" }
    // The parent has no door for this (an older build), or refused this runner's token: served here, as before it existed.
    | { readonly kind: "no-door"; readonly status: number }
    | { readonly kind: "unreachable"; readonly message: string };

/** A write asked of the parent: the body the shell sent, how long the parent has, and a message's sender turn. */
export interface ParentFleetWriteAsk {
    readonly body: string;
    readonly timeoutMs: number;
    // RUNNER_FLEET_SENDER_TURN_HEADER's value: what the sending turn had taken in, as this runner read it.
    readonly senderTurn?: string | undefined;
}

/** One fleet read asked of the parent, or a write with `write`: `rest` is the path after `/fleet` with its query. */
export type ParentFleetCall = (rest: string, conversationId: string, signal?: AbortSignal, write?: ParentFleetWriteAsk) => Promise<ParentDoorAnswer>;

/** What a door of the parent's says as it starts to answer: its response, the body still to read, or why there is none. */
export type OpenedDoor = { readonly kind: "opened"; readonly response: Response } | Exclude<ParentDoorAnswer, { readonly kind: "answered" }>;

export interface ParentDoorAsk {
    readonly url: string;
    // The header only that door answers with.
    readonly door: string;
    readonly signal?: AbortSignal | undefined;
    readonly body?: string;
    readonly headers?: Record<string, string>;
}

/** One ask of a door of the parent's, for `conversationId`, its answer handed on unread: an answer too large to hold. */
export const openParentDoor = async (identity: RunnerIdentity, conversationId: string, ask: ParentDoorAsk): Promise<OpenedDoor> => {
    try {
        const response = await fetch(ask.url, {
            headers: { authorization: `Bearer ${identity.token}`, [RUNNER_FLEET_CONVERSATION_HEADER]: conversationId, ...ask.headers },
            ...(ask.signal === undefined ? {} : { signal: ask.signal }),
            ...(ask.body === undefined ? {} : { method: "POST", body: ask.body }),
        });
        if (response.headers.get(ask.door) === null) {
            await response.body?.cancel();
            // A proxy's 502 or a daemon that cannot read its enrollments is a parent not answering, not one without the door.
            return response.status >= 500 ? { kind: "unreachable", message: `it answered ${response.status}` } : { kind: "no-door", status: response.status };
        }
        if (response.status !== 404) {
            return { kind: "opened", response };
        }
        const body = await response.text();
        return parseJsonWith(body, RunnerFleetNotPlacedSchema) === undefined
            ? { kind: "opened", response: new Response(body, { status: response.status, headers: response.headers }) }
            : { kind: "not-placed" };
    } catch (error) {
        return { kind: "unreachable", message: errorMessage(error) };
    }
};

const HeldRefusalSchema = z.looseObject({ [HELD_STATUS_FIELD]: z.number().int().min(300).max(599) });

// An answer read whole, as the parent gave it: one held open while the parent worked on it came over a 200 begun with
// spaces, and says in its body the status it would have had (http/held-answer.ts).
const answeredWith = (status: number, body: string): ParentDoorAnswer => {
    const refusal = body.startsWith(" ") ? parseJsonWith(body, HeldRefusalSchema) : undefined;
    if (refusal === undefined) {
        return { kind: "answered", status, body };
    }
    const { [HELD_STATUS_FIELD]: held, ...rest } = refusal;
    return { kind: "answered", status: held, body: JSON.stringify(rest) };
};

/** One ask of a door of the parent's, for `conversationId`, read whole within `timeoutMs`. */
export const askParentDoor = async (identity: RunnerIdentity, conversationId: string, ask: ParentDoorAsk & { readonly timeoutMs: number }): Promise<ParentDoorAnswer> => {
    const timeout = AbortSignal.timeout(ask.timeoutMs);
    const unanswered = (message: string): ParentDoorAnswer => ({
        kind: "unreachable",
        message: timeout.aborted ? `no answer in ${Math.round(ask.timeoutMs / 1000)}s` : message,
    });
    const opened = await openParentDoor(identity, conversationId, { ...ask, signal: ask.signal === undefined ? timeout : AbortSignal.any([ask.signal, timeout]) });
    if (opened.kind !== "opened") {
        return opened.kind === "unreachable" ? unanswered(opened.message) : opened;
    }
    try {
        return answeredWith(opened.response.status, await opened.response.text());
    } catch (error) {
        return unanswered(errorMessage(error));
    }
};

export const parentFleetCall =
    (identity: RunnerIdentity): ParentFleetCall =>
    (rest, conversationId, signal, write) =>
        askParentDoor(identity, conversationId, {
            url: runnerFleetUrl(identity.parentUrl, rest),
            door: RUNNER_FLEET_DOOR_HEADER,
            timeoutMs: write?.timeoutMs ?? FLEET_READ_TIMEOUT_MS,
            signal,
            ...(write === undefined
                ? {}
                : { body: write.body, headers: { "content-type": "application/json", ...opt(RUNNER_FLEET_SENDER_TURN_HEADER, write.senderTurn) } }),
        });

export type FleetRelayDeps = Pick<Services, "runnerParent" | "logger">;

// A path as this runner's shell saw it, made workspace-relative by this runner's own layout (fleet-overlap.ts indexedPath,
// which the fleet routes hand in).
export type WorkspaceRelative = (path: string) => string;

// The read's path after `/fleet` and its query, as the parent's door takes it. `on` is a link of this runner's, which the
// parent does not have; `touching` is made workspace-relative here, where the parent's reader leaves a relative path as
// it is.
const parentRest = (url: URL, relative: WorkspaceRelative): string => {
    const query = new URLSearchParams(url.searchParams);
    query.delete("on");
    const touching = query.get("touching");
    if (touching !== null && touching !== "") {
        query.set("touching", relative(touching));
    }
    const search = query.toString();
    return `${url.pathname.slice("/fleet".length)}${search === "" ? "" : `?${search}`}`;
};

const json = (body: string, status: number): Response => new Response(body, { status, headers: { "content-type": "application/json" } });

// Marked as the parent's answer, so the `agents` command says the paths it prints (a worktree, a record) are on the
// parent's machine, not this one, where a turn looking for them would find nothing.
const AnswerObjectSchema = z.record(z.string(), z.unknown());
const fromParent = (body: string): string => {
    const parsed = parseJsonWith(body, AnswerObjectSchema);
    return parsed === undefined ? body : JSON.stringify({ ...parsed, answeredBy: "parent" });
};

// The parent's fleet and the conversation a turn here proves it is, where that turn's fleet is the parent's: a turn the
// parent may have placed here, never a person at this runner nor a shell naming no turn or none it proves (turn-reader.ts).
const relayedTurn = (services: FleetRelayDeps, c: Context<AppEnv>): { readonly fleet: ParentFleetCall; readonly named: string } | undefined => {
    const fleet = services.runnerParent.current?.fleet;
    if (fleet === undefined || personOfRequest(c) !== undefined) {
        return undefined;
    }
    const named = c.req.header("x-intentic-conversation");
    return named === undefined || named === "" || !provesOwner(named, c.req.header("x-intentic-turn-proof")) ? undefined : { fleet, named };
};

// The parent's answer as this daemon gives it, or undefined to answer here; `unreachable` words a parent that did not answer.
const relayedAnswer = (services: FleetRelayDeps, named: string, answer: ParentDoorAnswer, unreachable: (why: string) => string): Response | undefined => {
    switch (answer.kind) {
        case "answered":
            return json(fromParent(answer.body), answer.status);
        case "not-placed":
            return undefined;
        case "no-door":
            services.logger.warn(
                { conversationId: named, status: answer.status },
                "runner: the parent has no fleet door for runners (an older build) or refused this runner's token, so the fleet is answered here",
            );
            return undefined;
        case "unreachable":
            // Never this runner's few conversations in its place: a partial fleet read as the whole is what this replaced.
            return json(JSON.stringify({ ok: false, message: unreachable(answer.message) }), 502);
    }
};

/** A fleet read made on a runner, answered by its parent; undefined to read it here. */
export const relayFleetToParent = async (services: FleetRelayDeps, c: Context<AppEnv>, relative: WorkspaceRelative): Promise<Response | undefined> => {
    const url = new URL(c.req.url);
    const turn = relayedTurn(services, c);
    if (turn === undefined || !url.pathname.startsWith("/fleet")) {
        return undefined;
    }
    const answer = await turn.fleet(parentRest(url, relative), turn.named, c.req.raw.signal);
    return relayedAnswer(
        services,
        turn.named,
        answer,
        (why) =>
            `This conversation runs on a runner, and the fleet's records are in the sandbox it runs for, which did not answer (${why}). Ask again once it is back: this runner holds only the turns it ran itself.`,
    );
};

const WaitAskSchema = z.looseObject({ wait: z.boolean().optional(), timeoutSeconds: z.number().optional() });

// How long the parent has for a write: a message's wait, clamped as the parent clamps it, and a margin; else a plain write's.
export const writeDeadlineMs = (write: RunnerFleetWrite, body: string): number => {
    if (write !== "/message") {
        return FLEET_WRITE_TIMEOUT_MS;
    }
    // A body that is not JSON is the parent's to refuse, in its own words, well within this.
    const asked = parseJsonWith(body, WaitAskSchema) ?? {};
    if (asked.wait !== true && asked.timeoutSeconds === undefined) {
        return FLEET_WRITE_TIMEOUT_MS;
    }
    return Math.min(Math.max(1, asked.timeoutSeconds ?? WAIT_DEFAULT_S), WAIT_MAX_S) * 1000 + ANSWER_MARGIN_MS;
};

// The sender's own turn as RUNNER_FLEET_SENDER_TURN_HEADER carries it, or undefined to leave it off: none to read.
export const senderTurnHeader = (turn: LiveTaint | undefined): string | undefined =>
    turn === undefined ? undefined : encodeURIComponent(JSON.stringify(opt("source", turn.source)));

/**
 * A fleet write made on a runner, done by its parent as the conversation the turn proves it is; undefined to do it here.
 * `senderTurn` reads that turn's taint here, where it runs, for a message the parent judges by it (fleet-message.ts).
 */
export const relayFleetWriteToParent = async (
    services: FleetRelayDeps,
    c: Context<AppEnv>,
    write: RunnerFleetWrite,
    senderTurn?: (conversationId: string) => LiveTaint | undefined,
): Promise<Response | undefined> => {
    const turn = relayedTurn(services, c);
    if (turn === undefined) {
        return undefined;
    }
    const body = await c.req.text();
    const ask: ParentFleetWriteAsk = { body, timeoutMs: writeDeadlineMs(write, body), senderTurn: senderTurnHeader(senderTurn?.(turn.named)) };
    const answer = await turn.fleet(write, turn.named, c.req.raw.signal, ask);
    return relayedAnswer(
        services,
        turn.named,
        answer,
        (why) =>
            `This conversation runs on a runner, and the conversations it names are in the sandbox it runs for, which did not answer (${why}). Whether it was done there is not known: \`agents show\` says, once it is back.`,
    );
};

/**
 * A turn's ask for its own conversation to come off this runner, put to the parent, which books it and does it once the
 * turn has ended (loops/asked-move.ts); undefined where the parent placed no such conversation here or has no such door.
 */
export const relayMoveToParent = async (
    services: FleetRelayDeps,
    ask: { readonly conversationId: string; readonly why: string; readonly turn: LiveTaint | undefined; readonly signal: AbortSignal },
): Promise<Response | undefined> => {
    const { conversationId, why } = ask;
    const answer = await services.runnerParent.current?.fleet?.(RUNNER_FLEET_MOVE_HERE, conversationId, ask.signal, {
        body: JSON.stringify({ why }),
        timeoutMs: FLEET_ASKED_TIMEOUT_MS,
        senderTurn: senderTurnHeader(ask.turn),
    });
    return answer === undefined
        ? undefined
        : relayedAnswer(services, conversationId, answer, (unanswered) => `The sandbox this runner works for did not answer (${unanswered}), so the move may not be booked: ask again.`);
};
