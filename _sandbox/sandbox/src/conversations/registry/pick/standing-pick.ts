import type { AgentPick } from "@intentic/sandbox-contract/schemas/agent-pick";
import { AgentHarnessSchema, AgentProviderSchema, withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import type { ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { z } from "zod";
import type { HeldTurn } from "../../../agent/run/turn/holds/held-turn.js";
import { opt } from "../../../opt.js";
import type { ConversationTurn } from "../../../seams/turn-starter.js";
import type { PersistedAgent, StoredProfile } from "../agents-store.js";
import { settingsOf } from "./profile-settings.js";
import { routingFor, sameLoop } from "../routing.js";

/* WHAT A PERSON PICKED FOR THE NEXT TURN STANDS ON THE CONVERSATION'S ENTRY UNTIL A TURN BEGINS (`agent.pick`,
   2026-12-23). A pick made while a turn ran was refused, or lived in the window that made it until that window sent its
   next message, so a wake, a queued message or another window ran on what the person had already moved off. The next turn,
   whoever starts it, now runs on the pick for whatever it does not itself name (onStandingPick), a re-run nobody
   re-pointed goes where the pick says (pickedRouting, cutTurnOnPick), and the turn that begins spends it.

   A turn spends only the pick it was routed past: routing awaits (a role's model, a sign-in), and a pick made between that
   and the turn's `begin` would otherwise be cleared by a turn that never read it. So the turn carries the `at` of the pick
   it saw (`TurnInput.pick`), and `begin` clears that one alone (agents-registry.ts openedEntry). */

export const StandingPickSchema = z.object({
    provider: AgentProviderSchema,
    harness: AgentHarnessSchema,
    model: z.string().optional(),
    effort: z.string().optional(),
    account: z.string().optional(),
    // When it was made, and what names it: never the same for two picks of one conversation (standingAt).
    at: z.number(),
});
export type StandingPick = z.infer<typeof StandingPickSchema>;

/** A pick as the entry keeps it, later than the one it replaces, so `at` tells the two apart within one millisecond. */
export const standingAt = ({ agent, harness, model, effort, account }: AgentPick, before: StandingPick | undefined, now: number): StandingPick => ({
    provider: agent,
    harness,
    ...opt("model", model),
    ...opt("effort", effort),
    ...opt("account", account),
    at: Math.max(now, (before?.at ?? 0) + 1),
});

/** The pick as it goes out on the card and on the wire. */
export const pickOf = ({ provider, harness, model, effort, account }: StandingPick): AgentPick => ({
    agent: provider,
    harness,
    ...opt("model", model),
    ...opt("effort", effort),
    ...opt("account", account),
});

/** What the next turn that names nothing runs on: the record, with what a person picked since over it. */
export const nextProfile = ({ profile, pick }: Pick<PersistedAgent, "profile" | "pick">): StoredProfile =>
    pick === undefined ? profile : settingsOf(profile, pickOf(pick));

const named = (value: string | undefined): string | undefined => (value === undefined || value === "" ? undefined : value);

// A follow-up naming no provider, model or account continues on the conversation's own, never on the wire's default: the
// Android app names none after the first message, so until 2026-12-24 each of its follow-ups went to Claude.
const onRecord = <T extends ConversationTurn>(turn: T, next: StoredProfile): T => ({
    ...turn,
    agent: next.provider,
    harness: turn.harness ?? next.harness,
    ...opt("model", next.model),
    ...opt("effort", turn.effort ?? next.effort),
});

/**
 * A turn on the pick for whatever it does not itself name, and on the conversation's own model and effort where the pick
 * names none on the provider it runs on, as a wake is (agents-store.ts conversationProfile). A model and an account mean
 * something only on their own provider, so a turn naming another provider takes nothing of the pick; one naming a model or
 * an account and no provider is on the wire's default, as any turn is. An account it takes is the person's hand pick,
 * whoever starts the turn, so it is tried even where the records call it spent (spent-door.ts handPicked). Idempotent.
 */
export const onStandingPick = <T extends ConversationTurn>(turn: T, entry: Pick<PersistedAgent, "profile" | "pick"> | undefined): T => {
    const { pick: _seen, ...sent } = turn;
    if (entry === undefined) {
        return sent as T;
    }
    const next = nextProfile(entry);
    const [asked, paying] = [named(turn.model), named(turn.account)];
    if (entry.pick === undefined) {
        // A turn for a role runs on what the role pins, decided past here.
        const namesNone = turn.agent === undefined && asked === undefined && paying === undefined && turn.runRole === undefined;
        return (namesNone ? onRecord(sent as T, next) : sent) as T;
    }
    const { pick } = entry;
    const provider = turn.agent ?? (asked === undefined && paying === undefined ? pick.provider : withRuntimeDefaults({}).agent);
    if (provider !== pick.provider) {
        return { ...sent, pick: { at: pick.at } } as T;
    }
    const model = asked ?? next.model;
    const taken = pick.account !== undefined && (paying === undefined || (paying === pick.account && turn.accountPicked === true));
    return {
        ...sent,
        agent: provider,
        harness: turn.harness ?? pick.harness,
        ...opt("model", model),
        ...opt("effort", turn.effort ?? (model === next.model ? next.effort : undefined)),
        ...(taken ? { account: pick.account, accountPicked: true } : {}),
        pick: { at: pick.at, ...(taken ? { account: true } : {}) },
    } as T;
};

/**
 * Where a held turn goes again when nobody says otherwise: where a press naming the pick would send it, on the account
 * the record holds where the pick names none. The session goes with a move between accounts of one provider, as it does
 * for a pick made at rest (switch-account.ts carriesSession), unless the hold offers a choice of ways on, whose own
 * answer decides (handoff-way.ts handoffFor). Undefined while no pick stands.
 */
export const pickedRouting = (entry: Pick<PersistedAgent, "profile" | "pick"> | undefined, held: HeldTurn): ResumeRouting | undefined => {
    if (entry?.pick === undefined) {
        return undefined;
    }
    const picked = pickOf(entry.pick);
    return {
        ...picked,
        ...opt("account", routingFor(entry.profile, picked).account),
        ...opt("accountPicked", picked.account === undefined ? undefined : true),
        ...opt("carry", held.handoff === undefined ? true : undefined),
    };
};

/**
 * A turn the daemon sends again by its own copy (one a restart cut, one its own cap ended), on the pick made while it
 * ran: the copy names what the turn ran on, which is nobody's word for the next one. Its session goes along only where
 * the pick keeps its provider and loop.
 */
export const cutTurnOnPick = <T extends ConversationTurn>(turn: T, pick: StandingPick | undefined): T => {
    if (pick === undefined) {
        return turn;
    }
    const { agent, harness, model, effort, thinking, fast, account, accountPicked: _picked, sessionId, resumeAt, ...rest } = turn;
    const ran = withRuntimeDefaults({ agent, harness });
    const copied: StoredProfile = {
        provider: ran.agent,
        harness: ran.harness,
        ...opt("model", model),
        ...opt("effort", effort),
        ...opt("thinking", thinking),
        ...opt("fast", fast),
        ...opt("account", account),
    };
    const { provider, ...next } = settingsOf(copied, pickOf(pick));
    const keeps = provider === ran.agent && sameLoop(copied, next.harness);
    return {
        ...rest,
        agent: provider,
        ...next,
        ...opt("accountPicked", pick.account === undefined ? undefined : true),
        ...(keeps ? { ...opt("sessionId", sessionId), ...opt("resumeAt", resumeAt) } : {}),
    } as unknown as T;
};
