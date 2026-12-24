import "@intentic/testing/dom";
import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import { computed } from "vue";
import { NO_ATTENTION } from "../../../../models/agent-status/agentStatus-lanes";
import type { AgentStanding } from "../../../../models/agent-status/agentStatus-standing";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { inSetup, provided } from "../../../../testing/inSetup";
import { memoryReading, useHeldQueue } from "./heldQueue";

// Which row the held message's own line stands in for: the transcript leaves exactly that one out (ChatPaneTurns), so
// a wrong answer either draws the refusal twice or hides a row nothing else says.

const FIGURES = `Sandbox memory is low: 9.5 GiB of 10.0 GiB used.`;
const MEMORY: ChatMessage = { id: 3, role: `notice`, text: `${FIGURES} Your message is held: send it again to start anyway.`, noticeAction: `sendAnyway` };
type Queue = Omit<ConversationQueue, `revision`>;
const WAITING: Queue[`items`][number] = { id: `m1`, text: `fix the flaky test`, voice: `person`, queuedAt: 1, revision: 1 };
const REFUSED: Queue = { items: [WAITING], paused: `refused` };
const after = (over: Partial<ChatMessage> = {}): ChatMessage => ({ id: 4, role: `notice`, text: `Changes landed in your workspace.`, ...over });
const CARD = { failureCode: `sandbox-memory-low`, failure: `${FIGURES} Starting another agent now can slow the running ones down.` };

it.each<[string, readonly ChatMessage[], Queue, Pick<AgentStanding, `failureCode` | `failure`> | undefined, object]>([
    [`the low-memory row, while the queue still holds its words`, [MEMORY], REFUSED, undefined, { held: true, row: 3, reason: `memory`, detail: FIGURES }],
    [`the same row under a notice this window drew itself`, [MEMORY, after({ local: true })], REFUSED, undefined, { held: true, row: 3, reason: `memory`, detail: FIGURES }],
    [`no row once something followed it`, [MEMORY, after()], REFUSED, undefined, { held: true, reason: `refused` }],
    [`no row for a turn the sandbox kept, whose row carries its own press`, [{ ...MEMORY, sandboxHeld: true }], REFUSED, undefined, { held: true, reason: `refused` }],
    // A turn that ran nothing is never recorded: a chat opened a minute later has only the board's card to say why.
    [`no row, but memory still, from the board's card once the row is gone`, [], REFUSED, CARD, { held: true, reason: `memory`, detail: FIGURES }],
    [`no row under a stop`, [], { ...REFUSED, paused: `stopped` }, CARD, { held: true, reason: `stopped` }],
    [`nothing while the queue is going`, [MEMORY], { items: [WAITING] }, undefined, { held: false, reason: `refused` }],
    [`nothing with nothing waiting`, [MEMORY], { items: [], paused: `refused` }, undefined, { held: false, reason: `refused` }],
])(`stands in for %s`, (_name, rows, queue, card, expected) => {
    const chat = new Conversation(`c1`);
    chat.transcript.adopt([{ id: 1, role: `user`, text: `start` }, ...rows]);
    chat.queue.value = { revision: 1, ...queue };
    const view = conversationView(
        computed(() => chat),
        card === undefined ? undefined : () => ({ status: `error`, attention: NO_ATTENTION, ...card }),
    );
    const { result, stop } = inSetup(useHeldQueue, { provides: [provided(PANE_VIEW, view)] });
    expect<object>({ held: result.held.value, row: result.notice.value?.id, reason: result.reason.value, detail: result.detail.value }).toEqual(expected);
    stop();
});

it(`reads what was short as the refusal's first sentence, whose figures keep their points`, () => {
    expect(memoryReading(MEMORY.text)).toBe(FIGURES);
    expect(memoryReading(`Memory is low`)).toBe(`Memory is low`);
});
