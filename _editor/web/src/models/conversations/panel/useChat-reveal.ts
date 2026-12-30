import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { looksDrawn } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentStanding } from "../../agent-status/agentStatus-standing";
import { seedComposer } from "../drafts/composerBinding";
import { holdsOffer } from "../drafts/offeredWords";
import type { TurnBooking } from "../drafts/sendLater";
import { drawsChat } from "../run/chatEcho";
import { startsIsolated } from "../run/turnDefaults";
import { Conversation } from "../session/conversation";
import { onlyStart } from "../session/picks/severalStarts";
import type { StoredTab } from "../tabs/tabSnapshot";
import {
    active,
    claimColumnBeside,
    closePane,
    collapsePanes,
    conversations,
    focusComposer,
    restoreTab,
    setActive,
    setConversations,
    setPanes,
    takeClosed,
} from "../tabs/useChat-tabs";
import { standingOf, untouched, untouchedDraft } from "../tabs/tabFacts";
import { fetchTranscript, hydrateOnce, sessions } from "../run/useChat-sessions";
import { uuid } from "../../../lib/uuid";

// One verb set every summons applies identically in every window: outside surfaces hand what to show to summon.ts,
// which runs this and broadcasts it; the panel's own controls call these store verbs directly.
// - show: this chat as the whole panel; other panes collapse.
// - focus: this chat in the focused column; other panes stand.
// - beside: this chat in a new column, right of the focused pane.
// - panes: exactly this set, side by side, in this order.
// - unpane: give the chat's column back.
export type RevealVerb = `show` | `focus` | `beside` | `panes` | `unpane`;

// A chat in whatever form the summoning surface holds it: a live Conversation, a StoredTab (also the wire shape between
// windows), or a session reference whose conversationId the summoner mints so every window agrees on identity.
export type RevealEntry = Conversation | StoredTab | { readonly conversationId: string; readonly sessionRef: string; readonly title?: string };

export interface Reveal {
    readonly verb: RevealVerb;
    readonly entries: readonly RevealEntry[];
    // Which entry has focus, by the summoner's conversationId; resolves to an already-open tab under another id.
    readonly focus: string;
    // Puts the caret in the composer, for a press that means to start typing.
    readonly caret: boolean;
    // Marks only newly created tabs as a peek (swept once focus leaves); already-open tabs keep their standing.
    readonly peek?: boolean;
    // The focused chat's first turn, for the window drawing the chat to send (summon.ts); only that window acts on
    // it, so a summons every window applies still starts exactly one turn.
    readonly deliver?: string;
    // What that turn waits for, when the window that composed it found its allowance spent: the chat's window books it
    // for the reopen (TurnClient.schedule) rather than sending it into a refusal.
    readonly deliverAt?: TurnBooking | undefined;
}

// The transcript round-trip behind a session entry, off the reveal's synchronous path.
const loadSession = async (conversation: Conversation, sessionRef: string): Promise<void> => {
    try {
        const restored = await fetchTranscript(conversation, sessionRef);
        if (restored !== undefined) {
            // A past conversation, its session armed to resume; unlike a replay, this seeds the chat's identity too,
            // since the tab it lands in is a fresh one.
            conversation.transcript.restoreMessages(restored);
            // History-menu sessions live in the main tree's session namespace; resuming one in a worktree would miss it.
            conversation.isolated.value = false;
            conversation.selection.apply({ kind: `resumeHistory`, sessionId: sessionRef });
            conversation.activeModel.value = null;
        }
    } finally {
        conversation.transcript.loading.value = false;
    }
};

// What a summons tells a chat this window already has open: the fleet's own answers about it, which the tab holds
// only as long as nothing better arrives.
const adoptTab = (existing: Conversation, entry: StoredTab): void => {
    // Marks the agent as fleet-known so an opened card doesn't reappear on the board as a phantom draft.
    if (entry.registered) {
        existing.registered.value = true;
        existing.isolated.value = entry.isolated;
    }
    // The card's account of where the agent stands; an entry without one (a history row, a restored tab) leaves
    // whatever this chat already held rather than blanking it.
    if (entry.standing !== undefined) {
        existing.standing.value = entry.standing;
    }
    // Re-opening re-hydrates even an already-shown tab, since it may be a stub from a dead attach; skipped while
    // streaming, since the tab IS the stream.
    if (!existing.turn.streaming.value) {
        hydrateOnce(existing);
    }
};

