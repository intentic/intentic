import { onChatNote, postChatNote } from "./chatChannel";
import { reloadOnHotUpdate } from "../../../app/hotReload";
import { drawsChat } from "./chatEcho";
import { floatingWindowPanel, raiseFloating } from "../../../workbench/window/floating";
import { Conversation } from "../session/conversation";
import { traceFocus } from "./focusTrace";
import type { ChatAttachment } from "../transcript/transcript";
import type { TurnBooking } from "../drafts/sendLater";
import { showRun } from "./chatRun";
import { closeSubagent, showSubagent } from "../panel/subagentView";
import { snapshotTab, type StoredTab } from "../tabs/tabSnapshot";
import { closeConversations, closeTabs, keepChat, releaseLanded } from "../tabs/useChat-tabs";
import { type Reveal, reveal, type RevealEntry } from "../panel/useChat-reveal";

// How a surface outside the panel changes the chat everywhere: the same reveal applies locally and posts to every
// window, since panel tab state is per window while everything else converges through the daemon, the queue included.
// Portable snapshots ride the wire, never live objects; an in-panel gesture relays only what it selected, not the act.

export type Summons =
    | ({ readonly kind: `reveal` } & Reveal)
    // Carries only the run's id; each window's panel follows it from its own ledger reads.
    | { readonly kind: `run`; readonly runId: string }
    // Closes the conversation a card stands for, everywhere, words included — the board's × is the card itself going,
    // unlike the panel's own × which only narrows a pane and leaves the words their draft.
    | { readonly kind: `close`; readonly conversationIds: readonly string[] }
    // Takes the chats of cards the board filed away (an archive) off every window's panel, the floating one included,
    // as the panel's own × would: the conversation survives in the archive, and words left unsent stay its draft.
    | { readonly kind: `retire`; readonly conversationIds: readonly string[] }
    // Lets go of the chats whose work a person just landed by hand (agentActions.landAgent), in every window, since the
    // panel holding them is very often another window's. Not a retire: a landed card stays in Finished and its chat can
    // go on, so this is the roster's own release, early (releaseLanded). `box` is the sandbox the land was aimed at,
    // absent for this browser's own, since an id repeats across boxes.
    | { readonly kind: `release`; readonly conversationIds: readonly string[]; readonly box?: string }
    // Promotes a peeked tab from the board press, since the panel holding it (and the sweep that would otherwise
    // reclaim it) is very often another window's.
    | { readonly kind: `keep`; readonly conversationIds: readonly string[] }
    // Shows a subagent its parent's runtime ran in-process, in the parent's column (subagentView.ts): the parent is
    // brought to the focused column, as a look if it was not open, and steps into the subagent there.
    | { readonly kind: `subagent`; readonly parent: StoredTab; readonly id: string };

const portable = (entry: RevealEntry): RevealEntry => (entry instanceof Conversation ? snapshotTab(entry) : entry);

/** The wire form: live conversations become portable snapshots. */
export const wireSummons = (summons: Summons): Summons =>
    summons.kind === `reveal` ? { ...summons, entries: summons.entries.map(portable) } : summons;

const apply = (summons: Summons): void => {
    if (summons.kind === `run`) {
        showRun(summons.runId, `live`);
        return;
    }
    if (summons.kind === `close`) {
        closeConversations(new Set(summons.conversationIds));
        return;
    }
    if (summons.kind === `retire`) {
        closeTabs(new Set(summons.conversationIds));
        return;
    }
    if (summons.kind === `release`) {
        releaseLanded(new Set(summons.conversationIds), summons.box);
        return;
    }
    if (summons.kind === `keep`) {
        for (const id of summons.conversationIds) {
            keepChat(id);
        }
        return;
    }
    if (summons.kind === `subagent`) {
        const parent = reveal({ verb: `focus`, entries: [summons.parent], focus: summons.parent.conversationId, caret: false, peek: true });
        if (parent !== undefined) {
            showSubagent(parent.conversationId, summons.id);
        }
        return;
    }
    // Showing a chat means the chat itself: one that was showing a subagent steps back out of it.
    closeSubagent(summons.focus);
    const focused = reveal(summons);
    // Only the window holding the chat's own window sends a carried turn: every window applies this summons, and the
    // one that composed it kept the turn for itself unless it draws no chat (summonTurn).
    if (summons.deliver !== undefined && focused !== undefined && floatingWindowPanel.value === `chat`) {
        void (summons.deliverAt === undefined ? focused.turn.say(summons.deliver) : focused.turn.schedule(summons.deliver, summons.deliverAt));
    }
};

