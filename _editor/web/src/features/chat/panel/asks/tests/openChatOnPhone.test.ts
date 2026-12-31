import "@intentic/testing/dom";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { IconStub } from "@intentic/ui/testing";
import * as actualUi from "@intentic/ui";
import { createApp, h, nextTick, ref } from "vue";
import { queryClient } from "../../../../../lib/queryPersistence";

// "Open chat" on a page that is not the board. The chat is docked beside the page on a desk; a phone has no such panel,
// and until 2026-12-26 the press moved a tab nobody could see: every ask, run and notice that names an agent was dead there.

globalThis.Element.prototype.scrollIntoView ??= (): void => {};
const mobile = ref(true);
const realUi = { ...actualUi };
jest.doMock("@intentic/ui", () => ({ ...realUi, useDevice: () => ({ ...realUi.useDevice(), mobile }) }));
const { router } = await import("../../../../../router");
const { activeSandboxId } = await import("../../../../../app/storage/activeSandbox");
const { default: ChatAskChild } = await import("../ChatAskChild.vue");
const { draftConversation } = await import("../../../../../models/conversations/panel/useChat-reveal");
const { summonChat } = await import("../../../../../models/conversations/run/summon");
const { showById } = await import("../../../../../models/fleet/useAgents-actions");
const { useChat } = await import("../../../../../models/conversations/run/useChat");

activeSandboxId.value = `sbx-1`;
const walked = jest.spyOn(router, `push`).mockImplementation(() => Promise.resolve());
const places = (): string[] => walked.mock.calls.map(([to]) => String(to));

let unmount: (() => void) | undefined;
afterEach(() => {
    unmount?.();
    unmount = undefined;
    walked.mockClear();
});

const pressOpenChat = async (): Promise<void> => {
    const child = draftConversation(`child-1`);
    child.draft.value = `unsent words keep its card on the board`;
    summonChat({ kind: `reveal`, verb: `show`, entries: [child], focus: `child-1`, caret: false });
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(ChatAskChild, { agentId: `child-1`, kind: `question`, canDrive: true, askKey: `chat:child-1` }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    unmount = () => {
        app.unmount();
        el.remove();
    };
    await nextTick();
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Open chat`) === true)!.click();
    await nextTick();
};

it(`walks to the agent's own screen on a phone, whether its card is on the board or not`, async () => {
    mobile.value = true;
    await pressOpenChat();
    expect(places()).toEqual([expect.stringMatching(/\/agents\/child-1$/u)]);
    showById(`archived-1`);
    expect(places().at(-1)).toMatch(/\/agents\/archived-1$/u);
});

it(`stays on the page on a desk, where the chat beside it answers`, async () => {
    mobile.value = false;
    await pressOpenChat();
    expect(places()).toEqual([]);
    expect(useChat().activeId.value).toBe(`child-1`);
});
