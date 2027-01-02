import { chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import { failureCourseOf } from "@intentic/sandbox-contract/policy/failure-codes";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { ChatState } from "@intentic/sandbox-contract/schemas/chat-state";
import { permissionAskOf, type Progress, progressSummary } from "./progress.js";
import type { Run } from "./run.js";
import type { StoredRecord } from "./store.js";

// A CONVERSATION'S CARD, as the board and the chat's header read one (the contract's AgentSummary): the record's facts,
// and while a turn runs, that turn's. A conversation here works straight in the reader's folder, so nothing on its card
// speaks of a branch, a private copy or landing.

// What a running turn adds to its conversation's card.
export interface LiveTurn {
    readonly run: Run;
    // The step it is on, its list, and the cards it is parked on, for the board's "needs you".
    readonly progress: Progress;
    readonly stopping: boolean;
    // What the reader said while it ran, in the order it goes out as the next turn.
    readonly queue: readonly WaitingMessage[];
    // Moves with every change to `queue`.
    readonly queueRevision: number;
}

// One message waiting for the turn after this one.
export interface WaitingMessage {
    readonly id: string;
    readonly prompt: string;
    readonly attachments: readonly string[];
    readonly queuedAt: number;
    readonly revision: number;
}

// The waiting messages as the chat draws them under the running turn (the contract's ConversationQueue). Nothing here
// holds them back: they go out, as one turn, the moment this one ends.
export const queueOf = (live: LiveTurn): NonNullable<AgentSummary[`queue`]> => ({
    revision: live.queueRevision,
    items: live.queue.map((message) => {
        const item: NonNullable<AgentSummary[`queue`]>[`items`][number] = {
            id: message.id,
            text: message.prompt,
            voice: `person`,
            queuedAt: message.queuedAt,
            revision: message.revision,
        };
        if (message.attachments.length > 0) {
            item.attachments = [...message.attachments];
        }
        return item;
    }),
});

const liveStatus = (live: LiveTurn): AgentSummary[`status`] => {
    if (live.stopping) {
        return `stopping`;
    }
    return live.progress.parked.size > 0 ? `awaiting` : `running`;
};

const attentionOf = (live: LiveTurn | undefined): AgentSummary[`attention`] => {
    let plan = false;
    let question = false;
    let permission = false;
    if (live !== undefined) {
        for (const card of live.progress.parked.values()) {
            const { kind } = card;
            if (kind === `plan`) {
                plan = true;
            } else if (kind === `question`) {
                question = true;
            } else {
                permission = true;
            }
            if (plan && question && permission) {
                break;
            }
        }
    }
    return { plan, question, permission, capability: false, credential: false, conflict: false, need: false };
};

// What the chat shows and which presses work, by the rule a sandbox states it with. Nothing here holds or books a turn,
// so one that was stopped, cut or failed partway is carried on by a press alone, and one that failed on something to
// repair first (an agent not signed in) offers none until that is done. A Continue is named by the turn it answers.
const chatOf = (record: StoredRecord, live: LiveTurn | undefined, status: AgentSummary[`status`]): ChatState =>
    chatStateOf({
        status,
        run: live?.run.id,
        asks: live?.progress.parked.keys().next().value,
        ending: status === `error` && failureCourseOf(record.failureCode) !== `carry` ? undefined : { reason: `stopped` },
        continues: { id: `turn-${record.turns}` },
    });

// What only a running turn can say of its conversation, applied directly onto the freshly built card.
const applyLiveFacts = (card: AgentSummary, live: LiveTurn): void => {
    card.startedAt = live.run.startedAt;
    card.run = live.run.id;
    const { activity, checklist } = progressSummary(live.progress);
    if (activity !== undefined) {
        card.activity = activity;
    }
    if (checklist !== undefined) {
        card.checklist = checklist;
    }
    const permissionAsk = permissionAskOf(live.progress);
    if (permissionAsk !== undefined) {
        card.permissionAsk = permissionAsk;
    }
    // Said for as long as the turn has ever had one, the drained one included: a reader replaces its copy by
    // revision and keeps the last it heard when a card names none, so an empty queue has to be said to be seen.
    if (live.queueRevision > 0) {
        card.queue = queueOf(live);
    }
};

export const cardOf = (record: StoredRecord, live: LiveTurn | undefined): AgentSummary => {
    const status = live === undefined ? record.status : liveStatus(live);
    const card: AgentSummary = {
        id: record.id,
        status,
        chat: chatOf(record, live, status),
        provider: record.provider,
        harness: `native`,
        updatedAt: record.updatedAt,
        attention: attentionOf(live),
        turns: record.turns,
        toolUses: record.toolUses,
    };
    if (record.title !== undefined) {
        card.title = record.title;
    }
    if (record.sessionId !== undefined) {
        card.sessionId = record.sessionId;
    }
    if (record.model !== undefined) {
        card.model = record.model;
    }
    if (record.effort !== undefined) {
        card.effort = record.effort;
    }
    if (record.asks !== true) {
        card.autoApprove = `own`;
    }
    if (record.failure !== undefined && live === undefined) {
        card.failure = record.failure;
        if (record.failureCode !== undefined) {
            card.failureCode = record.failureCode;
        }
    }
    if (record.seenAt !== undefined) {
        card.seenAt = record.seenAt;
    }
    if (record.archivedAt !== undefined) {
        card.archivedAt = record.archivedAt;
    }
    if (record.inputTokens !== undefined) {
        card.inputTokens = record.inputTokens;
    }
    if (record.outputTokens !== undefined) {
        card.outputTokens = record.outputTokens;
    }
    if (record.contextTokens !== undefined) {
        card.contextTokens = record.contextTokens;
    }
    if (record.contextWindow !== undefined) {
        card.contextWindow = record.contextWindow;
    }
    if (live !== undefined) {
        applyLiveFacts(card, live);
    }
    return card;
};
