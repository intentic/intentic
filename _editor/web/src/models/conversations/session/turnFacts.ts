import type { TranscriptPatch } from "@intentic/sandbox-contract/events/transcript";
import type { TurnFact } from "@intentic/sandbox-contract/events/agent-events";
import { t } from "@intentic/ui/i18n";
import { importOrReload } from "../../../lib/staleChunk";
import { localFace } from "../../../app/environments/local";
import { boundSession } from "../run/turnRequest";
import type { AttachEntry, TurnContext } from "../../../client/sandbox/streams/turnStream";
import type { Conversation } from "./conversation";
import { withAgentStatus, withFileDraft, withPageDraft } from "./turnLiveState";
import { agentScope, SHARED_SCOPE } from "../../../app/workspaceScope";
import { followFileDrafts } from "../../workspace/files/fileDrafts";
import { runnerTabName } from "../../terminal/runnerTabNames";
import { runnerWindowName } from "../../browsers/runnerWindows";

// What a run's entries mean to the conversation beyond its rows, which the transcript has already drawn: the session
// the turn minted, the worktree it runs in, its live posture and model, the terminal and browser it drives, and how it
// failed. Every fact is a state statement, not an increment, so a replayed one applies again harmlessly, except where
// it is a reading of something outside the turn (`allowance_usage` / `account_usage`), whose age a replay must not hide.

// Chats already told the sandbox can't isolate their turns; said once per chat, ever.
const warnedUnenforced = new WeakSet<Conversation>();

// A tool card arriving for the first time: a main-tree turn records its written paths for the Changes panel to warn
// against, per repo; an isolated turn records nothing, since its writes land in its own worktree diff.
const applyPatchConsequence = (conversation: Conversation, patch: TranscriptPatch): void => {
    // The words a refusal takes out of the turn's rows stand as held from here (waiting/wordsInFlight.ts).
    if (patch.op === `append` || patch.op === `replace`) {
        conversation.turn.inFlight.heard([patch.row]);
    }
    // A page has landed in the transcript: the drafts standing for it at the column's foot go, rather than draw it twice
    // until its call's result says so (an `ask_page` call's result waits on the reader).
    if ((patch.op === `append` || patch.op === `replace`) && (patch.row.page !== undefined || patch.row.pageAsk !== undefined)) {
        if (conversation.turn.pageDrafts.value.size > 0) {
            conversation.turn.pageDrafts.value = new Map();
        }
        return;
    }
    if (patch.op !== `tool`) {
        return;
    }
    // An isolated turn writes its own checkout, which the shared tree's watcher never sees: each call that settled
    // having written files says so for that copy, so a viewer open on one of them reads it again (live viewing).
    if (conversation.isolated.value && settlesNow(conversation, patch.tool)) {
        const call = patch.tool;
        importOrReload(
            () => Promise.all([import(`../../workspace/files/liveWrites`), import(`../../workspace/changes/useWorkspaceLive`)]),
            ([writes, live]) => live.markCheckoutChanged(writes.settledWritesOf(call), agentScope(conversation.conversationId)),
        );
    }
    if (!conversation.turn.firstSight(patch.tool.id)) {
        return;
    }
    const startedAt = conversation.turn.turnStartedAt.value;
    if (!conversation.isolated.value && startedAt !== undefined) {
        const call = patch.tool;
        importOrReload(
            () => import(`../../workspace/files/liveWrites`),
            (m) => m.recordTurnWrite(conversation.conversationId, startedAt, call),
        );
    }
};

// The calls each conversation has seen settle, so a card patched again after it settled (its result's text, a nested
// call) is not told twice; ids are the runtime's own and never repeat within a conversation.
const settledCalls = new WeakMap<Conversation, Set<string>>();

