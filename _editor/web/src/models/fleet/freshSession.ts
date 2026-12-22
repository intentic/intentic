import type { AgentCommand } from "@intentic/sandbox-contract/events/requests";
import { FRESH_KINDS, type FreshKind } from "@intentic/sandbox-contract/schemas/agent";
import { t } from "@intentic/ui/i18n";
import { agentDisplayTitle } from "../agent-status/agentStatus-meta";
import { turnWorking } from "../agent-status/agentStatus-standing";
import { ensureProviderCommands } from "../conversations/accounts/useChat-catalog";
import { draftConversation, openAgentConversation } from "../conversations/panel/useChat-reveal";
import { summonChat } from "../conversations/run/summon";
import type { Conversation } from "../conversations/session/conversation";
import type { SendLater } from "../conversations/drafts/sendLater";
import { providerCommands } from "../providers/providerCatalog";
import { reviewCommandOf } from "../providers/reviewCommands";
import { revealConversation } from "./agentActions";
import type { FleetAgent } from "./useAgents-fleet";
import { CHECK_KINDS, type CheckKind } from "./freshKinds";

// A FRESH SESSION ON AN AGENT'S WORK: a new chat that opens on that work as it stands now, with none of the conversation
// that produced it (schemas/agent.ts FreshOfSchema). It is how a review or a test judges the work rather than the
// reasoning behind it, which is how each harness's own reviewer runs (Claude Code's /code-review in a forked subagent,
// Codex's /review in a thread of its own). The daemon hangs it under the origin's card and lands its edits back into the
// origin's work; a review's or a test pass's closing report reaches the origin by itself at each turn's end, which fixes
// what it left open (child-report.ts reportsTo), and ChatReviewCard's Fix sends a chosen finding there again by hand.
//
// The ask goes into a composer, never straight out: the reader picks the model, a review level or a target, or writes
// their own ask, and presses Send. On work whose turn is still live, a review or a test pass is offered too, its Send
// booked for that turn's end (canScheduleFresh), and the press books it rather than starting it.

// What each kind opens with: each harness's own reviewer by the name its `/` list publishes (reviewCommands.ts), else the
// ask in words; a test pass in words; the reader's own ask empty.
export const freshDraft = (kind: FreshKind, commands: readonly AgentCommand[]): string => {
    if (kind === `review`) {
        const command = reviewCommandOf(commands);
        return command === undefined ? t(`agents.freshSession.reviewInWords`) : `/${command} `;
    }
    return kind === `test` ? t(`agents.freshSession.testInWords`) : ``;
};

// The list the composer's `/` popover reads (useChat-view's availableCommands): the conversation's own, else its
// provider's, fetched first where nothing is known yet.
const commandsOf = async (conversation: Conversation): Promise<readonly AgentCommand[]> => {
    if (conversation.availableCommands.value.length > 0) {
        return conversation.availableCommands.value;
    }
    const provider = conversation.selection.provider.value;
    // allow(silent-catch): a list nobody could fetch leaves the ask in words, which every harness answers
    await ensureProviderCommands(provider).catch(() => undefined);
    return providerCommands.value[provider] ?? [];
};

// Whether a fresh session of `kind` can be started on this card's work: its own private copy here (the daemon cuts the new
// one from it and lands back into it; a runner's copy is on another machine) and not filed away. A check (a review, a test
// pass) also needs something in it to look at, and never runs on a fresh session itself, so a review of a review never
// stacks a second level under one card; the reader's own ask is a new agent starting from that copy, which takes any.
// A check also waits for the work to hold still: started while a turn is still writing, it would judge a half-made copy,
// and so would one started while the turn is parked on a question, a permission or a plan, which is the same turn not
// yet finished. A check asked for then is booked for that turn's end instead (canScheduleFresh).
const MOVING: ReadonlySet<FleetAgent["status"]> = new Set([`running`, `stopping`, `resuming`, `landing`, `awaiting`]);
export const canStartFresh = (
    agent: Pick<FleetAgent, "archivedAt" | "fresh" | "branch" | "runner" | "diff" | "sandboxId" | "status">,
    kind: FreshKind = `review`,
): boolean =>
    agent.sandboxId === undefined &&
    agent.archivedAt === undefined &&
    agent.branch !== undefined &&
    agent.runner === undefined &&
    (kind === `ask` || (agent.fresh === undefined && !MOVING.has(agent.status) && (agent.diff?.files ?? 0) > 0));