// Resolves one entry to the open Conversation it means in this window, matching by id or by shown session so a repeated
// summons focuses the existing tab instead of minting a twin. New conversations go into `additions`.
const resolveEntry = (entry: RevealEntry, additions: Conversation[]): Conversation => {
    const opened = [...conversations.value, ...additions];
    const byId = opened.find((conversation) => conversation.conversationId === entry.conversationId);
    if (entry instanceof Conversation) {
        if (byId !== undefined) {
            return byId;
        }
        additions.push(entry);
        return entry;
    }
    if (`sessionRef` in entry) {
        const existing = opened.find((conversation) => conversation.session.value?.id === entry.sessionRef) ?? byId;
        if (existing !== undefined) {
            return existing;
        }
        const conversation = new Conversation(entry.conversationId);
        // Titled before the transcript loads, so a nameless loading tab isn't mistaken for an untouched draft and swept
        // mid-load.
        conversation.title.value = entry.title ?? null;
        // A history row names a session, not a composer, so its draft is the only record of what was waiting to send.
        seedComposer(conversation);
        conversation.transcript.loading.value = true;
        void loadSession(conversation, entry.sessionRef);
        additions.push(conversation);
        return conversation;
    }
    const session = entry.session;
    const existing = byId ?? (session === undefined ? undefined : opened.find((conversation) => conversation.session.value?.id === session.id));
    if (existing !== undefined) {
        adoptTab(existing, entry);
        return existing;
    }
    // Never open here: built fresh from the snapshot, exactly as a reload would. Hydrated outright rather than left to
    // the reachability watch, so a running turn attaches live and a settled one replays.
    const conversation = restoreTab(entry);
    additions.push(conversation);
    hydrateOnce(conversation);
    return conversation;
};

// Marks newly created tabs as a peek before the list write seats them, so the snapshot watch never sees an unmarked
// peek. Leaves already-open tabs' standing untouched.
const markPeeked = (peek: boolean | undefined, additions: readonly Conversation[]): void => {
    if (peek !== true) {
        return;
    }
    for (const conversation of additions) {
        conversation.peek.value = true;
    }
};

// Returns the conversation the focus resolved to, for callers that need the live instance; `unpane` shows nothing, so
// it returns nothing.
export const reveal = ({ verb, entries, focus, caret, peek }: Reveal): Conversation | undefined => {
    if (verb === `unpane`) {
        closePane(focus);
        return undefined;
    }
    const additions: Conversation[] = [];
    const resolved = entries.map((entry) => resolveEntry(entry, additions));
    // The focus as this window knows it (resolveEntry may have aliased it to an existing tab).
    const at = entries.findIndex((entry) => entry.conversationId === focus);
    const focusId = (at === -1 ? undefined : resolved[at]?.conversationId) ?? focus;
    // The column is claimed before the list write, so an arriving chat with no column of its own takes the focused
    // pane's.
    if (verb === `beside`) {
        claimColumnBeside(focusId);
    }
    markPeeked(peek, additions);
    if (additions.length > 0) {
        setConversations([...conversations.value, ...additions], focusId, `reveal-${verb}`);
    }
    // Called even when the write above already seated the focus: the reveal counter still needs to bring the tab into
    // view in a scrolled rail.
    setActive(focusId);
    if (verb === `panes`) {
        setPanes(resolved.map((conversation) => conversation.conversationId));
    } else if (verb === `show`) {
        // After the write, so the pane kept is the one just seated. Other chats stay open; this only gives back their
        // columns.
        collapsePanes();
    }
    if (caret) {
        focusComposer();
    }
    return resolved.find((conversation) => conversation.conversationId === focusId);
};

// An agent's registry summary folded into the portable tab shape, for opening a chat that may not have a tab yet. One
// hydrate path serves workspace and isolated conversations alike.
export interface AgentTabSeed {
    id: string;
    // Which sandbox the agent lives in; absent means this browser's own box.
    sandboxId?: string;
    sessionId?: string;
    title?: string;
    provider: AgentProvider;
    harness: AgentHarness;
    // Present exactly when this conversation owns an isolated worktree; clears Conversation's isolated-by-default
    // posture.
    branch?: string;
    account?: string;
    // The model picked for the next turn, else what its last turn ran with; absent only for an agent that has never run one.
    model?: string;
    effort?: string;
    thinking?: boolean;
    fast?: boolean;
    // What its last turn ran on, and so its session, where the fields above are a pick made since (FleetAgent.ran).
    ran?: { readonly provider: AgentProvider; readonly harness: AgentHarness; readonly account?: string | undefined } | undefined;
    // The role the conversation acts as, so the chat lands under it in the rail's Roles cut.
    actsAs?: string;
    // Whether the fleet actually knows this agent; false only for the board's client-only draft card.
    registered?: boolean;
    // The card's own account of where this agent stands, so the chat lands in the same lane in a window whose
    // roster hasn't answered for it (Conversation.standing).
    standing?: AgentStanding;
}