// Whether this patch is the first to show the call settled.
const settlesNow = (conversation: Conversation, tool: { readonly id: string; readonly status?: string }): boolean => {
    if (tool.status !== `completed` && tool.status !== `failed` && tool.status !== `interrupted`) {
        return false;
    }
    const seen = settledCalls.get(conversation) ?? new Set<string>();
    settledCalls.set(conversation, seen);
    if (seen.has(tool.id)) {
        return false;
    }
    seen.add(tool.id);
    return true;
};

// The agent started a watchable resource (its tmux terminal, its browser): named after the chat, and surfaced.
const surfaceSession = (conversation: Conversation, session: string): void => {
    const title = conversation.title.value;
    importOrReload(
        () => import("../../terminal/useWorkTerminals"),
        (m) => m.noteAgentTerminal(session, title),
    );
    importOrReload(
        () => import("../../terminal/useTerminalPanel"),
        (m) => m.useTerminalPanel().surface(session),
    );
};

// Each fact kind's consequence, one entry per kind of the contract's union, so a kind added there is a compile error
// here until it is given one.
type FactConsequence<K extends TurnFact["kind"]> = (
    conversation: Conversation,
    fact: Extract<TurnFact, { kind: K }>,
    turn: TurnContext,
    replay: boolean,
) => void;
const FACTS: { readonly [K in TurnFact["kind"]]: FactConsequence<K> } = {
    // Account comes off the fact when the daemon named one, else falls back to what this turn asked for. A session other
    // than the one held is a new segment, whoever decided it (the daemon's routing): the terminal and browser the old one
    // drove are not this one's.
    session: (conversation, fact, turn) => {
        if (conversation.session.value !== undefined && conversation.session.value.id !== fact.sessionId) {
            conversation.agentTerminal.value = undefined;
            conversation.agentBrowser.value = undefined;
        }
        conversation.selection.apply({ kind: `bindSession`, session: boundSession(fact.sessionId, turn, fact.account, fact.provider) });
    },
    // First fact of an isolated turn: which branch/base this conversation works on. The sandbox can't enforce the
    // worktree with mounts, so tool paths redirect instead; said once, ever.
    worktree: (conversation, fact) => {
        conversation.worktree.value = { branch: fact.branch, base: fact.base };
        if (fact.unenforced === true && !warnedUnenforced.has(conversation)) {
            warnedUnenforced.add(conversation);
            conversation.transcript.notice(t(`chat.turnFacts.worktreeUnenforced`, { branch: fact.branch }), `happened`);
        }
    },
    // The turn's live posture, echoed back or moved by the agent; drives the selector, not the pick. On this computer an
    // approved plan also spends the pick that asked for one: whether the chat asks from then on is its mark (computerPosture.ts),
    // and a pick left on Plan would have the next message plan all over again.
    mode: (conversation, fact) => {
        const { turn, selection } = conversation;
        if (localFace() !== undefined && turn.liveMode.value === `plan` && fact.mode !== `plan`) {
            selection.apply({ kind: `set`, picks: { modePick: fact.mode } });
        }
        turn.liveMode.value = fact.mode;
    },
    // The provider's slash commands (ACP agents), replaced whole, for the composer's `/` popover.
    commands: (conversation, fact) => {
        conversation.availableCommands.value = fact.items;
    },
    init: (conversation, fact) => {
        conversation.activeModel.value = fact.model;
    },
    // Whether the turn's first request has gone to its provider: the status line, Stop and a pick all read it (TurnClient).
    sent: (conversation) => conversation.turn.departed(undefined),
    unsent: (conversation) => conversation.turn.departed(`calledBack`),
    // Per-conversation context-window fill, held here so the composer shows the active chat's own meter.
    context_usage: (conversation, fact) => {
        conversation.contextUsage.value = { tokens: fact.tokens, contextWindow: fact.contextWindow };
    },
    // The turn's cost lives on the bubble it ended in; nothing to keep here.
    usage: () => undefined,
    // Account-wide headroom: the daemon files the reading the turn carried (frame-effects.ts fileAccountUsage) and pushes
    // the account's reading as it stands then (`accountUsage`), continuity marks included. A copy written here from the
    // raw frame was a second reading of one fact, which could outrank the daemon's by its later stamp.
    allowance_usage: () => undefined,
    account_usage: () => undefined,
    // The agent started running Bash in its tmux terminal; remembered so Bash cards can offer to watch it.
    // Relayed from a runner (`runner` set), the session is the runner's: held as the tab that dials it, never surfaced in
    // this sandbox's own list, where no such session is.
    terminal: (conversation, fact) => {
        if (fact.runner !== undefined) {
            conversation.agentTerminal.value = runnerTabName({ runner: fact.runner, conversationId: conversation.conversationId, session: fact.session });
            return;
        }
        conversation.agentTerminal.value = fact.session;
        surfaceSession(conversation, fact.session);
    },
    // The agent just used a browser tool; handled like the terminal above, an equally watchable resource. A runner's
    // window is listed here under its merged name (runnerWindows.ts).
    browser: (conversation, fact) => {
        if (fact.runner !== undefined) {
            conversation.agentBrowser.value = runnerWindowName(fact.runner, fact.session);
            return;
        }
        conversation.agentBrowser.value = fact.session;
        surfaceSession(conversation, fact.session);
    },
    // A wait, not a failure: the turn is still running. Held only while it is (TurnClient's settle).
    provider_retry: (conversation, fact) => {
        conversation.turn.providerRetry.value = fact;
    },
    // Not cleared at the turn boundary: the answer outlives the turn that reported it.
    fast_mode: (conversation, fact) => {
        conversation.fastMode.value = fact;
    },
    // A status line a runtime's extension set or cleared; the composer's status row draws them (ChatAgentStatus).
    agent_status: (conversation, fact) => {
        conversation.turn.agentStatus.value = withAgentStatus(conversation.turn.agentStatus.value, fact);
    },
    // A page as the agent is writing it; the column's foot draws it until the page itself lands (ChatPageDrafts).
    page_draft: (conversation, fact) => {
        conversation.turn.pageDrafts.value = withPageDraft(conversation.turn.pageDrafts.value, fact);
    },
    // A file as the agent is writing it into a call; a viewer open on that file, in the copy the turn writes, draws it
    // until the call settles (fileDrafts.ts).
    file_draft: (conversation, fact) => {
        conversation.turn.fileDrafts.value = withFileDraft(conversation.turn.fileDrafts.value, fact);
        followFileDrafts(conversation.conversationId, {
            scope: () => (conversation.isolated.value ? agentScope(conversation.conversationId) : SHARED_SCOPE),
            drafts: conversation.turn.fileDrafts,
        });
    },
    error: (conversation, fact) => conversation.failures.apply(fact),
    // The live gate, not a headroom reading: `allowance_usage` carries every allowance group for the readouts.
    rate_limit_info: () => undefined,
};

const applyFact = <K extends TurnFact["kind"]>(
    conversation: Conversation,
    fact: Extract<TurnFact, { kind: K }>,
    turn: TurnContext,
    replay: boolean,
): void => (FACTS[fact.kind as K] as FactConsequence<K>)(conversation, fact, turn, replay);

// One entry's consequences beyond its rows, in arrival order: `providerRetry` clears on anything, sets on its fact.
// `replay` marks a fact an attach is repeating from earlier in the turn (turnStream.ts).
export const applyTurnEntry = (conversation: Conversation, entry: AttachEntry, turn: TurnContext, replay: boolean): void => {
    // Any other entry means the wait a provider_retry described is over, whatever happens next.
    if (entry.kind !== `fact` || entry.fact.kind !== `provider_retry`) {
        conversation.turn.providerRetry.value = undefined;
    }
    if (entry.kind === `patch`) {
        // An answer is proof its request left; the sandbox says so no other way then.
        if (entry.patch.op === `append` && entry.patch.row.role === `assistant`) {
            conversation.turn.departed(undefined);
        }
        applyPatchConsequence(conversation, entry.patch);
        return;
    }
    applyFact(conversation, entry.fact, turn, replay);
};
