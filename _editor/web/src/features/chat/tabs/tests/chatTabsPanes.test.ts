import { useChat } from "../../../../models/conversations/run/useChat";
import { chatFullSlot } from "../../../../workbench/window/panelSlots";
import { chatList, openDrafts, settle } from "../../../../testing/mountedChatList";

// What a press on a row does to the columns on screen, and that a chat focused from anywhere is scrolled into view.
const mountList = chatList();

afterEach(() => {
    chatFullSlot.value = null;
});

it(`gives a row a column of its own on Ctrl, and collapses the split on a plain click, closing nothing`, async () => {
    // A published full-window slot is the wide surface; columns are offered only there.
    chatFullSlot.value = document.createElement(`div`);
    const [a, b, c] = openDrafts(3) as [string, string, string];
    const chat = useChat();
    chat.setActive(a);
    const { row } = await mountList();
    row(b)!.dispatchEvent(new MouseEvent(`click`, { bubbles: true, ctrlKey: true }));
    await settle();
    expect(chat.panes.value).toEqual([a, b]);
    row(c)!.click();
    await settle();
    expect([chat.panes.value, chat.activeId.value]).toEqual([[c], c]);
    expect(chat.conversations.value.map((held) => held.conversationId)).toEqual([a, b, c]);
});

// Docked, the panel draws only the focused chat, so the split stays as the reader left it.
it(`leaves a stored split alone when the panel is docked`, async () => {
    const [a, b, c] = openDrafts(3) as [string, string, string];
    const chat = useChat();
    chat.setActive(a);
    chat.openBeside(b);
    const { row } = await mountList();
    row(c)!.click();
    await settle();
    expect([chat.panes.value, chat.activeId.value]).toEqual([[a, c], c]);
});

it(`scrolls the focused chat into view: as the list opens, as focus moves, and when it is picked again`, async () => {
    const chat = useChat();
    const [first, second] = openDrafts(6) as [string, string];
    const revealed: (string | undefined)[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement): void {
        revealed.push(this.dataset[`chatTab`]);
    };
    const after = async (act: () => unknown): Promise<string | undefined> => {
        revealed.length = 0;
        await act();
        await settle();
        return revealed.at(-1);
    };
    chat.setActive(first);
    expect(await after(() => mountList())).toBe(first);
    expect(await after(() => chat.setActive(second))).toBe(second);
    expect(await after(() => chat.setActive(second))).toBe(second);
});
