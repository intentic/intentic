import { type Fence, fenceAllows, fenceReaches } from "@intentic/sandbox-contract/policy/fence-paths";
import type { PresenceUser, RefsChanged, SystemEvent, TreeChanged } from "@intentic/sandbox-contract/events/system-events";
import type { SandboxMetrics, SessionMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { ORPCError } from "@orpc/server";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { Caller } from "./auth.js";
import { sameEmail } from "./members/member-caller.js";
import { readerView, type SealHold, sealedCard, sealedFrom, readVia } from "./seal-scope.js";
import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { supervisorOf } from "./principal.js";
import { opt } from "../opt.js";
import { EVERYONES } from "@intentic/sandbox-contract/models/board/places";
import type { Reader } from "@intentic/sandbox-contract/schemas/agent-people";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import type { RosterCard } from "../conversations/registry/projection/board-places.js";
import { hearsOf, newsOf } from "./scope/card-news.js";
import { ownSeen } from "./scope/read-markers.js";

// What a caller may see of the fleet, on two independent narrowings. A GUEST sees the conversations they own or
// started and nothing else. A FENCED member — anyone granted areas of the workspace — sees only conversations whose
// own areas are among theirs. Everyone else sees the fleet whole, which is what the board's Everyone/Mine row is for.
// Neither narrowing is a preference: the transcript of someone else's wider conversation is the brain in prose, and
// fencing the files while leaving the transcripts open would be a fence with a door in it.
// Which role cards that same fence hands over is the other half of it, and lives in roles/role-reach.ts
// because it has to resolve area ids to folders, which is a file read this file cannot afford.

// The provenance fields every registry shape carries, which is all this needs to read.
export interface Provenance {
    readonly startedBy?: string | undefined;
    readonly owner?: { readonly email: string } | undefined;
    // The fence the conversation was born with, as area ids. Absent means it was started by someone unfenced.
    readonly areas?: readonly string[] | undefined;
    // Its owner's home conversation, which only that owner and the sandbox's owner see.
    readonly home?: true | undefined;
    // For a review or test an agent opened on its own subagent's work, that agent (principal.ts supervisorOf).
    readonly fresh?: { readonly by?: string | undefined } | undefined;
    // Set while it is private: who reads it (seal-scope.ts). A seal narrows who reads it, never who sees its card.
    readonly seal?: SealHold | undefined;
}

// A registry entry's provenance, read off its latched identity and whoever answers for it now.
export const provenanceOf = ({ identity, social, seal }: Pick<PersistedAgent, "identity" | "social" | "seal">): Provenance => ({
    startedBy: identity.startedBy,
    owner: social.owner,
    areas: identity.areas,
    home: identity.home,
    fresh: identity.fresh,
    seal,
});

// Whether the caller answers for or started it: a guest's whole reach, and whose work a member's own count of what is working reads (attention.routes.ts).
export const theirs = (caller: Caller, agent: Provenance): boolean =>
    (agent.owner !== undefined && sameEmail(agent.owner.email, caller.email)) ||
    (agent.startedBy !== undefined && sameEmail(agent.startedBy, caller.email));

/**
 * Whether a holder's areas cover work born with these: the one rule behind both narrowings that involve a fence —
 * what a fenced member may read of the fleet, and who a conversation may be handed to.
 * Compared as ids, not as the folders behind them, so this stays a synchronous answer every route and every event
 * frame can afford; the area manifest is a file read, and this is asked once per conversation per frame.
 * The cost is conservatism: a member holding `finance` does not see work fenced to a different area that happens to
 * name a folder inside `finance`. It errs toward hiding, never toward showing.
 */
export const areasCover = (holder: readonly string[] | undefined, work: readonly string[] | undefined): boolean => {
    if (holder === undefined) {
        return true;
    }
    const held = new Set(holder);
    return work !== undefined && work.every((area) => held.has(area));
};

const withinFence = (caller: Caller, agent: Provenance): boolean => areasCover(caller.areas, agent.areas);

// Whether the caller is shown this conversation at all: its card on the board, its diff for whoever lands it. Undefined
// identity is the owner's own tool (a panel, loopback), which is shown everything. A home conversation is its owner's own
// chat with the sandbox: the sandbox's owner is shown it, and no other member is (its subagents' work stays on the board
// like anyone's). Whether they may also READ it is `visibleTo`, which a seal narrows.
export const listedTo = (caller: Caller | undefined, agent: Provenance): boolean => {
    if (caller === undefined) {
        return true;
    }
    // A home-only member sees their home and what it started or opened to judge, the sessions its ledger names, and nothing
    // else: the rest of the sandbox is no part of their access (conversations/home/home-conversation.ts).
    if (caller.agents === "home") {
        return ((agent.home === true && theirs(caller, agent)) || supervisorOf(agent) === homeConversationId(caller.email)) && withinFence(caller, agent);
    }
    if ((caller.tier === "guest" || agent.home === true) && caller.tier !== "owner" && !theirs(caller, agent)) {
        return false;
    }
    return withinFence(caller, agent);
};

// Whether the caller may read this conversation: its transcript, its title, anything it said. Everything `listedTo` shows
// them, less a private conversation they are not a reader of (seal-scope.ts), whatever their tier: a seal is the one
// narrowing the sandbox's owner and Full access are held to as well, and a program reads past none.
export const visibleTo = (caller: Caller | undefined, agent: Provenance): boolean => listedTo(caller, agent) && !sealedFrom(caller, agent.seal);

/**
 * A summary as this caller is shown it: whole for a reader, a sealed card for anyone else it is listed to, else nothing.
 * Either way with their own read marker as its `seenAt` and nobody else's (scope/read-markers.ts): the
 * roster's pushes are built once for every listener, and this is where each one becomes a reader's.
 */
export const framedSummary = (caller: Caller | undefined, summary: RosterCard, now: number = Date.now()): AgentSummary | undefined => {
    if (!listedTo(caller, summary)) {
        return undefined;
    }
    const own = ownNotify(caller, ownNews(caller, summary));
    if (own.seal === undefined) {
        return own;
    }
    const via = readVia(caller?.email, own.seal, now);
    return via === undefined ? sealedCard(own, caller) : readerView(own, via);
};

/** The caller as the board's rules read them; no identity is the owner's own tools, whose everything is. */
export const boardReader = (caller: Caller | undefined): Reader => (caller === undefined ? EVERYONES : { email: caller.email, operates: tierAtLeast(caller.tier, "maintainer") });

// What of its news is this reader's to hear, and what it has to tell them now, worked out here from everybody's answers and
// from what was told of it, neither of which crosses the wire (scope/card-news.ts).
const ownNews = (caller: Caller | undefined, summary: RosterCard): AgentSummary => {
    const { told: _told, askedOn: _people, ...marked } = summary;
    const card = ownSeen(caller, marked);
    const reader = boardReader(caller);
    return { ...card, hears: hearsOf(summary, reader), ...opt("news", newsOf(summary, reader, card.seenAt)) };
};

// How much of a conversation reaches a person is their own business: each reader is shown their own answer alone. The
// owner's own tools (no identity) are shown every answer, as they are shown everything.
const ownNotify = (caller: Caller | undefined, summary: AgentSummary): AgentSummary => {
    if (caller === undefined || summary.notify === undefined) {
        return summary;
    }
    const { notify, ...rest } = summary;
    const mine = notify.filter((choice) => sameEmail(choice.email, caller.email));
    return mine.length === 0 ? rest : { ...rest, notify: mine };
};

// The refusal a guest meets on someone else's conversation. Unnamed on purpose: whose it is would say what the guest
// may not know.
export const refuseUnlessVisible = (caller: Caller | undefined, agent: Provenance): void => {
    if (!listedTo(caller, agent)) {
        throw new ORPCError("FORBIDDEN", { message: "not one of your conversations" });
    }
    // One its card is shown to: saying it is private names nothing the card does not already say.
    if (sealedFrom(caller, agent.seal)) {
        throw new ORPCError("FORBIDDEN", { message: "this conversation is private", data: { reason: "sealed" } });
    }
};

// The refusal for the routes that act on a conversation's work rather than its words (its diff, its land, its archive):
// whoever is shown its card may, a private one included.
export const refuseUnlessListed = (caller: Caller | undefined, agent: Provenance): void => {
    if (!listedTo(caller, agent)) {
        throw new ORPCError("FORBIDDEN", { message: "not one of your conversations" });
    }
};

// The sandbox-wide figures whole, a conversation's only when the registry knows it and the caller may see it: which
// agents behind a fence are busy is itself a reading of the work the fence hides. What the hidden ones hold is summed,
// unnamed, into `unattributed.hidden`, so the sessions shown and the rest still add up to the total.
export const framedMetrics = (caller: Caller | undefined, metrics: SandboxMetrics, agentOf: (id: string) => Provenance | undefined): SandboxMetrics => {
    const sessions: Record<string, SessionMetrics> = {};
    const hidden: SessionMetrics[] = [];
    for (const [id, session] of Object.entries(metrics.sessions)) {
        const agent = agentOf(id);
        if (agent !== undefined && listedTo(caller, agent)) {
            sessions[id] = session;
        } else {
            hidden.push(session);
        }
    }
    const framed = { ...metrics, sessions };
    if (hidden.length === 0) {
        return framed;
    }
    const before = metrics.unattributed.hidden === undefined ? [] : [metrics.unattributed.hidden];
    return { ...framed, unattributed: { ...metrics.unattributed, hidden: sumSessions([...before, ...hidden]) } };
};

// Several groups as one: CPU only where one of them has a figure, as a card's own sum (the editor's liveMetrics.ts).
const sumSessions = (sessions: readonly SessionMetrics[]): SessionMetrics => {
    const cpu = sessions.map((session) => session.cpuPercent).filter((each) => each !== undefined);
    return {
        processes: sessions.reduce((sum, session) => sum + session.processes, 0),
        rssBytes: sessions.reduce((sum, session) => sum + session.rssBytes, 0),
        swapBytes: sessions.reduce((sum, session) => sum + (session.swapBytes ?? 0), 0),
        ...opt("cpuPercent", cpu.length === 0 ? undefined : Math.round(cpu.reduce((sum, each) => sum + each, 0) * 10) / 10),
    };
};

// The subagents conversations the caller may see started, as agents.list tells it only of those conversations: a
// subagent's ask and report are its parent's work in prose. One whose parent the registry does not know is nobody's.
export const framedSubagents = (
    caller: Caller | undefined,
    sessions: readonly SubagentSession[],
    agentOf: (id: string) => Provenance | undefined,
): SubagentSession[] =>
    sessions.filter((session) => {
        const parent = agentOf(session.conversationId);
        return parent !== undefined && visibleTo(caller, parent);
    });

// A path batch cut to the caller's own folders. An empty list already means "refetch the whole tree", and that
// refetch is itself fenced, so it rides on unchanged rather than being mistaken for a batch with nothing left in it.
const framedPaths = <T extends { readonly paths: readonly string[] }>(fence: Fence, event: T): T | undefined => {
    if (fence === undefined || event.paths.length === 0) {
        return event;
    }
    const paths = event.paths.filter((path) => fenceAllows(fence, path));
    return paths.length === 0 ? undefined : { ...event, paths };
};

// Repository ids are folder names; a fenced member is told about the ones they hold, and about the ones on the way
// down to them, since a repo above a held folder still explains a change inside it.
const framedRepos = <T extends { readonly repos: readonly string[] }>(fence: Fence, event: T): T =>
    fence === undefined ? event : { ...event, repos: event.repos.filter((repo) => fenceReaches(fence, repo)) };

// Ref moves cut as framedRepos cuts them, still naming whose own refs they were only when the reader is shown every one
// of those conversations: naming one they are not would say it exists. Without the names the reader reads every review
// again, which is never wrong.
const framedRefs = (caller: Caller, fence: Fence, event: RefsChanged, agentOf: (id: string) => Provenance | undefined): RefsChanged => {
    const { conversations, ...framed } = framedRepos(fence, event);
    const shown =
        conversations?.every((id) => {
            const agent = agentOf(id);
            return agent !== undefined && listedTo(caller, agent);
        }) === true;
    return shown ? { ...framed, conversations } : framed;
};

// The tree's changes cut as the tree route cuts the tree itself (workspace-fence.ts): a folder the fence admits keeps
// every entry, one on the way down keeps only the entries leading somewhere, and any other folder is not news.
const framedTree = (fence: Fence, event: TreeChanged): TreeChanged => {
    if (fence === undefined) {
        return event;
    }
    const dirs = event.dirs.flatMap((dir) => {
        if (dir.path !== "" && fenceAllows(fence, dir.path)) {
            return [dir];
        }
        if (dir.path !== "" && !fenceReaches(fence, dir.path)) {
            return [];
        }
        return [{ ...dir, entries: dir.entries.filter((entry) => fenceReaches(fence, entry.path)) }];
    });
    return { ...event, dirs, ...(event.barren === undefined ? {} : { barren: event.barren.filter((path) => fenceReaches(fence, path)) }) };
};

// Who is online is every member's to see; where each tab is (the file it has open, the conversation on its screen) is
// cut like everything else, since a place outside the reader's fence is a reading of the work behind it.
const framedPresence = (caller: Caller, fence: Fence, user: PresenceUser, agentOf: (id: string) => Provenance | undefined): PresenceUser => {
    const { path, sessionId, ...shown } = user;
    const conversation = sessionId === undefined ? undefined : agentOf(sessionId);
    return {
        ...shown,
        ...(path !== undefined && (fence === undefined || fenceAllows(fence, path)) ? { path } : {}),
        ...(sessionId !== undefined && conversation !== undefined && visibleTo(caller, conversation) ? { sessionId } : {}),
    };
};

// What a narrowed caller's event stream carries: the roster cut to the conversations they may see, and no path,
// repository or tab's place they may not. Undefined drops the frame.
// `fence` is the caller's own, resolved once when the stream opens — an area edit revokes the connection, so a frame
// is never filtered against a fence its reader no longer has.
// One rule for every tier including a guest: a guest is always fenced (auth.ts MemberSchema) and reads its own area's
// files, so cutting its frames to that fence is what keeps its tree from going stale behind it.
export const framedEvent = (
    caller: Caller | undefined,
    fence: Fence,
    event: SystemEvent,
    agentOf: (id: string) => Provenance | undefined,
): SystemEvent | undefined => {
    // The cards a progress tick moved are cut like the whole roster, and the frame goes out even with none left: its
    // revision is the next link of the line this reader follows. Cut for the owner's own tools too, which read past
    // every fence but no seal.
    if (event.kind === "agents" || event.kind === "agentsChanged") {
        const now = Date.now();
        return { ...event, agents: event.agents.flatMap((agent) => framedSummary(caller, agent, now) ?? []) };
    }
    if (caller === undefined) {
        return event;
    }
    switch (event.kind) {
        case "presence": {
            return { ...event, users: event.users.map((user) => framedPresence(caller, fence, user, agentOf)) };
        }
        case "treeChanged": {
            return framedTree(fence, event);
        }
        case "workspaceChanged":
        case "derivedChanged": {
            return framedPaths(fence, event);
        }
        // A conversation's own copy is read only by those who may read the conversation (workspace-reads.ts), so what
        // changed in it is said only to them, and only where their fence reaches.
        case "checkoutChanged": {
            const agent = agentOf(event.agent);
            return agent !== undefined && visibleTo(caller, agent) ? framedPaths(fence, event) : undefined;
        }
        case "reposChanged": {
            return framedRepos(fence, event);
        }
        case "refsChanged": {
            return framedRefs(caller, fence, event, agentOf);
        }
        default: {
            return event;
        }
    }
};
