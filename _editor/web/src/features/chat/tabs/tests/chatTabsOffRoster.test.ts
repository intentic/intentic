// Pins the fallback text a card shows for a chat off the fleet roster (title, no model, no cost), checked as text
// since jsdom lays nothing out.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { AgentsListSchema } from "@intentic/sandbox-contract/schemas/agents-list";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

// Stubs the daemon at the seam the list reaches it through, so the archive probe is asserted as a call.
const archived = jest.fn(async () => AgentsListSchema.parse({ agents: [], rev: 0 }));
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ agents: { archived } }) }));

import { VueQueryPlugin } from "@tanstack/vue-query";
import { type App, createApp, h, nextTick } from "vue";
import { modelLabelFor } from "../../../../models/providers/providerCatalog";
import { shortModelLabel } from "../../../../models/providers/shortModelLabel";
import { useChat } from "../../../../models/conversations/run/useChat";
import { queryClient } from "../../../../lib/queryPersistence";
import { router } from "../../../../router/index";
import ChatTabList from "../ChatTabList.vue";
import { IconStub } from "@intentic/ui/testing";

// Same globals a mounted chat needs as chatTabsReveal.test.ts: matchMedia, window.env, scrollIntoView.
(() => {
    globalThis.Element.prototype.scrollIntoView ??= (): void => {};
})();

let app: App | undefined;
let host: HTMLElement | undefined;
const mountList = async (): Promise<void> => {
    host = document.createElement(`div`);
    document.body.appendChild(host);
    app = createApp({ render: () => h(ChatTabList) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(host);
    await nextTick();
    await nextTick();
};

beforeEach(async () => {
    app?.unmount();
    app = undefined;
    host?.remove();
    localStorage.clear();
    resetSandboxScope();
    await nextTick();
});

// The model is named only where it tells two same-titled rows apart (ChatTabRow); which model the conversation answers
// for when the fleet cannot is modelOrProvider's, pinned in cardViewModel.test.ts.
it(`draws the title from the conversation when the fleet cannot resolve it, and no model on a lone row`, async () => {
    const chat = useChat();
    const conversation = chat.active.value;
    // Registered, so the join treats it as an agent merely off the roster, not a draft.
    conversation.registered.value = true;
    conversation.title.value = `Detached intentic chat · fix`;
    conversation.selection.apply({ kind: `set`, picks: { model: `claude-opus-4-5` } });
    // Cost is read off the rows: each turn's usage sits on the bubble its answer ended in.
    conversation.transcript.restoreMessages([{ role: `assistant`, text: `done`, usage: { costUsd: 7.02 } }]);

    await mountList();

    const card = host!.querySelector(`[data-chat-tab]`);
    expect(card?.textContent).toContain(`Detached intentic chat · fix`);
    expect(card?.textContent).not.toContain(shortModelLabel(modelLabelFor(`claude`, `claude-opus-4-5`)));
    // No spend from either half of the join: that's the board's fact, not the switcher's.
    expect(card?.textContent).not.toContain(`$7.02`);
});

it(`asks the daemon for the archive when an open chat is off the roster`, async () => {
    const chat = useChat();
    chat.active.value.registered.value = true;
    archived.mockClear();

    await mountList();

    expect(archived).toHaveBeenCalledWith();
});

it(`prints no spend at all, so a restored chat cannot print a zero`, async () => {
    const chat = useChat();
    const conversation = chat.active.value;
    conversation.registered.value = true;
    conversation.title.value = `Pipeline triggers · implement`;

    await mountList();

    expect(host!.querySelector(`[data-chat-tab]`)?.textContent).not.toContain(`$0`);
});
