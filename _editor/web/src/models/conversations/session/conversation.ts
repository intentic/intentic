import type { AgentCommand, ContextUsage } from "@intentic/sandbox-contract/events/requests";
import { newConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { TurnFact } from "@intentic/sandbox-contract/events/agent-events";
import { computed, effectScope, type Ref, ref, shallowRef, watch } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import type { AgentStanding } from "../../agent-status/agentStatus-standing";
import type { PendingAttachment } from "../../../features/chat/drafts/useChatAttachments";
import type { SendLater } from "../drafts/sendLater";
import type { PickUp } from "../endings/pickUp";
import { TurnFailures } from "../endings/turnFailures";
import type { BranchLink, ForkLink, FreshLink, SessionRef } from "../run/turnRequest";
import type { NextWay } from "../../../client/sandbox/streams/turnStream";
import { startsIsolated } from "../run/turnDefaults";
import { CardReplies } from "./cardReplies";
import { ComposerSelection } from "./composerSelection";
import { HeldPress } from "./heldPress";
import { TranscriptView } from "./transcriptView";
import { TurnClient } from "./turnClient";
import { endingStanding } from "./runPhase";
import { applyTurnEntry } from "./turnFacts";
import { HeardQueue } from "./waiting/heardQueue";

// One chat conversation, self-contained so several run at once: what it is (identity, placement, the tab's own facts)
// and the units that do its work — `transcript` (rows, pages, fork/rewind/edit), `selection` (the next turn's picks),
// `turn` (sending, streaming, the queue's doors, stop), `requests` (answering a card), `held` (a press waiting for the
// sandbox), `failures` (what a failed turn does).
// It is their composition and nothing else: every behaviour is one unit's, reached through it.

// What a conversation is doing right now, surfaced as the tab's status icon.
export type ConversationStatus = "idle" | "streaming" | "stopping" | "dismissing" | "awaiting" | "error";

export class Conversation {
    // The error line: this needs the user. Per-turn chat errors land here; account errors live with the accounts.
    readonly error = ref<string | null>(null);
    // How the last turn ended as the sandbox's record had it when this window last read it, cleared by the next turn. Read
    // only where no card says how the chat stands (useChat-view): a card is live in every window, and this is one read old.
    readonly recordedEnding = shallowRef<PickUp | undefined>();

    // Header title for this conversation; null shows "New chat". Derived from the first user message.
    readonly title = ref<string | null>(null);

    // Whether this conversation's turns run in an isolated git worktree (a sandbox's default) or the shared /work tree;
    // never isolated in a desktop window on a folder, where there is no copy to isolate it in (startsIsolated).
    readonly isolated = ref(startsIsolated());

    // Machine this conversation runs on: a paired runner's id, or undefined for this sandbox; latched early.
    readonly runner = ref<string | undefined>();

    // The sandbox this browser pointed at when the conversation opened, where it lives unless placed somewhere else.
    private readonly openedIn: string | undefined = activeSandboxId.value;

    // Where it was placed, when that is somewhere other than the sandbox it opened in (placeConversation, a restored tab):
    // what a tab persists and hands to another window, never the fallback `box` reads.
    readonly placement = ref<string | undefined>();

    // Sandbox this conversation lives in, or undefined while that is the one this browser points at; every call is aimed
    // at it. A conversation placed nowhere lives in the sandbox it opened in, and keeps calling there after the browser
    // points elsewhere. Read as "whichever sandbox is active", one that outlived a switch (a home chat kept for the way
    // back, a closed chat whose words were still waiting to go) went on talking to the sandbox switched to, which took its
    // words as a conversation of its own: the old chat stood on the new sandbox's board as if it had started there.
    readonly box: Ref<string | undefined> = computed({
        get: () => this.placement.value ?? (this.openedIn === activeSandboxId.value ? undefined : this.openedIn),
        set: (box) => {
            this.placement.value = box;
        },
    });

    // Whether the fleet has ever known this conversation; latches rather than tracks the roster, so a dropped roster
    // can't un-register it. Persisted with the tab.
    readonly registered = ref(false);

    // A tab opened for a glance (fleet card, history row), swept once focus leaves. Every verb of the reader's that
    // changes the conversation clears it; only the roster sets it again (useChat-tabs.releaseDone).
    readonly peek = ref(false);

    // When focus last left this chat (epoch ms); the tidy clock counts from it, undefined while never left.
    readonly leftAt = ref<number | undefined>();

    // Blank fallback a panel shows with no tabs, or after closing its last; says nothing about what the chat is.
    readonly standIn = ref(false);

    // The daemon's account of this agent when its card opened the chat (AgentStanding: status, attention, watches,
    // spent-allowance state), carried so a window whose roster hasn't answered still places the card in the lane the
    // board gives it. Superseded by the roster wherever one exists, and dropped the moment a turn runs here, which is
    // fresher than anything the card said.
    readonly standing = ref<AgentStanding | undefined>(undefined);

    // Saved workflow design the next message runs through, if any; not sticky, clears on send.
    readonly workflowId = ref<string | undefined>();
    // Saved loop the next message runs as, if any; not sticky, clears on send like `workflowId`.
    readonly loopId = ref<string | undefined>();

    // When the next message goes, when not now (sendLater.ts): an instant, or after another agent's work lands. Not
    // sticky: the booking it turns Send into spends it, and the message then waits in the daemon's queue.
    readonly sendLater = shallowRef<SendLater | undefined>();

    // What the next message was asked to start from, where that is not what the sandbox does by itself: a fresh session, or
    // this one with nothing cleared (composer/next/composerNext.ts). Not sticky: the message that carries it spends it.
    readonly nextWay = ref<NextWay>();

    // The other models its first message also starts on, each as the conversation it becomes once that message goes
    // (picks/severalStarts.ts). In memory alone, and spent by the send like a booking: stored anywhere, it would multiply
    // somebody's spending in a later chat or another window without their asking.
    readonly alsoOn = shallowRef<readonly Conversation[]>([]);

    // The conversations that message opened beside this one, so this chat can say which of them did not start.
    readonly startedBeside = shallowRef<readonly Conversation[]>([]);

    // This conversation's own answer to whether its finished work lands by itself, while the daemon has no record of it
    // to hold one: the message that opens it carries it (`conversationAutoLand`). Once registered, the card's is the answer.
    readonly autoLandDraft = ref<boolean | undefined>();

    // Whether it starts private (schemas/seal.ts), pressed in the composer before the daemon has a record of it: the
    // message that opens it carries the answer (`private`). Undefined starts it as the house rule says for this reader.
    readonly privateDraft = ref<boolean | undefined>();

    // This conversation's composer draft: unsent text and staged attachments; per-tab, persisted per sandbox.
    readonly draft = ref(``);
    readonly attachments = ref<PendingAttachment[]>([]);

    // The words the app last put in this composer (offeredWords.ts): while it holds exactly these, none are the reader's.
    readonly offered = ref<string | undefined>();

    // When the composer first held something unsent, for age-based UnsentMark; cleared on the reverse edge.
    readonly draftAt = ref<number | undefined>();

    // Where this conversation was cut from, until the daemon accepts a turn carrying it; a fork's only record.
    readonly pendingForkOf = ref<ForkLink | undefined>(undefined);

    // The conversation whose work this one opens on without its messages (a fresh session, freshSession.ts), until the
    // daemon accepts the turn carrying it. Never beside a fork: one is a copy of a chat, the other a clean start on work.
    readonly pendingFreshOf = ref<FreshLink | undefined>(undefined);

    // The branch this conversation starts from instead of the main line (branchStart.ts), until the daemon accepts the
    // turn carrying it: its copy is cut from that branch and its work committed onto it. Never beside a fork or a fresh
    // session, each of which is a start of its own.
    readonly pendingFromBranch = ref<BranchLink | undefined>(undefined);

    // The session the daemon last reported for this conversation, with the provider/account that minted it; public for
    // the manager. Which session the next turn goes on in is the daemon's to say.
    readonly session = ref<SessionRef | undefined>();

    // tmux session this conversation's Bash runs in (`agent-<sdk session>`); undefined until the first Bash.
    readonly agentTerminal = ref<string | undefined>();

    // Same as `agentTerminal`, for the browser this conversation's agent drives (`browser-<sdk session>`).
    readonly agentBrowser = ref<string | undefined>();

    // Worktree identity from the turn's `worktree` frame: agent/<id> branch and base sha; undefined until isolated.
    readonly worktree = ref<{ branch: string; base: string } | undefined>();

    // The model the SDK actually resolved for the latest turn (from its init message), when reported.
    readonly activeModel = ref<string | null>(null);

    // Context-window fill for this conversation (tokens sent vs the model's window), updated at the end of each turn.
    readonly contextUsage = ref<ContextUsage | undefined>();

    // This conversation's slash commands, replaced whole per `commands` frame, listed by the composer's `/` popover.
    readonly availableCommands = ref<readonly AgentCommand[]>([]);

    // Speed the harness actually served the last turn at, with its reason if not the one asked for; kept across turns.
    readonly fastMode = ref<Extract<TurnFact, { kind: `fast_mode` }> | undefined>();

    // Whose checkout this chat's files and pictures are read in; undefined for a chat working in the shared tree.
    readonly scope = computed(() => (this.isolated.value ? this.conversationId : undefined));

    // What waits for this conversation's next turn, as the daemon last told this window: the conversation's, the same in
    // every window, fed from its card by the pane showing it and from the answers to this window's own changes.
    readonly queue = new HeardQueue();

    // Whether anything was said here: a row drawn, or words still waiting to go out, which no row is (turnOutbox.ts). What
    // tells a chat under way from a blank one; a boolean, so nobody asking it wakes for a streamed frame.
    readonly begun = computed(() => this.transcript.messages.value.length > 0 || this.turn.outbox.entries.value.length > 0);

    readonly transcript: TranscriptView;
    readonly selection: ComposerSelection;
    readonly turn: TurnClient;
    readonly failures: TurnFailures;
    readonly requests: CardReplies;
    readonly held: HeldPress;

    // Words this window holds and nothing else does (a draft, an attachment, words waiting to send; never the daemon's
    // queue); guards a tab from closing. A watcher keeps it, not a computed, so a keystroke wakes none of the strip, fleet and cards that read it.
    readonly unsent = shallowRef(false);

    // What this conversation is doing, for the tab's status icon. Failed: this window's own error line, or a turn that
    // ended on a failure this window cannot fix itself (TurnFailures.crashed; its words are on the transcript's row).
    readonly status = computed<ConversationStatus>(() => {
        if (this.error.value !== null || this.failures.crashed.value) {
            return `error`;
        }
        // Ended by a person and only unwinding: ahead of a card it was parked on, which the ending takes with it.
        const ending = this.turn.ending.value;
        if (ending !== undefined) {
            return endingStanding(ending);
        }
        if (this.transcript.awaitingDecision.value) {
            return `awaiting`;
        }
        return this.turn.streaming.value ? `streaming` : `idle`;
    });

    // The conversation's whole identity: key for the fleet entry, worktree, tab, and mirror; a word pair, not a UUID.
    // The runs come first: every other unit reads whether one is live, and an edit sends through them.
    constructor(readonly conversationId: string = newConversationId()) {
        this.turn = new TurnClient(this);
        this.transcript = new TranscriptView((entry, turn, replay) => applyTurnEntry(this, entry, turn, replay), this);
        this.selection = new ComposerSelection(this);
        this.failures = new TurnFailures(this);
        this.requests = new CardReplies(this);
        this.held = new HeldPress(this);
        // Detached: the conversation outlives whichever component made it, and the watchers are reachable only through it.
        effectScope(true).run(() => {
            watch(
                () => this.draft.value.trim() !== `` || this.attachments.value.length > 0 || this.turn.outbox.entries.value.length > 0,
                (now) => {
                    this.unsent.value = now;
                },
                { flush: `sync`, immediate: true },
            );
            // A turn streaming is the sandbox answering, and its own freshest copy: a read that failed before it no longer
            // speaks for what is on screen, and left standing it came back once the turn settled.
            watch(
                () => this.turn.streaming.value,
                (streaming) => {
                    if (streaming) {
                        this.transcript.refresh.value = undefined;
                    }
                },
            );
            // The pick a reopened chat kept is owed its "switched" divider whenever its rows are painted again: the divider
            // is a row only this window holds, and a read of the conversation (rebuild, adopt) swaps in the sandbox's
            // rows without it, while the pick stays (reassertSwitchNotice). Between turns only; a streamed frame is the
            // live turn's, and its settle owes its own divider.
            watch(
                () => [this.transcript.messages.value, this.turn.streaming.value] as const,
                ([messages, streaming]) => {
                    if (messages.length > 0 && !streaming) {
                        this.selection.reassertSwitchNotice();
                    }
                },
            );
        });
    }
}