// A check BOOKED ON WORK STILL BEING MADE: a code review or a test pass asked for while the card's turn is still live (a
// question or a permission parked on it included). It cannot start now, since it would judge a half-made copy, so it is
// booked to start the moment that turn rests with work to look at (AgentTurn.sendAfterTurn): finished clean, not stopped
// on a question, a failure or an open checklist, and with no land in between. The daemon holds it, so it starts whether
// or not anybody is watching, and the review's report reaches the work's own conversation as any review's does. Not
// before the card has a copy of its own to cut from, and never for the reader's own ask, which takes any copy now.
export const canScheduleFresh = (
    agent: Pick<FleetAgent, "archivedAt" | "fresh" | "branch" | "runner" | "sandboxId"> & Parameters<typeof turnWorking>[0],
    kind: FreshKind = `review`,
): boolean =>
    kind !== `ask` &&
    agent.sandboxId === undefined &&
    agent.archivedAt === undefined &&
    agent.branch !== undefined &&
    agent.runner === undefined &&
    agent.fresh === undefined &&
    (turnWorking(agent) || agent.status === `awaiting`);

/** Whether a fresh session of `kind` on this card's work is booked for its turn's end rather than started now. */
export const freshAfterTurn = (agent: Parameters<typeof canScheduleFresh>[0] & Parameters<typeof canStartFresh>[0], kind: FreshKind): boolean =>
    !canStartFresh(agent, kind) && canScheduleFresh(agent, kind);

/** Every kind a fresh session on this card's work could be, now or after its turn, in the strip's own order. */
export const freshKindsOf = (agent: Parameters<typeof freshAfterTurn>[0]): FreshKind[] =>
    FRESH_KINDS.filter((kind) => canStartFresh(agent, kind) || canScheduleFresh(agent, kind));

/** A kind as a press offering it says it: "Code review", or "Code review after this turn" on work still being made. */
export const freshKindLabel = (agent: Parameters<typeof freshAfterTurn>[0], kind: FreshKind): string =>
    kind !== `ask` && freshAfterTurn(agent, kind) ? t(`agents.freshSession.kindAfterTurn.${kind}`) : t(`agents.freshSession.kind.${kind}`);

// The booking a check on work still being made goes with: after the origin's turn, not its land.
const afterTurnOf = (origin: Pick<FleetAgent, "id">): SendLater => ({ kind: `after`, conversationId: origin.id, turn: true });

// Whether the draft's send is still the booking the strip put there for this origin: one the reader re-timed is theirs.
const stripBooked = (conversation: Conversation, originId: string): boolean => {
    const later = conversation.sendLater.value;
    return later?.kind === `after` && later.turn === true && later.conversationId === originId;
};

// The draft's send for `kind`: booked for the origin's turn's end while that turn still works, else as it goes now, and
// a booking the reader chose themselves left alone.
const bookFreshSend = (conversation: Conversation, origin: FleetAgent | undefined, kind: FreshKind): void => {
    if (origin !== undefined && freshAfterTurn(origin, kind)) {
        if (conversation.sendLater.value === undefined || stripBooked(conversation, origin.id)) {
            conversation.sendLater.value = afterTurnOf(origin);
        }
        return;
    }
    const pending = conversation.pendingFreshOf.value;
    if (pending !== undefined && stripBooked(conversation, pending.conversationId)) {
        conversation.sendLater.value = undefined;
    }
};

