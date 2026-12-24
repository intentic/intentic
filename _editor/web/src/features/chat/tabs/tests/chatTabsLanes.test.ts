import { NO_ATTENTION } from "../../../../models/agent-status/agentStatus-lanes";
import { openAgentConversation } from "../../../../models/conversations/panel/useChat-reveal";
import { useChat } from "../../../../models/conversations/run/useChat";
import { agentSeed } from "../../../../models/fleet/useAgents-actions";
import { archived, setAgents } from "../../../../models/fleet/useAgents-registry";
import { runningTurn } from "../../../../testing/runningTurn";
import { agent, chatList, open, settle } from "../../../../testing/mountedChatList";

// The list places a chat by the fleet's rule and by nothing of its own, for a list mounted once and never remounted.
const mountList = chatList();

const WAITING = agent(`waiting`, { status: `awaiting`, attention: { ...NO_ATTENTION, question: true } });
const BUSY = agent(`busy`);
const DONE = agent(`done`, { status: `landed` });

// Regression: `v-show` on a `v-for` over a constant list applied once at mount and froze.
it(`draws a chat opened from the board in its own lane, and drops the lane its last chat left`, async () => {
    setAgents([WAITING, BUSY, DONE], 100);
    const { drawn } = await mountList();
    // A fresh mount starts with one untouched draft, the only chat in Active, swept once focus leaves it.
    expect(Object.keys(drawn())).toEqual([`Active`]);
    open(`waiting`);
    await settle();
    expect(drawn()).toEqual({ Attention: [`waiting`] });
    open(`done`);
    await settle();
    expect(drawn()).toEqual({ Attention: [`waiting`], Finished: [`done`] });
    useChat().closeTabs(new Set([`done`]));
    await settle();
    expect(drawn()).toEqual({ Attention: [`waiting`] });
});

it.each([
    [`Attention`, `waiting`],
    [`Active`, `busy`],
    [`Finished`, `done`],
])(`clears the %s lane alone from its header, even when the list goes mid-sweep`, async (lane, swept) => {
    setAgents([WAITING, BUSY, DONE], 100);
    const { button, hide } = await mountList();
    // The focused chat is never swept, so the last one opened is in another lane.
    const others = [`waiting`, `busy`, `done`].filter((id) => id !== swept);
    [swept, ...others].forEach(open);
    await settle();
    button(lane, /^Clear$/u)!.click();
    hide();
    await settle();
    expect(useChat().conversations.value.map((chat) => chat.conversationId)).toEqual(others);
});

// Finished never empties itself, so the list folds what it is done with: read, landed, owing nothing (doneFold.ts).
it(`folds the finished chats that owe nothing, opens them in place, and clears them all but the one in focus`, async () => {
    const owes: Record<string, object> = { done1: { seenAt: 1 }, done3: { status: `ready` } };
    setAgents(
        [0, 1, 2, 3, 4].map((at) => agent(`done${at}`, { status: `landed`, updatedAt: 2_000 - at, seenAt: 5_000, ...owes[`done${at}`] })),
        100,
    );
    const { drawn, button } = await mountList();
    [`done4`, `done3`, `done2`, `done1`, `done0`].forEach(open);
    await settle();
    // done0 is being read, done1 is news, done3 is not landed.
    expect(drawn()).toEqual({ Finished: [`done0`, `done1`, `done3`] });

    const fold = (): HTMLButtonElement => button(`Finished`, / done$/u)!;
    expect(fold().textContent?.trim()).toBe(`2 done`);
    fold().click();
    await settle();
    expect(drawn()[`Finished`]).toHaveLength(5);
    fold().click();
    // From under the fold: the one moved to comes out, and the one left goes in.
    open(`done4`);
    await settle();
    expect(drawn()).toEqual({ Finished: [`done1`, `done3`, `done4`] });

    button(`Finished`, /^Clear$/u)!.click();
    await settle();
    expect(useChat().conversations.value.map((chat) => chat.conversationId)).toEqual([`done4`]);
    expect(button(`Finished`, /^Clear$/u)).toBeUndefined();
});

// Regression: a refused turn was placed by its message count and read as Finished, while the board said Attention.
it(`puts a refused turn the roster has no card for in Attention`, async () => {
    const chat = useChat().active.value;
    chat.registered.value = true;
    chat.transcript.restoreMessages([{ role: `user`, text: `carry on` }]);
    chat.error.value = `Usage limit reached`;
    expect((await mountList()).drawn()).toEqual({ Attention: [chat.conversationId] });
});

it(`opens a settled chat straight into Finished, before its transcript arrives`, async () => {
    const { drawn } = await mountList();
    const opened = openAgentConversation({ id: `settled`, provider: `claude`, harness: `native`, sessionId: `session-1`, branch: `agent/settled` });
    await settle();
    expect(opened.transcript.messages.value).toHaveLength(0);
    expect(drawn()).toEqual({ Finished: [`settled`] });
});

describe(`a chat opened from a card in Attention, this window's roster holding nothing`, () => {
    const SPENT = agent(`spent`, { status: `error`, failureCode: `rate_limit`, sessionId: `session-spent`, branch: `agent/spent` });

    it(`stands where its card stood, until a turn runs here`, async () => {
        const { drawn } = await mountList();
        const opened = openAgentConversation(agentSeed(SPENT));
        await settle();
        expect(drawn()).toEqual({ Attention: [`spent`] });
        runningTurn(opened.turn);
        await settle();
        expect(drawn()).toEqual({ Active: [`spent`] });
    });

    // Regression: archived chats sat in a popped-out window's Attention long after the board had archived them.
    it(`settles in Finished once the roster answers without it, or it is read back from the archive`, async () => {
        const { drawn } = await mountList();
        openAgentConversation(agentSeed(SPENT));
        await settle();
        setAgents([], 100);
        await settle();
        expect(drawn()).toEqual({ Finished: [`spent`] });
        archived.value = [{ ...SPENT, archivedAt: 2_000, open: false, unread: false, unsent: false }];
        await settle();
        expect(drawn()).toEqual({ Finished: [`spent`] });
    });
});
