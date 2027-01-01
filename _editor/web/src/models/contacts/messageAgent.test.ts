import "@intentic/testing/dom";
import { nextTick } from "vue";
import { freshChat, open, openDrafts, settle } from "../../testing/mountedChatList";
import { useChat } from "../conversations/run/useChat";
import { composeAgent, draftStrayAsk, startAgent } from "../fleet/agentActions";
import { agentOn, giveToAgent, giveToChat, messageAgentId } from "./messageAgent";

// What a press that fills a composer may do to words already in one: nothing. The owner lost a message prepared for other
// work to "Act with agent" (2026-12-25), since the chat it stood in had sent nothing yet and so passed for an empty one.

freshChat();
const chat = useChat();
const words = (): Record<string, string> => Object.fromEntries(chat.conversations.value.map((each) => [each.conversationId, each.draft.value]));

const message = (id: string, text: string) => ({ id, contact: `ada`, thread: `t-logos`, text, attachments: [] });
const TOTAL = message(`m-total`, `Tell me if the **total** should stay past “payment”.`);
const HEADER = message(`m-header`, `The header is in. A still, the flow recorded end to end, and the tokens it is drawn from.`);

it(`gives each message a draft of its own, beside the words being written for other work`, () => {
    const [mine] = openDrafts(1);
    giveToAgent(TOTAL, `ada-laptop`);
    giveToAgent(HEADER, `ada-laptop`);
    const held = words();
    expect(held[mine!]).toBe(`words 0`);
    expect(Object.keys(held)).toEqual([mine!, messageAgentId(TOTAL), messageAgentId(HEADER)]);
    // Who wrote and how it begins leads, so the two drafts read apart on their cards; the message's own quotes cannot close the prompt's.
    expect(held[messageAgentId(TOTAL)]!.split(`\n`)[0]).toBe(`From ada-laptop: “Tell me if the total should stay past 'payment'.”`);
    expect(held[messageAgentId(HEADER)]!.split(`\n`)[0]).toBe(`From ada-laptop: “The header is in. A still, the flow recorded end to end…”`);
    // The quote and the instruction are the whole draft. The only empty line is the caret's, under the instruction.
    // A blank line there showed up as a break the press had added to the message.
    for (const draft of [held[messageAgentId(TOTAL)]!, held[messageAgentId(HEADER)]!]) {
        const lines = draft.split(`\n`);
        expect(lines.filter((line) => line === ``)).toEqual([``]);
        expect(lines[1]).toContain(`messages show t-logos`);
    }
    expect(chat.activeId.value).toBe(messageAgentId(HEADER));
});

it(`gives a message to a chat already here after the words being written in it, and shows that chat`, () => {
    const agent = open(`a1`);
    agent.draft.value = `Also rename the tab`;
    giveToChat(`a1`, TOTAL, `ada-laptop`);
    const [kept, , from, ask] = agent.draft.value.split(`\n`);
    expect([kept, from]).toEqual([`Also rename the tab`, `From ada-laptop: “Tell me if the total should stay past 'payment'.”`]);
    expect(ask).toContain(`messages show t-logos`);
    expect(chat.activeId.value).toBe(`a1`);
    expect(agentOn(TOTAL)).toBeUndefined();
});

it(`opens the same draft on a second press, as the reader left it, closed or not`, async () => {
    giveToAgent(TOTAL, `ada-laptop`);
    const id = messageAgentId(TOTAL);
    chat.active.value.draft.value += `Yes, keep it.`;
    const written = chat.active.value.draft.value;
    startAgent();
    giveToAgent(TOTAL, `ada-laptop`);
    expect([chat.activeId.value, chat.draft.value]).toEqual([id, written]);

    chat.closeTabs(new Set([id]));
    await settle();
    expect(agentOn(TOTAL)?.status).toBe(`draft`);
    giveToAgent(TOTAL, `ada-laptop`);
    expect([chat.activeId.value, chat.draft.value]).toEqual([id, written]);
});

it(`never lends an emptied message's chat to other work, and offers the message afresh`, async () => {
    giveToAgent(TOTAL, `ada-laptop`);
    chat.draft.value = ``;
    composeAgent(`Set up the preview`);
    expect(chat.activeId.value).not.toBe(messageAgentId(TOTAL));
    await nextTick();
    expect(agentOn(TOTAL)).toBeUndefined();
});

it(`swaps one suggestion for the next while nobody touched it, and keeps it once they have`, () => {
    composeAgent(`Fix a bug`);
    const first = chat.activeId.value;
    composeAgent(`Explain this project`);
    expect(words()).toEqual({ [first]: `Explain this project` });

    chat.draft.value = `Explain this project to a designer`;
    composeAgent(`Fix a bug`);
    expect(words()).toEqual({ [first]: `Explain this project to a designer`, [chat.activeId.value]: `Fix a bug` });
    expect(chat.activeId.value).not.toBe(first);
});

it(`asks an agent about stranded work after what is already in its composer, once however often it is pressed`, () => {
    const agent = open(`a1`);
    agent.draft.value = `Also rename the tab`;
    draftStrayAsk(`a1`, [{ repo: `web`, branch: `side` }]);
    expect(agent.draft.value.startsWith(`Also rename the tab\n\nSome of your work is not on your own branch`)).toBe(true);

    const other = open(`a2`);
    draftStrayAsk(`a2`, [{ repo: `web`, branch: `side` }]);
    const asked = other.draft.value;
    draftStrayAsk(`a2`, [{ repo: `web`, branch: `side` }]);
    expect(other.draft.value).toBe(asked);
});