export const agentTabOf = (agent: AgentTabSeed): StoredTab => {
    const registered = agent.registered ?? true;
    const { provider, harness, account } = agent.ran ?? agent;
    return {
        conversationId: agent.id,
        standing: agent.standing,
        // A registered agent's isolation follows its branch; a draft keeps the fresh-conversation default of isolated.
        isolated: registered ? agent.branch !== undefined : startsIsolated(),
        registered,
        // The tab's address; carried through the same fold everywhere, so a summoned remote tab reaches the same
        // daemon.
        box: agent.sandboxId,
        provider: agent.provider,
        harness: agent.harness,
        account: agent.account,
        model: agent.model,
        effort: agent.effort,
        thinking: agent.thinking,
        fast: agent.fast,
        actsAs: agent.actsAs,
        title: agent.title,
        // The tab's own fields are where the next turn goes; the session's are what the last one actually ran under.
        session: agent.sessionId === undefined ? undefined : { id: agent.sessionId, provider, harness, account },
    };
};

/** Brings back the chat this window closed most recently, words and pin included; false when there was none. */
export const reopenClosed = (): boolean => {
    const tab = takeClosed();
    if (tab === undefined) {
        return false;
    }
    reveal({ verb: `focus`, entries: [tab], focus: tab.conversationId, caret: false });
    return true;
};

// Opens or focuses the tab bound to a fleet agent's conversationId in this window. Panel-internal surfaces call it
// directly; surfaces outside the panel summon instead, applying the same fold in every window.
export const openAgentConversation = (agent: AgentTabSeed): Conversation =>
    reveal({ verb: `focus`, entries: [agentTabOf(agent)], focus: agent.id, caret: false }) ?? active.value;

// A blank any new task may open in. One whose id says what it is about (a message's, messageAgent.ts), emptied by its
// reader, is not: another task written there would stand as that message's own.
const blankDraft = (conversation: Conversation): boolean => untouchedDraft(conversation) && looksDrawn(conversation.conversationId);

// The conversation "New agent" summons: the untouched draft already open, if any (at most one), else a fresh one.
// Handing back the existing draft, rather than minting a twin, keeps a second press from reading as a no-op.
// `id`: a session whose id says what it is about (a failure's fix) is never an untouched draft handed back.
export const draftConversation = (id?: string): Conversation => {
    if (id !== undefined) {
        return new Conversation(id);
    }
    // Only looks in a window actually drawing the chat: a window not drawing it holds a shadow copy of the strip that
    // can't tell an untouched draft from one being typed elsewhere, since typing is never broadcast. A non-drawing
    // window always mints fresh instead.
    const open = drawsChat.value ? conversations.value.find(blankDraft) : undefined;
    if (open === undefined) {
        return new Conversation();
    }
    // Re-seeds the handed-back draft with current picks, on one model, so it matches what a fresh one would have been; safe
    // since the draft is untouched by definition.
    open.selection.apply({ kind: `seed` });
    onlyStart(open);
    // A branch start held by a blank nobody wrote in is no part of the new agent asked for; one that wants it sets it again.
    open.pendingFromBranch.value = undefined;
    // A blank the panel was only standing on has no board card; a New agent press on it turns it into a chat the user
    // actually started.
    open.standIn.value = false;
    return open;
};

// A new chat holding only what was last offered there (offeredWords.ts), unsent and unnamed: free for the next offer.
const onlyOffered = (conversation: Conversation): boolean =>
    holdsOffer(conversation) &&
    untouched({
        registered: conversation.registered.value,
        standing: standingOf(conversation),
        unsent: false,
        title: conversation.title.value ?? undefined,
    });

// The conversation a suggestion is written into: the focused chat while it is a blank, or holds only an earlier suggestion
// nobody changed, so one press after another swaps the words rather than leaving a draft each. A chat holding anything of
// the reader's (words, a file, a name) keeps it, and the suggestion opens a draft of its own. A window not drawing the
// chat cannot vouch for its blank (draftConversation), so there only a suggestion is replaced.
export const composingConversation = (): Conversation => {
    const focused = active.value;
    return onlyOffered(focused) || (drawsChat.value && blankDraft(focused)) ? focused : draftConversation();
};

// Opens a past conversation from the panel's own history rows, focusing an existing tab on that session or loading a
// fresh one; panel-internal only, unlike summon.ts. Marked as a peek, like a fleet-card click.
export const openConversation = (id: string): void => {
    const conversationId = uuid();
    reveal({
        verb: `focus`,
        entries: [{ conversationId, sessionRef: id, title: sessions.value.find((session) => session.id === id)?.title }],
        focus: conversationId,
        caret: false,
        peek: true,
    });
};