// The title the new chat opens with, so the board names it by what it is for rather than by `/code-review`.
const freshTitle = (kind: FreshKind, origin: FleetAgent): string | null =>
    kind === `ask` ? null : t(`agents.freshSession.title.${kind}`, { title: agentDisplayTitle(origin) });

// Opens a new chat on `origin`'s work with the kind's ask in its composer. The role and project ride across, since
// the daemon cuts the new copy from the origin's own repos; the model is the composer's, the reader's to change.
export const draftFreshSession = async (origin: FleetAgent, kind: FreshKind): Promise<void> => {
    const conversation = draftConversation();
    conversation.isolated.value = true;
    conversation.pendingForkOf.value = undefined;
    conversation.pendingFreshOf.value = { conversationId: origin.id, kind };
    conversation.selection.apply({ kind: `set`, picks: { actsAs: origin.actsAs, startIn: origin.startIn } });
    conversation.title.value = freshTitle(kind, origin);
    bookFreshSend(conversation, origin, kind);
    conversation.draft.value = freshDraft(kind, await commandsOf(conversation));
    summonChat({ kind: `reveal`, verb: `show`, entries: [conversation], focus: conversation.conversationId, caret: true });
    revealConversation(conversation);
};

// A fresh session's findings, put in its origin's composer after whatever the reader already wrote there: the agent that
// made the work is the one that knows which findings hold. Never sent: the reader presses Send.
export const draftInOrigin = (origin: FleetAgent, text: string): void => {
    const conversation = openAgentConversation(origin);
    const draft = conversation.draft.value.trim();
    conversation.draft.value = draft === `` ? text : `${draft}\n\n${text}`;
    summonChat({ kind: `reveal`, verb: `show`, entries: [conversation], focus: conversation.conversationId, caret: true });
    revealConversation(conversation);
};

// Whether the composer still holds only what the strip put there: a draft the reader wrote over is theirs, and switching
// the kind or the provider never replaces it.
const untouched = (draft: string, templates: readonly string[]): boolean => draft.trim() === `` || templates.some((template) => template.trim() === draft.trim());

// Another kind for the session not yet sent: its ask replaces the draft only while the draft is still the strip's.
export const switchFreshKind = async (conversation: Conversation, origin: FleetAgent | undefined, kind: FreshKind): Promise<void> => {
    const pending = conversation.pendingFreshOf.value;
    if (pending === undefined || pending.kind === kind) {
        return;
    }
    const commands = await commandsOf(conversation);
    const before = conversation.draft.value;
    bookFreshSend(conversation, origin, kind);
    conversation.pendingFreshOf.value = { ...pending, kind };
    if (untouched(before, [freshDraft(pending.kind, commands)])) {
        conversation.draft.value = freshDraft(kind, commands);
    }
    if (origin !== undefined && (conversation.title.value === null || conversation.title.value === freshTitle(pending.kind, origin))) {
        conversation.title.value = freshTitle(kind, origin);
    }
};

// The provider changed under a draft the strip wrote: its reviewer may answer to another name (`/code-review`, `/review`).
export const refreshFreshDraft = async (conversation: Conversation, previous: readonly AgentCommand[]): Promise<void> => {
    const pending = conversation.pendingFreshOf.value;
    if (pending === undefined) {
        return;
    }
    const commands = await commandsOf(conversation);
    if (untouched(conversation.draft.value, [freshDraft(pending.kind, previous)])) {
        conversation.draft.value = freshDraft(pending.kind, commands);
    }
};

// Back to an ordinary new chat: the link goes, and the strip's own ask with it unless the reader made it theirs.
export const unlinkFresh = async (conversation: Conversation): Promise<void> => {
    const pending = conversation.pendingFreshOf.value;
    if (pending === undefined) {
        return;
    }
    const commands = await commandsOf(conversation);
    // The booking on the origin's turn goes with the link: an ordinary chat has no such turn to wait for.
    if (stripBooked(conversation, pending.conversationId)) {
        conversation.sendLater.value = undefined;
    }
    conversation.pendingFreshOf.value = undefined;
    if (untouched(conversation.draft.value, [freshDraft(pending.kind, commands)])) {
        conversation.draft.value = ``;
    }
    conversation.title.value = null;
};

