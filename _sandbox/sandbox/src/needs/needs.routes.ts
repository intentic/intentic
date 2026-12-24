import { needsContract } from "@intentic/sandbox-contract/contracts/needs.contract";
import { gateCardOf } from "@intentic/sandbox-contract/policy/guardrails/gate-card";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import type { Caller } from "../auth/auth.js";
import { opt } from "../opt.js";
import { provenTurnOrRefuse } from "../auth/scope/proven-turn.js";
import { NeedRefusal } from "../seams/gates/need-refusal.js";
import type { Needs } from "./needs.js";
import { isOwnerRevoke, revokeGrant, standingGrants, type StandingGrantsDeps } from "./standing-grants.js";

// The needs door: the agent's CLIs raise and withdraw on the agent token, naming their
// conversation by the header every agent CLI sends, believed only with its turn's proof (auth/scope/proven-turn.ts); a
// person lists and answers what they may see of the fleet. (2026-11-24) A shell naming no conversation still raises one
// in the one live turn, which only puts a question to a person, but no longer lists, withdraws or closes that turn's.

export interface NeedsRoutesDeps {
    readonly needs: Needs;
    // The yeses those needs left standing, reviewed and taken back from Needs you.
    readonly grants: StandingGrantsDeps;
    // Whether this caller may see a conversation, by the fleet's own rule (auth/fleet-scope.ts).
    readonly visible: (caller: Caller | undefined, conversationId: string) => boolean;
    // Whether the request's own bearer clears the maintainer floor (auth/owner-gates.ts `isMaintainerBearer`), handed to the
    // need as `Answerer.maintainer` for a kind that asks (host-power): the route's floor admits machine credentials too.
    readonly maintains: (headers: Headers) => Promise<boolean>;
    // Whether it holds the Secrets right, for the need that right decides (`Answerer.keepsSecrets`).
    readonly keepsSecrets: (headers: Headers) => Promise<boolean>;
}

const STATUS: Readonly<Record<NeedRefusal["code"], "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "BAD_REQUEST">> = {
    not_found: "NOT_FOUND",
    not_yours: "FORBIDDEN",
    forbidden: "FORBIDDEN",
    closed: "CONFLICT",
    invalid: "BAD_REQUEST",
};

// A refusal the needs service worded, as the route's answer; anything else is a fault and goes through as one.
const answered = async <T>(work: Promise<T>): Promise<T> => {
    try {
        return await work;
    } catch (error) {
        if (error instanceof NeedRefusal) {
            throw new ORPCError(STATUS[error.code], { message: error.message });
        }
        throw error;
    }
};

