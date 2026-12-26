// The phone board's line: a press opens a new agent's composer over the board, what is not sent is read in the line and
// taken up again where it stopped, and a send closes the sheet and names the agent it started. The composer inside is the
// chat's own and has suites of its own, so one with a box and a mic stands in for it.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { waitFor } from "@intentic/testing/bun";
import { defineComponent, h, nextTick } from "vue";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { mounting } from "../../../../testing/mounting";

const listen = jest.fn();
jest.doMock("../../../chat/panel/ChatPane.vue", () => ({
    default: defineComponent({
        props: { conversation: { type: Object, required: true } },
        setup(props, { expose }) {
            expose({ listen });
            const conversation = props.conversation as Conversation;
            return () =>
                h(`form`, [
                    h(`textarea`, {
                        value: conversation.draft.value,
                        onInput: (event: Event) => (conversation.draft.value = (event.target as HTMLTextAreaElement).value),
                    }),
                ]);
        },
    }),
}));

const { default: BoardAsk } = await import("./BoardAsk.vue");
const { useChat } = await import("../../../../models/conversations/run/useChat");

const onPage = mounting();
const sent = jest.fn();
const board = (): HTMLElement => onPage(BoardAsk, { onSent: sent });

const line = (page: HTMLElement): HTMLButtonElement => page.querySelector<HTMLButtonElement>(`[data-board-ask] button[aria-haspopup]`)!;
const sheet = (): HTMLElement | null => document.querySelector<HTMLElement>(`[role="dialog"]`);
const box = (): HTMLTextAreaElement | null => sheet()?.querySelector(`textarea`) ?? null;
const opened = async (page: HTMLElement): Promise<HTMLTextAreaElement> => {
    line(page).click();
    await waitFor(() => expect(box()).not.toBeNull());
    await nextTick();
    return box()!;
};
const write = async (field: HTMLTextAreaElement, words: string): Promise<void> => {
    field.value = words;
    field.dispatchEvent(new Event(`input`, { bubbles: true }));
    await nextTick();
};
const escape = async (): Promise<void> => {
    box()!.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true, cancelable: true }));
    await waitFor(() => expect(sheet()).toBeNull());
};

beforeEach(() => {
    resetSandboxScope();
    listen.mockClear();
    sent.mockClear();
});

it("reads what was not sent in the line, and takes it up in the same chat", async () => {
    const page = board();
    expect(line(page).getAttribute(`aria-label`)).toBe(`What should a new agent do?`);
    await write(await opened(page), `fix the login\nredirect`);
    const asked = useChat().activeId.value;
    await escape();
    expect(line(page).textContent?.trim()).toBe(`fix the login redirect`);
    expect((await opened(page)).value).toBe(`fix the login\nredirect`);
    expect(useChat().activeId.value).toBe(asked);
});

it("closes on a send and says which agent it started", async () => {
    const page = board();
    await write(await opened(page), `fix the login redirect`);
    const conversation = useChat().active.value;
    conversation.draft.value = ``;
    conversation.registered.value = true;
    await waitFor(() => expect(sheet()).toBeNull());
    expect(sent.mock.calls).toEqual([[conversation.conversationId]]);
    expect(line(page).getAttribute(`aria-label`)).toBe(`What should a new agent do?`);
});

it("starts hearing at once from the line's mic", async () => {
    const page = board();
    page.querySelector<HTMLButtonElement>(`button[aria-label="Dictate to a new agent"]`)!.click();
    await waitFor(() => expect(listen).toHaveBeenCalledTimes(1));
});
