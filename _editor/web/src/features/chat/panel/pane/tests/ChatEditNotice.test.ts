import "@intentic/testing/dom";
import { STATE_DIR } from "@intentic/constants";
import { resetSandboxScope } from "@intentic/extension-api";
import { IconStub } from "@intentic/ui/testing";
import { type Component, computed, createApp, h, nextTick } from "vue";
import ChatQueue from "../../../composer/later/ChatQueue.vue";
import { rememberMedia } from "../../../drafts/attachmentPreviews";
import type { PendingAttachment } from "../../../drafts/useChatAttachments";
import { Conversation } from "../../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../../models/conversations/transcript/transcript";
import { runningTurn } from "../../../../../testing/runningTurn";
import ChatEditNotice from "../ChatEditNotice.vue";
import { conversationView, PANE_VIEW } from "../../../../../models/conversations/panel/useChat-view";

// The words over the composer that read the pane's conversation alone: an armed edit's way out, and the queue's promise.

const CHIP: PendingAttachment = { id: `u1`, name: `shot.png`, path: `${STATE_DIR}/a/shot.png`, status: `done`, progress: 100 };

let unmount: (() => void) | undefined;
const mountOver = (component: Component, chat: Conversation) => {
    const view = conversationView(computed(() => chat));
    const element = document.createElement(`div`);
    const app = createApp({ render: () => h(component) });
    app.provide(PANE_VIEW, view);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    unmount = () => app.unmount();
    return { view, element };
};

afterEach(() => {
    unmount?.();
    unmount = undefined;
    resetSandboxScope();
});

describe(`keeping both instead of editing`, () => {
    it(`forks at the edited prompt and hands the fork the half-written replacement`, async () => {
        const chat = new Conversation(`c1`);
        const rows: ChatMessage[] = [
            { id: 1, role: `user`, text: `first`, rewindIndex: 0 },
            { id: 2, role: `assistant`, text: `done` },
        ];
        chat.transcript.adopt(rows);
        chat.draft.value = `half a thought`;
        chat.transcript.beginEdit(chat.transcript.messages.value[0]!);
        chat.draft.value = `first, better`;
        chat.attachments.value = [CHIP];
        const { view, element } = mountOver(ChatEditNotice, chat);
        const fork = new Conversation(`fork`);
        const forkAt = jest.spyOn(view, `forkAt`).mockReturnValue(fork);
        await nextTick();

        [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Keep both`))?.click();

        expect(forkAt.mock.calls).toEqual([[0, `now`]]);
        expect(fork.draft.value).toBe(`first, better`);
        expect(fork.attachments.value).toEqual([CHIP]);
        // This pane's composer is back to what the pencil displaced.
        expect(chat.transcript.editing.value).toBeUndefined();
        expect(chat.draft.value).toBe(`half a thought`);
    });
});

describe(`the queue`, () => {
    it(`names when what waits goes, by what the turn is doing`, async () => {
        const chat = new Conversation(`c1`);
        chat.queue.value = { items: [{ id: `m1`, text: `and the docs`, voice: `person`, queuedAt: 1, revision: 1 }], revision: 1 };
        const { element } = mountOver(ChatQueue, chat);
        await nextTick();
        expect(element.textContent).toContain(`Goes out as soon as the agent is free`);

        runningTurn(chat.turn);
        await nextTick();
        expect(element.textContent).toContain(`Goes when this turn ends`);

        chat.transcript.adopt([{ id: 1, role: `assistant`, text: ``, permission: { requestId: `p1`, toolName: `Bash`, status: `pending` } }]);
        await nextTick();
        expect(element.textContent).toContain(`Goes in once you answer the request above`);
    });

    // Held, nothing goes by itself: the words stand at the transcript's foot as the prompt that did not go out
    // (ChatHeldMessages), so the composer's row would only be a second copy of them, with a second press.
    it(`leaves a held queue to the transcript, and draws nothing over the composer`, async () => {
        const chat = new Conversation(`c1`);
        chat.queue.value = {
            items: [{ id: `m1`, text: `and the docs`, voice: `person`, queuedAt: 1, revision: 1 }],
            revision: 1,
            paused: `refused`,
        };
        const { element } = mountOver(ChatQueue, chat);
        await nextTick();
        expect(element.textContent?.trim()).toBe(``);

        chat.queue.value = { ...chat.queue.value, revision: 2, paused: undefined };
        await nextTick();
        expect(element.textContent).toContain(`and the docs`);
        expect(element.textContent).toContain(`Goes out as soon as the agent is free`);
    });

    // The agent is free, yet the daemon lets nothing of the sandbox's go while a spent allowance holds the turn: the row
    // says when it goes instead, and offers no Send now that would let nothing go.
    it(`says a watch's report goes with the turn a spent allowance holds, and offers no Send now`, async () => {
        const chat = new Conversation(`c1`);
        chat.recordedEnding.value = { reason: `limit`, readyAt: Date.now() + 20 * 60_000, held: { ran: true } };
        chat.queue.value = { items: [{ id: `w1`, text: `Watch fired`, voice: `sandbox`, queuedAt: 1, revision: 1 }], revision: 1 };
        const { element } = mountOver(ChatQueue, chat);
        await nextTick();

        expect(element.textContent).toContain(`Goes with the held turn when the limit resets · about 20 min`);
        expect(element.textContent).not.toContain(`Send now`);

        // Once the allowance reopens nothing holds it, and the ordinary promise and press are back.
        chat.recordedEnding.value = { reason: `limit`, readyAt: Date.now() - 1_000, held: { ran: true } };
        await nextTick();
        expect(element.textContent).toContain(`Goes out as soon as the agent is free`);
        expect(element.textContent).toContain(`Send now`);
    });

    it(`draws a picture that waits with a message as one, and any other file by its name`, async () => {
        const chat = new Conversation(`c1`);
        const picture = `${STATE_DIR}/records/artifacts/attachments/a1/shot.png`;
        // The bytes this window uploaded it from, so the picture needs no daemon to be drawn.
        rememberMedia(picture, `image`, `blob:shot`);
        chat.queue.value = {
            items: [{ id: `m1`, text: `match this`, attachments: [picture, `notes/plan.md`], voice: `person`, queuedAt: 1, revision: 1 }],
            revision: 1,
        };
        const { element } = mountOver(ChatQueue, chat);
        await nextTick();

        expect(element.querySelector(`img`)?.getAttribute(`src`)).toBe(`blob:shot`);
        expect(element.querySelector(`img`)?.getAttribute(`alt`)).toBe(`shot.png`);
        expect(element.textContent).toContain(`plan.md`);
        expect(element.textContent).not.toContain(`shot.png`);
    });
});
