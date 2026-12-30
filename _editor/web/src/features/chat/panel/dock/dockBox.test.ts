// A press over the message box and what is in the box, one message out of the whole pane: the line, the composer's own send and
// the box it empties, none of them stood in for.
import { button, card, composer, mountPanel, settle, useMountedPanel } from "../../../../testing/mountedChatPanel";
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { NO_ATTENTION } from "../../../../models/agent-status/agentStatus-lanes";
import { useChat } from "../../../../models/conversations/run/useChat";
import { runningTurn } from "../../../../testing/runningTurn";

useMountedPanel();

const WORDS = `but keep the old logo`;
const STYLE: LeftOpenItem = { id: `q1`, kind: `owner`, asks: `yes-no`, text: `Should the other page get the same style?` };
const LICENCE: ChatMessage = {
    id: 1,
    role: `assistant`,
    text: ``,
    question: {
        requestId: `q1`,
        status: `pending`,
        questions: [{ question: `Which licence?`, header: ``, multiSelect: false, options: [{ label: `MIT`, description: `` }, { label: `GPL`, description: `` }] }],
    },
};

const type = async (words: string): Promise<void> => {
    composer().value = words;
    composer().dispatchEvent(new Event(`input`, { bubbles: true }));
    await settle();
};

// 2026-12-30, in the chat this was reported from: only "→ Yes." reached the agent, and the box was empty.
it(`sends "Yes" to what the last reply asked and the words under it as one message, and empties the box`, async () => {
    const chat = useChat().active.value;
    const say = jest.spyOn(chat.turn, `say`).mockResolvedValue(undefined);
    card.value = {
        id: chat.conversationId,
        title: `Restyle the page`,
        provider: `claude`,
        harness: `native`,
        status: `idle`,
        updatedAt: 2_000,
        attention: { ...NO_ATTENTION, leftOpen: true },
        leftOpen: { at: 1_000, run: `r1`, items: [STYLE] },
        open: true,
        unread: false,
        unsent: false,
    };
    await mountPanel();
    await type(WORDS);
    button(`Yes`)!.click();
    await settle();
    expect(say.mock.calls.map(([text]) => text)).toEqual([`${STYLE.text}\n→ Yes.\n\n${WORDS}`]);
    expect(composer().value).toBe(``);
});

it(`answers a card with the option pressed and the words under it, and empties the box`, async () => {
    const chat = useChat().active.value;
    const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValue(true);
    chat.transcript.adopt([LICENCE]);
    runningTurn(chat.turn);
    await mountPanel();
    await type(WORDS);
    button(`MIT`)!.click();
    await settle();
    expect(reply.mock.calls).toEqual([[`q1`, { kind: `question`, answers: { "Which licence?": [`MIT`, WORDS] } }]]);
    expect(composer().value).toBe(``);
});

/** The same question with its options to be read first, so it is a card: a pick, then a press. */
const asCard = (): ChatMessage => {
    const [ask] = LICENCE.question!.questions;
    return { ...LICENCE, question: { ...LICENCE.question!, questions: [{ ...ask!, options: [{ label: `MIT`, description: `Anyone may sell it.` }] }] } };
};

it.each([`Submit`, `Reply`])(`sends what is picked on a card and the words under it at %s alike, only the box's own press bright`, async (press) => {
    const chat = useChat().active.value;
    const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValue(true);
    chat.transcript.adopt([asCard()]);
    runningTurn(chat.turn);
    await mountPanel();
    button(`MIT`)!.click();
    await settle();
    const neutral = (label: string): boolean | undefined => button(label)?.classList.contains(`p-button-secondary`);
    expect([neutral(`Submit`), neutral(`Reply`)]).toEqual([false, undefined]);
    await type(WORDS);
    expect([neutral(`Submit`), neutral(`Reply`)]).toEqual([true, false]);
    button(press)!.click();
    await settle();
    expect(reply.mock.calls).toEqual([[`q1`, { kind: `question`, answers: { "Which licence?": [`MIT`, WORDS] } }]]);
    expect(composer().value).toBe(``);
});