// What a summons logs to the focus trace: the one tab-list change no local gesture explains.
const traced = (summons: Summons): Record<string, unknown> => {
    if (summons.kind === `reveal`) {
        // `carries` says a first turn rode along, the one summons whose effect is a turn rather than a tab.
        return { kind: summons.kind, verb: summons.verb, focus: summons.focus, ...(summons.deliver === undefined ? {} : { carries: true }) };
    }
    if (summons.kind === `subagent`) {
        return { kind: summons.kind, parent: summons.parent.conversationId, subagent: summons.id };
    }
    return summons.kind === `run` ? { kind: summons.kind, run: summons.runId } : { kind: summons.kind, ids: summons.conversationIds.join(`,`) };
};

// Applies another window's summons to this window's own panel regardless of whether it's on screen, keeping a shadowed
// strip current for when the panel returns.
onChatNote(`summons`, (note) => {
    traceFocus(`summons`, traced(note.summons));
    apply(note.summons);
});

// Tells other windows about a gesture the panel already performed on itself (a rail click), rather than re-applying it:
// the panel alone knows whether it offers panes or which row anchored a range, so re-running the reveal here would be a
// second, possibly different, answer.
export const relaySummons = (summons: Summons): void => {
    postChatNote({ kind: `summons`, summons: wireSummons(summons) });
};

// A BroadcastChannel never delivers to its own poster, so the local apply plus the broadcast are what make every
// window, this one included, run the identical reveal. Words travel on no summons: a reopened chat's are its draft's.
export const summonChat = (summons: Summons): void => {
    apply(summons);
    relaySummons(summons);
};

/**
 * Shows a chat everywhere and starts its first turn, the one act behind every "start an agent for me" button.
 *
 * The turn runs in the window drawing the chat, never necessarily the one that was clicked: a turn started from a
 * window with no chat on screen would run where nobody can watch it, keep its error where nobody can read it, and die
 * with that window (a reload takes the composed prompt with it, and the daemon never hears of the press). Pressed
 * from such a window, the prompt rides the summons and the chat's own window sends it, raised so the answer is where
 * the eye already goes.
 */
// `files` are staged chips the opening message carries; they ride only a turn run here, since a summons to another
// window delivers words alone. `booking` holds the turn for a spent allowance's reopen (agentActions.ts openingBooking),
// wherever it is sent from: booked, it waits in the queue drawn as scheduled, and nothing reaches the provider before.
// `caret` is off for words nobody pressed anything to send (a request said out loud): the reader may be typing elsewhere.
export const summonTurn = (
    conversation: Conversation,
    prompt: string,
    files?: readonly ChatAttachment[],
    booking?: TurnBooking,
    caret = true,
): void => {
    const here = drawsChat.value;
    summonChat({
        kind: `reveal`,
        verb: `show`,
        entries: [conversation],
        focus: conversation.conversationId,
        caret,
        ...(here ? {} : { deliver: prompt, deliverAt: booking }),
    });
    if (here) {
        void (booking === undefined ? conversation.turn.say(prompt, files) : conversation.turn.schedule(prompt, booking, files));
        return;
    }
    // Raises the window already holding the chat, so the answer arrives where the eye goes; never opens one.
    raiseFloating(`chat`);
};

// One summons reader per window; a hot-reloaded rerun would apply board clicks to a stale copy of the tab store.
reloadOnHotUpdate(import.meta.hot);