// WHAT A CARD SAYS OF THE CHECKS ON ITS WORK: one marker per kind of check that has looked at it (a code review, a test
// pass, any kind added later), the latest of each, read off the fleet. None is asked for and none gates anything: a card
// nobody checked says nothing about it. A fresh session's check outranks a review the agent ran in its own chat, which
// had read how the work was made; any goes stale once the work changed after it began.
export interface CheckMarker {
    readonly kind: CheckKind;
    // The conversation it ran in: a fresh session under the card, or the card's own for a review it ran on itself.
    readonly by: string;
    readonly own: boolean;
    // Findings and clean come from a reviewer's findings card; done is a check that answered in prose.
    readonly state: `running` | `findings` | `clean` | `done` | `failed`;
    readonly findings?: number;
    readonly open?: number;
    readonly stale: boolean;
}

const changedSince = (origin: Pick<FleetAgent, "proof">, at: number): boolean => origin.proof !== undefined && origin.proof.at > at;

const tallied = (tally: NonNullable<FleetAgent[`review`]>): Pick<CheckMarker, `state` | `findings` | `open`> =>
    tally.findings === 0 ? { state: `clean` } : { state: `findings`, findings: tally.findings, open: tally.open };

// A fleet's fresh sessions by whose work they are on, sorted out once per fleet: every card drawn asks for its own, and
// looking through the whole fleet for each was cards times conversations at every word the daemon sends (2026-12-22).
const byOrigin = new WeakMap<readonly FleetAgent[], ReadonlyMap<string, readonly FleetAgent[]>>();
const freshOn = (origin: FleetAgent, fleet: readonly FleetAgent[]): readonly FleetAgent[] => {
    let sorted = byOrigin.get(fleet);
    if (sorted === undefined) {
        sorted = Map.groupBy(
            fleet.filter((agent) => agent.fresh !== undefined),
            (agent) => agent.fresh!.of,
        );
        byOrigin.set(fleet, sorted);
    }
    return sorted.get(origin.id) ?? [];
};

// The latest fresh session of this kind on the origin's work that has run at all (a first message still held says
// nothing yet), as a marker.
const freshCheck = (origin: FleetAgent, fleet: readonly FleetAgent[], kind: CheckKind): CheckMarker | undefined => {
    const latest = freshOn(origin, fleet)
        .filter((agent) => agent.fresh?.kind === kind && agent.archivedAt === undefined)
        .filter((agent) => turnWorking(agent) || (agent.turns ?? 0) > 0)
        .toSorted((a, b) => (b.fresh?.at ?? 0) - (a.fresh?.at ?? 0))[0];
    if (latest?.fresh === undefined) {
        return undefined;
    }
    const base = { kind, by: latest.id, own: false, stale: changedSince(origin, latest.fresh.at) };
    if (turnWorking(latest)) {
        return { ...base, state: `running`, stale: false };
    }
    if (latest.review !== undefined) {
        return { ...base, ...tallied(latest.review) };
    }
    return { ...base, state: latest.status === `error` || latest.failure !== undefined ? `failed` : `done` };
};

export const checksOf = (origin: FleetAgent, fleet: readonly FleetAgent[]): CheckMarker[] =>
    CHECK_KINDS.flatMap((kind): CheckMarker[] => {
        const fresh = freshCheck(origin, fleet, kind);
        if (fresh !== undefined) {
            return [fresh];
        }
        // A review the agent ran in its own chat (a typed /code-review), marked as its own.
        const own = kind === `review` ? origin.review : undefined;
        return own === undefined ? [] : [{ kind, by: origin.id, own: true, stale: changedSince(origin, own.at), ...tallied(own) }];
    });