export const createNeedsRoutes = ({ needs, grants, visible, maintains, keepsSecrets }: NeedsRoutesDeps) => {
    const i = implement(needsContract).$context<OrpcContext>();
    const conversationOf = (context: OrpcContext): string | undefined => provenTurnOrRefuse(context.headers);
    // Another conversation's needs are not a stamp-less shell's to read or take back, the one live turn's included.
    const owningTurn = (context: OrpcContext): string => {
        const conversationId = conversationOf(context);
        if (conversationId === undefined) {
            throw new ORPCError("FORBIDDEN", { message: "This shell names no conversation (INTENTIC_TURN_OWNER is unset): run it from the turn's own shell." });
        }
        return conversationId;
    };
    // A change to a phone's rules is asked of whoever manages the phone, and often from the private conversation of the
    // person they hold: its card is theirs to read and answer, the conversation behind it is not.
    const askedOf = (need: Need, caller: Caller | undefined): boolean => need.subject.kind === "phone-rules" && caller !== undefined && tierAtLeast(caller.tier, "maintainer");
    const readable = (need: Need, caller: Caller | undefined): boolean => visible(caller, need.conversationId) || askedOf(need, caller);
    // A need of a conversation the caller cannot see reads as no need at all, as that conversation does.
    const seen = async (id: string, context: OrpcContext): Promise<Need> => {
        const need = await needs.get(id);
        if (need === undefined || !readable(need, context.identity)) {
            throw new ORPCError("NOT_FOUND", { message: `No need is named "${id}".` });
        }
        return need;
    };
    return {
        ask: i.ask.handler(({ input, context, signal }) =>
            needs.ask({ raise: input, conversationId: conversationOf(context), signal: signal ?? new AbortController().signal }),
        ),
        // The header is the caller's to write: a member reads only the needs of a conversation they may see.
        mine: i.mine.handler(async ({ context }) => {
            const conversationId = conversationOf(context);
            if (conversationId === undefined || (context.identity !== undefined && !visible(context.identity, conversationId))) {
                return { needs: [] };
            }
            return { needs: [...(await needs.mine(conversationId))] };
        }),
        withdraw: i.withdraw.handler(({ input, context }) => answered(needs.withdraw(input.id, owningTurn(context)))),
        done: i.done.handler(({ input, context }) => answered(needs.done(input.id, owningTurn(context), input.how))),
        list: i.list.handler(async ({ input, context }) => ({
            // An editor from before a gate's ask was a need asks for none, and draws it as its card alone.
            needs: (await needs.list(input)).filter((need) => (input.asks === true || gateCardOf(need) === undefined) && readable(need, context.identity)),
        })),
        answer: i.answer.handler(async ({ input, context }) => {
            const { subject } = await seen(input.id, context);
            // The Secrets right lets a person below Full access through this door (needs.contract.ts) for a stack's secrets alone.
            if (subject.kind !== "deploy" && context.identity !== undefined && !tierAtLeast(context.identity.tier, "maintainer")) {
                throw new ORPCError("FORBIDDEN", { message: "Only the owner, or someone with Full access, answers this." });
            }
            const vouched = async (asked: boolean, holds: (headers: Headers) => Promise<boolean>): Promise<true | undefined> =>
                asked && (await holds(context.headers)) ? true : undefined;
            return answered(
                needs.answer(input.id, input.answer, {
                    email: context.identity?.email,
                    ...opt("maintainer", await vouched(true, maintains)),
                    ...opt("keepsSecrets", await vouched(subject.kind === "deploy", keepsSecrets)),
                }),
            );
        }),
        // The release's own door: below the operating tier, so the approvers its gate names may reach it, and only for a
        // release, whose own rule then admits exactly them (kinds/release-need.ts `mayAnswer`).
        release: i.release.handler(async ({ input, context }) => {
            const need = await seen(input.id, context);
            if (need.subject.kind !== "release") {
                throw new ORPCError("BAD_REQUEST", { message: "Only a release is answered here; a maintainer answers the rest." });
            }
            const answer = input.answer === "release" ? ({ kind: "release" } as const) : ({ kind: "decline" } as const);
            return answered(needs.answer(input.id, answer, { email: context.identity?.email }));
        }),
        provideSecret: i.provideSecret.handler(async ({ input, context }) => {
            await seen(input.id, context);
            return answered(needs.provide(input.id, input.value, { email: context.identity?.email }, { keepOn: input.keepOn, hosts: input.hosts }));
        }),
        // As visible as the conversations they widened, like the needs that made them.
        grants: i.grants.handler(async ({ context }) => {
            const { conversations, ...ownerWide } = await standingGrants(grants);
            return { conversations: conversations.filter((conversation) => visible(context.identity, conversation.conversationId)), ...ownerWide };
        }),
        revokeGrant: i.revokeGrant.handler(async ({ input, context }) => {
            // An owner-wide yes names no conversation, so there is no fleet to be hidden from: the route's floor is the gate.
            if (isOwnerRevoke(input)) {
                if (!(await revokeGrant(grants, input))) {
                    throw new ORPCError("NOT_FOUND", { message: `Nothing like that is allowed: "${input.kind === "stack" ? `${input.stack} on ${input.device}` : input.what}" is not one of the standing ${input.kind} yeses.` });
                }
                return { ok: true } as const;
            }
            if (!visible(context.identity, input.conversationId) || !(await revokeGrant(grants, input))) {
                throw new ORPCError("NOT_FOUND", { message: `Nothing like that is allowed to this conversation: "${input.what}" is not one of its ${input.kind} grants.` });
            }
            return { ok: true } as const;
        }),
    };
};
