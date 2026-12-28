// The slot at the end of the composer's row: Stop while a turn runs and there is nothing to send, Send otherwise. A turn
// only the board's card says runs (another window, a wake or the resume pass started it) counts too: the composer used to
// read idle over it (2026-10-28, snug-condor-4nbi), offering Send where Stop belonged.
import { card, mountPanel, settle, useMountedPanel } from "../../../testing/mountedChatPanel";
import { useChat } from "../../../models/conversations/run/useChat";
import { NO_ATTENTION } from "../../../models/agent-status/agentStatus-lanes";
import * as agentActionsOriginal from "../../../models/fleet/agentActions";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import type { ChatMessage } from "../../../models/conversations/transcript/transcript";
import { runningTurn } from "../../../testing/runningTurn";

// The board's Stop, caught: what it sends is pinned in useChat-view.test.ts.
const stopAgent = jest.fn((_id: string, _at?: string) => Promise.resolve());
jest.doMock(`../../../models/fleet/agentActions`, () => ({ ...agentActionsOriginal, stopAgent }));

useMountedPanel();
afterEach(() => void stopAgent.mockClear());

// The send's caret is half of the send, not a button of its own in the row's order.
const slot = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>(`button.composer-send:not(.composer-split-caret)`)];
const labels = (): string[] => slot().map((element) => element.ariaLabel ?? ``);

const cardOf = (id: string, status: FleetAgent[`status`]): FleetAgent => ({
    id,
    title: `Fix the parser`,
    provider: `claude`,
    harness: `native`,
    status,
    run: `r-elsewhere`,
    updatedAt: 2_000,
    attention: NO_ATTENTION,
    open: true,
    unread: false,
    unsent: false,
});

// A resume runs nothing until its re-run starts: a Stop there found no run to end, and the board refuses it too.
it(`offers Stop for a turn only the card says runs, stops it the board's way, and hands back Send as it unwinds`, async () => {
    const { conversationId } = useChat().active.value;
    card.value = cardOf(conversationId, `running`);
    await mountPanel();
    expect(labels()).toEqual([`Stop generating`]);
    slot()[0]!.click();
    expect(stopAgent.mock.calls).toEqual([[conversationId, undefined]]);

    for (const status of [`stopping`, `resuming`, `idle`] as const) {
        card.value = cardOf(conversationId, status);
        await settle();
        expect([status, ...labels()]).toEqual([status, `Send`]);
    }
});

it(`gives the slot to Stop for a turn this window follows, back to Send at the first word, and greys a refused Send`, async () => {
    const conversation = useChat().active.value;
    await mountPanel();
    expect(labels()).toEqual([`Send`]);

    const stop = jest.spyOn(conversation.turn, `stop`).mockReturnValue(undefined);
    runningTurn(conversation.turn);
    await settle();
    expect(labels()).toEqual([`Stop generating`]);
    slot()[0]!.click();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stopAgent).not.toHaveBeenCalled();

    conversation.draft.value = `use the other branch`;
    await settle();
    expect(slot().map((element) => [element.ariaLabel, element.disabled])).toEqual([
        [`Stop generating`, false],
        [`Send`, false],
    ]);
    // Refusing words already typed, it stays on screen: its hover is what says why.
    conversation.attachments.value = [{ id: `a-1`, name: `shot.png`, path: `shot.png`, status: `uploading`, progress: 0.4 }];
    await settle();
    expect(slot().at(-1)).toMatchObject({ ariaLabel: `Send`, disabled: true });
});

// 2026-12-28: the pane failed to open at all over one: whether Send has a caret was read before the half it turns on was made.
it(`opens on a card with words already in the box, as one press that replies to a question and never to a plan`, async () => {
    const conversation = useChat().active.value;
    const raise = (row: Partial<ChatMessage>): void => {
        conversation.transcript.adopt([{ id: 1, role: `assistant`, text: ``, ...row }]);
        runningTurn(conversation.turn);
    };
    raise({ question: { requestId: `q1`, status: `pending`, questions: [{ question: `Which?`, header: ``, multiSelect: false, options: [{ label: `A`, description: `` }] }] } });
    conversation.draft.value = `neither`;
    await mountPanel();
    expect(slot().map((element) => [element.ariaLabel, element.textContent?.trim()])).toEqual([[`Stop the turn`, ``], [`Reply`, `Reply`]]);

    raise({ plan: { requestId: `p1`, status: `pending`, text: `1. Do it` } });
    await settle();
    expect(slot().map((element) => [element.ariaLabel, element.textContent?.trim()])).toEqual([[`Stop the turn`, ``], [`Send`, ``]]);
});
