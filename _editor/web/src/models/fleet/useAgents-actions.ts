import type { AgentStopAnswer, AgentSummary, LeftOpen, LeftOpenAnswer } from "@intentic/sandbox-contract/schemas/agents";
import type { TurnBreak, TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import { useDevice } from "@intentic/ui";
import { embedded } from "../../app/environments/nativeApp";
import { here, page } from "../../lib/routes/links";
import { navigation } from "../../workbench/navigation/navigation";
import { standingFrom, unregistered } from "../agent-status/agentStatus-standing";
import { useChat } from "../conversations/run/useChat";
import { agentTabOf, type AgentTabSeed } from "../conversations/panel/useChat-reveal";
import { summonChat } from "../conversations/run/summon";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { aimedFromHere, awayAt, whenAnswering } from "../../client/sandbox/wake/sandboxAway";
import { uuid } from "../../lib/uuid";
import { agentById, type FleetAgent } from "./useAgents-fleet";
import { optimistic, optimisticMany, underClaim } from "./useAgents-provisional";
import { isSealed, sealedTitle } from "../agent-status/sealView";
import { markSeen, registry } from "./useAgents-registry";

// What one card can be told to do: per-agent writes (rename, posture override, resend, disarm a watch) and opening its
// chat. Each write is drawn from the press (useAgents-provisional.optimistic) and gives way to the daemon's answer.

// The open tab's title moves first; a card with no registry entry has no roster write, only a best-effort post covering
// the send-to-first-roster-frame window.
export const rename = async (id: string, title: string): Promise<void> => {
    const trimmed = title.trim();
    const conversation = useChat().conversations.value.find((candidate) => candidate.conversationId === id);
    const previousTitle = conversation?.title.value ?? null;
    if (conversation !== undefined) {
        conversation.title.value = trimmed;
    }
    const post = (): Promise<AgentSummary> => sandboxRpc.agents.rename({ id, title: trimmed });
    if (!registry.value.some((agent) => agent.id === id)) {
        // allow(silent-catch): an unfiled conversation has no entry to rename yet; the title stays on its tab.
        void post().catch(() => undefined);
        return;
    }
    try {
        // A person's own words stand whole: what the naming pass read in the old ones goes with them.
        await optimistic(id, { title: trimmed, titleShort: undefined, titleAction: undefined }, post);
    } catch (error) {
        if (conversation !== undefined) {
            conversation.title.value = previousTitle;
        }
        throw error;
    }
};

// Sets or clears (null: inherit the sandbox setting) whether this agent's clean turns auto-land or wait for a Land.
export const setAutoLand = (id: string, autoLand: boolean | null): Promise<void> =>
    optimistic(id, { autoLand: autoLand ?? undefined }, () => sandboxRpc.agents.autoLand({ id, autoLand }));

// Sets or clears (null: follow the sandbox-wide policy) this conversation's answer for one ending; a write about one
// dead turn rather than a settings call, and reachable from the board, where stranded cards are usually read.
export const setBreakPolicy = (id: string, ending: TurnBreak, policy: TurnBreakPolicy | null): Promise<void> =>
    optimistic(id, policyPatch(ending, policy ?? undefined), () => sandboxRpc.agents.breakPolicy({ id, ending, policy }));

// Sets or clears (null: follow the conversation that started it, or the sandbox) whether its turns proceed without
// stopping for a go-ahead; read as each turn is planned, so it holds from the next one.
export const setProceed = (id: string, proceed: boolean | null): Promise<void> =>
    optimistic(id, { proceedWithoutAsking: proceed ?? undefined }, () => sandboxRpc.agents.proceed({ id, proceed }));

// Keeps this conversation, and what it starts, off one AI account (`provider:account`), or lets it back on; read as each
// turn is placed, so it holds from the next one.
export const setAvoidAccount = (id: string, account: string, avoid: boolean): Promise<void> => {
    const others = (agentById(id)?.avoidAccounts ?? []).filter((key) => key !== account);
    const avoidAccounts = avoid ? [...others, account] : others;
    return optimistic(id, { avoidAccounts: avoidAccounts.length === 0 ? undefined : avoidAccounts }, () => sandboxRpc.agents.avoidAccount({ id, account, avoid }));
};

// Sets aside items of what a turn's closing said it left undone (AgentSummary.leftOpen), by id, each with how it was
// answered. Drawn without them at once; the daemon's answer brings the card's lane with it.
export const setAsideLeftOpen = (id: string, held: LeftOpen, answers: ReadonlyMap<string, LeftOpenAnswer>): Promise<void> => {
    const [first, ...rest] = held.items.filter((item) => !answers.has(item.id));
    const box = aimedFromHere(undefined);
    return optimistic(id, { leftOpen: first === undefined ? undefined : { ...held, items: [first, ...rest] } }, async () => {
        // Off the card at the press; told to a sandbox that is away once it answers, as the message that goes with it is.
        if (awayAt(undefined)) {
            await whenAnswering(box);
        }
        return sandboxRpc.agents.setAsideLeftOpen({ id, items: [...answers.keys()], answers: Object.fromEntries(answers) }, { context: { at: box() } });
    });
};

// Puts the auto-approve mark on, or takes it off, several conversations in one write (sandbox-contract
// schemas/auto-approve.ts): from then on their permission cards, and their subagents', settle as allowed without asking.
// Drawn as their own mark at once; a card that only follows its parent's is put right by the daemon's answer.
export const setAutoApprove = (ids: readonly string[], on: boolean): Promise<void> =>
    optimisticMany(
        ids,
        { autoApprove: on ? `own` : undefined },
        async () => (await sandboxRpc.agents.autoApprove({ ids: [...ids], on })).agents,
    );

// Keeps this conversation's prompt cache warm until `until`, or stops (null); the daemon shortens `until` to what it can keep, so only a stop is drawn before it answers.
export const setKeepWarm = (id: string, until: number | null): Promise<void> =>
    optimistic(id, until === null ? { keepWarm: undefined } : {}, () => sandboxRpc.agents.keepWarm({ id, until }));

// The echo narrowed to what the ending's field can hold: an answer that ending cannot take echoes as inherit, which is
// what the daemon refuses it as too.
const policyPatch = (ending: TurnBreak, policy: TurnBreakPolicy | undefined): Partial<AgentSummary> => {
    // Named rather than "anything but retry": the answers grew (`resume`, a memory kill's), and a limit takes none of them.
    if (ending === `limit`) {
        return { limitPolicy: policy === `wait` || policy === `resend` || policy === `move` ? policy : undefined };
    }
    if (ending === `memory`) {
        return { memoryPolicy: policy === `wait` || policy === `resend` ? policy : undefined };
    }
    // A memory kill takes its own two answers, never the stop ladder's, though the turn it holds reads as stopped.
    if (ending === `memoryKill`) {
        return { memoryKillPolicy: policy === `wait` || policy === `resume` ? policy : undefined };
    }
    const retry = policy === `retry` || policy === `wait` ? policy : undefined;
    return ending === `outage` ? { outagePolicy: retry } : { stopPolicy: retry };
};

// Sends a stranded turn again by re-running it, rather than appending a "carry on" message. The card runs from the
// press and goes back where it was if the daemon answers that it holds no such turn.
export const resumeHeldTurn = (id: string): Promise<void> =>
    underClaim(id, undefined, `turn`, async () => {
        await sandboxRpc.agent.resume({ conversationId: id });
    });

// What a stop answered (2026-11-23): whether anything stopped, and why not when nothing did (it had already ended, or the
// runner it runs on is out of reach). Never an error: a caller stopping several things goes on to the next.
export interface StopOutcome {
    readonly stopped: boolean;
    readonly stopReason?: string;
}

// The write, its answer kept for the caller beside the card it brings. What stops may be all that kept the card in Active,
// so its lane is read off the patch until the answer says it.
const stopWrite = async (id: string, patch: Partial<AgentSummary>, write: () => Promise<AgentStopAnswer>): Promise<StopOutcome> => {
    let outcome: StopOutcome = { stopped: true };
    await optimistic(id, { ...patch, board: undefined }, async () => {
        const answer = await write();
        outcome = answer.stopReason === undefined ? { stopped: answer.stopped } : { stopped: answer.stopped, stopReason: answer.stopReason };
        return answer;
    });
    return outcome;
};

// Disarms outside conditions this conversation is parked on: all of them, or the one named. Drawn from the press, since
// dropping the watches is what moves the card out of Active.
export const stopWatching = (id: string, watchId?: string): Promise<StopOutcome> => {
    const held = agentById(id)?.watches ?? [];
    const kept = watchId === undefined ? [] : held.filter((watch) => watch.id !== watchId);
    // An empty array is not absence: the registry reads absence as "never watched", which would redraw the card.
    // The daemon's reading goes with them until it says again, so the card is read by the watches it still holds.
    return stopWrite(id, { watches: kept.length > 0 ? kept : undefined, awaitingWake: undefined }, () => sandboxRpc.agents.stopWatching({ id, watchId }));
};

// Ends a command this conversation left running (a server handed over, a build it waits on). Drawn from the press as
// stopping, with the watch its exit would have woken the chat through gone, since the daemon disarms that first.
export const stopJob = (id: string, jobId: string): Promise<StopOutcome> => {
    const agent = agentById(id);
    const job = agent?.jobs?.find((entry) => entry.id === jobId);
    const jobs = agent?.jobs?.map((entry) => (entry.id === jobId ? { ...entry, stoppedBy: `person` as const, watch: undefined, handed: undefined } : entry));
    const watches = agent?.watches?.filter((watch) => watch.id !== job?.watch);
    return stopWrite(
        id,
        { ...(jobs === undefined ? {} : { jobs }), ...(agent?.watches === undefined ? {} : { watches: watches !== undefined && watches.length > 0 ? watches : undefined }) },
        () => sandboxRpc.agents.stopJob({ id, jobId }),
    );
};

// Opens or focuses an agent's tab and marks it seen; takes just the identity fields so registry cards and client-only
// draft cards both route through it.
export const agentSeed = (
    agent: Pick<
        FleetAgent,
        | "id"
        | "provider"
        | "harness"
        | "sessionId"
        | "title"
        | "account"
        | "model"
        | "effort"
        | "thinking"
        | "fast"
        | "actsAs"
        | "status"
        | "branch"
        | "sandboxId"
        | "attention"
        | "watches"
        | "failureCode"
        | "limitResetsAt"
        | "limitHeld"
        | "next"
        | "seal"
        | "ran"
    >,
): AgentTabSeed => ({
    id: agent.id,
    provider: agent.provider,
    harness: agent.harness,
    // Where this card stands, carried so the chat lands in the same lane in a window whose roster hasn't answered
    // for the agent yet.
    standing: standingFrom(agent),
    // The box the card came from, so a tab for an agent in another sandbox is addressed there rather than asked of this
    // daemon.
    sandboxId: agent.sandboxId,
    branch: agent.branch,
    // A client-only card (a draft, a refused send, an unfiled turn) is not a registered conversation; claiming so here
    // erases the card under the click and pins the empty tab open past the focus-leave sweep.
    registered: !unregistered(agent.status),
    sessionId: agent.sessionId,
    ran: agent.ran,
    // Never the title of a conversation sealed from the reader, which its tab calls what it is (sealView.ts).
    title: isSealed(agent) ? sealedTitle() : agent.title,
    account: agent.account,
    // The settings this agent's turns ran under, so the composer describes this agent, not the last pick made
    // elsewhere.
    model: agent.model,
    effort: agent.effort,
    thinking: agent.thinking,
    fast: agent.fast,
    actsAs: agent.actsAs,
});

// Opening a card is a summons, not a store call, since the chat panel showing it may be another window's. A plain click
// is a look (`peek`), swept the moment you point elsewhere; anything more deliberate says `keep`, the default.
export const open = (agent: Parameters<typeof agentSeed>[0], mode: "peek" | "keep" = `keep`): void => {
    const seed = agentSeed(agent);
    summonChat({ kind: `reveal`, verb: `show`, entries: [agentTabOf(seed)], focus: seed.id, caret: false, peek: mode === `peek` });
    markSeen(agent.id);
};

// A conversation named by id rather than pressed on its card (a session the metrics panel lists), opened the way its
// card would. One the roster no longer carries (archived) opens by its session, the same door the board and the rail
// use for a conversation no card stands for.
export const openById = (conversationId: string, title?: string): void => {
    const agent = agentById(conversationId);
    if (agent !== undefined) {
        open(agent);
        return;
    }
    const tab = uuid();
    summonChat({
        kind: `reveal`,
        verb: `show`,
        entries: [{ conversationId: tab, sessionRef: conversationId, ...(title === undefined ? {} : { title }) }],
        focus: tab,
        caret: false,
    });
};

// The navigation half of a summons: a phone has no docked panel, so the agent's own screen is where the summoned chat
// shows (the Android app's own screen for it, however wide the device). Local only, since a background window navigating
// itself would yank the route from under whoever returns to it.
export const revealConversation = (conversation: { readonly conversationId: string }): void => {
    if (embedded() || useDevice().mobile.value) {
        void navigation().push(here(page.agent(conversation.conversationId)));
    }
};

// A press that opens a chat from a page that is not the board (an ask, a run in a list, another agent's notice): `open`
// and where it shows. `open` alone pointed a panel no phone draws, so until 2026-12-26 those presses did nothing there.
export const show = (agent: Parameters<typeof agentSeed>[0], mode: "peek" | "keep" = `keep`): void => {
    open(agent, mode);
    revealConversation({ conversationId: agent.id });
};
export const showById = (conversationId: string, title?: string): void => {
    openById(conversationId, title);
    revealConversation({ conversationId });
};
