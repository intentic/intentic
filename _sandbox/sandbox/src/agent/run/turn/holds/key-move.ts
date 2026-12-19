import { canonicalHarness, endpointIdOf, isTrialProvider, loopOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { keyProviderFor } from "@intentic/sandbox-contract/models/key-providers";
import { sameRelease } from "@intentic/sandbox-contract/models/model-order";
import { NATIVE_PROVIDERS, type NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import { type AgentHarness, type AgentProvider, withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../../composition.js";
import { carryingOn } from "../../../../conversations/actor/conversation-holdings.js";
import { waitingOf } from "../../../../conversations/actor/conversation-queue.js";
import type { HeldRecord } from "../../../../conversations/actor/conversation-state.js";
import type { Ending } from "../../../../conversations/registry/agents-store.js";
import type { RoutedTurn } from "../../../../seams/turn-starter.js";
import { accountReachAllows } from "../../../../secrets/credential-reach.js";
import { judgedOnLoop, moveTarget, pinGroups } from "../../../providers/accounts/placement.js";
import { principalsOfTurn } from "../../decide/turn-facts.js";
import { requestOf } from "../queued-message.js";

/* A CHAT ITS API KEY REFUSED GOES ON BY ITSELF ON THE SIGN-IN THE KEY IS FILED UNDER. An API key that runs out of
   credit, is revoked, or was never pasted refuses every turn (`key-refused`, error-frames.ts), but the conversation's
   record still names the key, so every turn the sandbox started after it went to the same key and was refused again:
   on 2026-12-19 a chat whose Anthropic key ran dry at 15:31 had two subagent reports turned away (15:48, 16:06), while
   Opus 5.5 was ready on three of the owner's Claude sign-ins.

   The decision reads only the conversation's own record and the sign-in's live state, nothing remembered about the key
   elsewhere: a key topped up again is never held against another chat, and this one moves only while its last turn is
   the key's refusal. It moves where all of these hold:
   - the conversation's last turn ended refused by its key (`key-refused`);
   - the turn names the provider the conversation runs on, so it asks for nothing new. A person who picks the key again
     after the move names a provider the conversation is no longer on, and is sent where they picked;
   - the key is a vendor's own (key-providers.ts `beside`), filed under a sign-in this sandbox knows;
   - that sign-in lists the same model (sameRelease) and has an account the conversation's people may use with room
     for it (the move rule, placement.ts moveTarget; for a sign-in the gateway pins per request, one it would pin to).
   The turn then names the sign-in with no account, so placement picks the account as for any turn, and its `begin`
   rewrites the conversation's record, which tells the switch as a row (turn-switch.ts). The session is fresh, seeded
   from the record: no session crosses providers.

   Only from a key onto its sign-in, never back: per-token billing is something a person chooses, not a fallback. */

/** Where a turn its conversation's key refused goes instead: the sign-in, on its own loop and spelling of the model. */
export interface KeyMove {
    readonly from: AgentProvider;
    readonly agent: NativeProvider;
    readonly harness: AgentHarness;
    readonly model: string;
}

// The ending a key's refusal leaves (error-frames.ts keyOutOfCreditFrame, deadKeyFrame, keyMissingFrame).
const keyRefused = (ending: Ending | undefined): boolean => ending?.kind === "failed" && ending.code === "key-refused";

/** The sign-in an API key's endpoint is filed under, read off its base URL as the picker reads it (providers.routes.ts). */
const signInOfKey = async (services: Pick<Services, "capabilities">, provider: AgentProvider): Promise<NativeProvider | undefined> => {
    const id = endpointIdOf(provider);
    if (id === undefined || isTrialProvider(provider)) {
        return undefined;
    }
    const endpoint = (await services.capabilities.list()).find((capability) => capability.id === id);
    const beside = endpoint?.kind === "endpoint" ? keyProviderFor(endpoint.config.baseUrl)?.beside : undefined;
    return NATIVE_PROVIDERS.find((native) => native === beside);
};

// Whether the sign-in has room for the model on this loop on an account `allows` admits: the move rule's destination,
// or, where the gateway pins each request (a routed subscription), an account it would pin to that can serve.
const serves = async (services: Services, provider: NativeProvider, model: string, harness: AgentHarness, allows: (account: string) => boolean): Promise<boolean> => {
    const judged = await judgedOnLoop(services, provider, harness, model);
    if (judged === undefined) {
        return (await pinGroups(services, provider, model, allows)).serving.length > 0;
    }
    return (await moveTarget(services, provider, model, judged.filter((row) => allows(row.id)))) !== undefined;
};

const moveOf = async (services: Services, turn: RoutedTurn & { readonly conversationId: string }): Promise<KeyMove | undefined> => {
    const entry = services.agents.entry(turn.conversationId);
    const named = turn.model ?? entry?.profile.model;
    if (entry === undefined || !keyRefused(entry.ending) || entry.profile.provider !== turn.agent || named === undefined || named === "") {
        return undefined;
    }
    const signIn = await signInOfKey(services, turn.agent);
    if (signIn === undefined) {
        return undefined;
    }
    const listed = (await services.providerCatalogs[signIn].models()).models.flatMap((option) => (option.helperOnly === undefined ? [option.id] : []));
    const model = sameRelease(listed, named);
    if (model === undefined) {
        return undefined;
    }
    // The loop the key ran on, spelled as the sign-in spells it; its own default where it offers no such loop.
    const harness = canonicalHarness(signIn, loopOf(turn.agent, turn.harness));
    const reach = await services.accountReach(...principalsOfTurn(turn));
    const allowed = await serves(services, signIn, model, harness, (account) => accountReachAllows(reach, signIn, account));
    return allowed ? { from: turn.agent, agent: signIn, harness, model } : undefined;
};

/**
 * The move a turn on a conversation its API key refused takes (see above), or undefined to leave it where it was routed.
 * A read that fails leaves it too: the key then answers for itself, as it would have.
 */
export const keyMoveFor = async (services: Services, turn: RoutedTurn & { readonly conversationId: string }): Promise<KeyMove | undefined> => {
    try {
        return await moveOf(services, turn);
    } catch (error) {
        services.logger.warn({ err: error, conversationId: turn.conversationId, provider: turn.agent }, "key move: the sign-in could not be read, the turn stays on its key");
        return undefined;
    }
};

/** The turn moved onto the sign-in: its provider, loop and model, no account (placement picks one) and no session. */
export const movedOffKey = <T extends RoutedTurn>(
    turn: T,
    move: KeyMove,
): Omit<T, "agent" | "harness" | "model" | "account" | "accountPicked" | "sessionId" | "resumeAt"> & Pick<KeyMove, "agent" | "harness" | "model"> => {
    const { account: _account, accountPicked: _picked, sessionId: _session, resumeAt: _cut, agent: _key, harness: _loop, model: _model, ...rest } = turn;
    return { ...rest, agent: move.agent, harness: move.harness, model: move.model };
};

/**
 * The turn as it goes: moved off the key onto its sign-in where the move above applies, else as it was routed. Asked by
 * every door a conversation's own turns start through (turn-resume.ts startConversationTurn, turn-doors.ts `run`), after
 * routing and before the session is chosen.
 */
export const offRefusedKey = async <T extends RoutedTurn & { readonly conversationId: string }>(services: Services, turn: T) => {
    const move = await keyMoveFor(services, turn);
    if (move === undefined) {
        return turn;
    }
    services.logger.info({ conversationId: turn.conversationId, from: move.from, to: move.agent, model: move.model }, "turn moved off a refused API key onto its sign-in");
    return movedOffKey(turn, move);
};

/**
 * Lets go what a key's refusal held, in every conversation the move above now takes elsewhere: the person's words handed
 * back to the queue (turn-admission.ts handBack) and the turn the sandbox kept at the door (a subagent's report, a
 * watch's wake), each sent on the sign-in, named outright so neither can go back to the key. Without this they waited
 * for a press nobody knew to make, and the press re-sent them to the key.
 */
export const releaseKeyHolds = async (
    services: Services,
    now: number,
    sendKept: (held: HeldRecord, routing: Pick<KeyMove, "agent" | "harness" | "model">) => Promise<void>,
): Promise<void> => {
    for (const { conversationId } of services.conversations.refused()) {
        const [first] = waitingOf(services.conversations.queued(conversationId));
        if (first === undefined || !keyRefused(services.agents.entry(conversationId)?.ending)) {
            continue;
        }
        const move = await keyMoveFor(services, withRuntimeDefaults({ ...requestOf(first), conversationId }));
        if (move === undefined) {
            continue;
        }
        const ids = waitingOf(services.conversations.queued(conversationId)).map((item) => item.id);
        services.logger.info({ conversationId, messages: ids.length, from: move.from, to: move.agent }, "resume pass: words a refused API key held go on its sign-in");
        await carryingOn(services.conversations, conversationId, "account", async () => {
            services.conversations.send(conversationId, { kind: "queue-released", routing: { agent: move.agent, harness: move.harness, model: move.model }, ids }, now);
            await services.turns.drain(conversationId);
        });
    }
    for (const { conversationId, record } of services.conversations.stranded()) {
        if (record.reason !== "door" || record.fired || !keyRefused(services.agents.entry(conversationId)?.ending)) {
            continue;
        }
        const move = await keyMoveFor(services, withRuntimeDefaults(record.input));
        if (move === undefined) {
            continue;
        }
        services.logger.info({ conversationId, from: move.from, to: move.agent }, "resume pass: a turn a refused API key turned away goes on its sign-in");
        await sendKept(record, move);
    }
};
