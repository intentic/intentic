import { type AgentHarness, type AgentProvider, withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Services } from "../../composition.js";

// Which account a conversation's turn runs on, in one place. The conversation's profile (`provider`, `harness`,
// `account`, and the session minted on them) is the one truth; a turn, a press, a wake or a queued batch only states
// intent: a provider and harness, and at most an explicit account. Every daemon path that used to decide this for
// itself (the turn decision's latch, the registry's profile write, the resume press, the queue drain) asks here.
//
// An account left undefined is `auto`: nothing on file for this provider, so the credential resolver takes the
// sandbox's one placement (agent/providers/accounts/placement.ts unnamedPlacement), and the session frame then latches
// what served.
// An account filled in from the profile (the turn named none) is the conversation's remembered routing, not a choice
// made for this turn: where it can no longer serve, planning moves the conversation off it (blocked-account.ts).
// Continuing (`continues`) is decided here too, and only here: a client's own idea of the session is no say in it.

/** What a conversation runs on as its record has it; undefined for a conversation not opened yet. */
export interface RoutingProfile {
    readonly provider: AgentProvider;
    readonly harness: AgentHarness;
    readonly account?: string | undefined;
}

/** What a request asks for. Absent provider and harness are the wire's defaults (claude, native). */
export interface RoutingIntent {
    readonly agent?: AgentProvider | undefined;
    readonly harness?: AgentHarness | undefined;
    readonly account?: string | undefined;
}

export interface Routing {
    readonly provider: AgentProvider;
    readonly harness: AgentHarness;
    // Undefined is `auto`: resolved by serviceability where the credential is minted.
    readonly account: string | undefined;
    // Whether the turn runs where the profile's session was minted (same provider, harness and account), the only
    // place that session may be resumed.
    readonly continues: boolean;
}

/**
 * The account a turn runs on: the one it names, else the one the conversation runs on, but only on the provider that
 * account belongs to (another provider's id names nothing there). A harness change keeps it: the account belongs to
 * the provider, not to the loop.
 */
export const routingFor = (profile: RoutingProfile | undefined, intent: RoutingIntent): Routing => {
    const { agent: provider, harness } = withRuntimeDefaults({ agent: intent.agent, harness: intent.harness });
    const held = profile?.provider === provider ? profile.account : undefined;
    const account = intent.account ?? held;
    return {
        provider,
        harness,
        account,
        continues: profile !== undefined && profile.provider === provider && sameLoop(profile, harness) && account === profile.account,
    };
};

// Whether a harness names the loop the profile's session was minted on. Two names for one runtime are one loop: a Kimi or
// Cursor conversation recorded under "claude-code" (before requests were normalized) keeps its session on "native".
export const sameLoop = (profile: RoutingProfile, harness: AgentHarness): boolean =>
    capabilitiesOf(profile.provider, profile.harness).runtime === capabilitiesOf(profile.provider, harness).runtime;

/* A SESSION GOES WITH THE ACCOUNT A PERSON PICKED WHILE A TURN RAN (2026-12-23). A pick made at rest moves the record, so
   the next turn finds its session minted on the account it names (switch-account.ts carriesSession). One made during a
   turn stands beside the record until a turn begins (standing-pick.ts), so the turn that takes it names an account the
   session was not minted on, and would have opened a fresh one for the very same pick. */
interface RoutedEntry {
    readonly profile: RoutingProfile;
    readonly pick?: RoutingProfile | undefined;
}
const carriedByPick = ({ profile, pick }: RoutedEntry, routing: RoutingIntent): boolean =>
    pick?.account !== undefined &&
    pick.provider === profile.provider &&
    sameLoop(profile, pick.harness) &&
    routingFor({ ...profile, account: pick.account }, routing).continues;

// Whether a turn so routed runs on what the conversation's session was minted on, or takes that session along with a pick.
const onItsMinter = (entry: RoutedEntry, routing: RoutingIntent): boolean =>
    routingFor(entry.profile, routing).continues || carriedByPick(entry, routing);

/**
 * The provider session a turn continues, decided here and nowhere else: on a conversation the daemon holds, its own
 * session, and only on the runtime and account that minted it (`routingFor(...).continues`); otherwise none, and the turn
 * opens a fresh session seeded from the record. A `sessionId` a client sent is no say in it: an older editor sends one it
 * worked out itself, which this ignores. Only a conversation not on record yet takes the one it names, since a past
 * session resumed from the history menu has no record.
 *
 * A message that asks for a fresh session (`startFresh`) is the one way to leave a session the runtime could still resume:
 * said on the turn, since a missing `sessionId` says nothing here.
 *
 * Asked of the routing the turn will RUN on, so a turn whose provider is chosen after the caller builds it (a role's
 * or a run role's pin, turn-routing.ts) is judged on that one, not on the default it would have had. A caller that cannot
 * wait for the pin asks the door to decide (`continuing`, turn-doors.ts).
 */
export const sessionFor = (
    services: Pick<Services, "agents" | "conversations">,
    routing: RoutingIntent & { readonly conversationId: string; readonly sessionId?: string | undefined; readonly startFresh?: true | undefined },
): string | undefined => {
    const entry = services.agents.entry(routing.conversationId);
    if (entry === undefined) {
        return routing.sessionId;
    }
    return routing.startFresh !== true && onItsMinter(entry, routing) ? services.conversations.sessionIdOf(routing.conversationId) : undefined;
};

/**
 * The session a run the restart cut had reached, for the turn that goes on from it: the run's own word (`sessionId`, off
 * its journal row), since the entry may never have been given it, and only where that turn runs on what minted it.
 */
export const cutSessionFor = (
    services: Pick<Services, "agents">,
    routing: RoutingIntent & { readonly conversationId: string; readonly sessionId: string },
): string | undefined => {
    const entry = services.agents.entry(routing.conversationId);
    return entry === undefined || onItsMinter(entry, routing) ? routing.sessionId : undefined;
};
