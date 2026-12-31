import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { installI18n } from "@intentic/ui/i18n";
import { type Component, computed, nextTick } from "vue";
import { conversationView, PANE_VIEW } from "../../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../../models/conversations/session/conversation";
import { provided } from "../../../../../testing/inSetup";
import { mounting } from "../../../../../testing/mounting";
import { runningTurn } from "../../../../../testing/runningTurn";
import ChatQueue from "../../../composer/later/ChatQueue.vue";
import type { PendingAttachment } from "../../../drafts/useChatAttachments";
import ChatEditNotice from "../ChatEditNotice.vue";

// What stands over the composer and reads the pane's conversation alone: an armed edit's way out, and the queue's promise.

const mount = mounting();
const over = (component: Component) => {
    const chat = new Conversation(`c1`);
    const view = conversationView(computed(() => chat));
    const element = mount(component, {}, { provides: [provided(PANE_VIEW, view)], plugins: [installI18n] });
    return {
        chat,
        view,
        element,
        said: async (): Promise<string> => {
            await nextTick();
            return element.textContent ?? ``;
        },
    };
};
afterEach(() => resetSandboxScope());

it(`keeps both instead of editing: forks at the edited prompt with the half-written replacement and its files`, async () => {
    const chip: PendingAttachment = { id: `u1`, name: `shot.png`, path: `/a/shot.png`, status: `done`, progress: 100 };
    const { chat, view, element } = over(ChatEditNotice);
    chat.transcript.adopt([
        { id: 1, role: `user`, text: `first`, rewindIndex: 0 },
        { id: 2, role: `assistant`, text: `done` },
    ]);
    chat.draft.value = `half a thought`;
    chat.transcript.beginEdit(chat.transcript.messages.value[0]!);
    chat.draft.value = `first, better`;
    chat.attachments.value = [chip];
    const fork = new Conversation(`fork`);
    const forkAt = jest.spyOn(view, `forkAt`).mockReturnValue(fork);
    await nextTick();
    [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Keep both`))!.click();
    expect(forkAt.mock.calls).toEqual([[0, `now`]]);
    expect([fork.draft.value, fork.attachments.value]).toEqual([`first, better`, [chip]]);
    // This pane's composer is back to what the pencil displaced.
    expect([chat.transcript.editing.value, chat.draft.value]).toEqual([undefined, `half a thought`]);
});

describe(`the queue`, () => {
    const queue = (paused?: `refused`) => ({
        items: [{ id: `m1`, text: `and the docs`, voice: `person` as const, queuedAt: 1, revision: 1 }],
        revision: 1,
        paused,
    });

    // Held, nothing goes by itself: the words stand at the transcript's foot (ChatHeldMessages), so a row here would only
    // be a second copy of them, with a second press.
    it(`promises when what waits goes, by what the turn is doing, and leaves a held queue to the transcript`, async () => {
        const { chat, said } = over(ChatQueue);
        chat.queue.hear(queue(`refused`));
        expect((await said()).trim()).toBe(``);
        chat.queue.hear(queue());
        expect(await said()).toContain(`Goes out as soon as the agent is free`);
        runningTurn(chat.turn);
        expect(await said()).toContain(`Goes when this turn ends`);
        chat.transcript.adopt([{ id: 1, role: `assistant`, text: ``, permission: { requestId: `p1`, toolName: `Bash`, status: `pending` } }]);
        expect(await said()).toContain(`Goes in once you answer the request`);
    });

    // They all go in one turn, so the line is the first of them and the rest are a press away, each with a door of its own.
    it(`stands on the first of several, with every one of them behind its count`, async () => {
        const { chat, element, said } = over(ChatQueue);
        const items = [`and the docs`, `then ship it`].map((text, at) => ({ id: `m${at}`, text, voice: `person` as const, queuedAt: at, revision: 1 }));
        chat.queue.hear({ items, revision: 1 });
        expect(await said()).toContain(`and the docs`);
        expect(await said()).not.toContain(`then ship it`);
        [...element.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `+1`)!.click();
        await nextTick();
        expect([...document.querySelectorAll(`[data-queue-row] p.text-content`)].map((row) => row.textContent)).toEqual([`and the docs`, `then ship it`]);
    });

    // The agent is free, yet the daemon lets nothing of the sandbox's go while a spent allowance holds the turn.
    it(`says a watch's report goes with the turn a spent allowance holds, offering no Send now until it reopens`, async () => {
        const { chat, said } = over(ChatQueue);
        const held = (readyAt: number) => (chat.recordedEnding.value = { reason: `limit`, readyAt, held: { ran: true } });
        held(Date.now() + 20 * 60_000);
        chat.queue.hear({ items: [{ id: `w1`, text: `Watch fired`, voice: `sandbox`, queuedAt: 1, revision: 1 }], revision: 1 });
        expect(await said()).toContain(`Goes with the held turn when the limit resets`);
        expect(await said()).not.toContain(`Send now`);
        held(Date.now() - 1_000);
        expect(await said()).toContain(`Send now`);
    });
});
