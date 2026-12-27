import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { computed, nextTick, reactive, ref, shallowRef } from "vue";
import { conversationView } from "../../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../../models/conversations/session/conversation";
import type { PendingAttachment } from "../../../drafts/useChatAttachments";
import { providerAccounts } from "../../../../../models/providers/providerAccounts";
import type { SendIntent } from "../../../composer/composerIntent";
import { inputHistoryFor } from "../../../drafts/inputHistory";

// Pins when Cmd/Ctrl+Enter's draft leaves for a new agent, and what it takes with it.

const startAgent = jest.fn((..._args: unknown[]) => `new`);
jest.doMock(`../../../../../models/fleet/agentActions`, () => ({ startAgent }));
const { useFreshAgentSend } = await import(`../freshAgentSend`);

// Claude connected, so the draft has a model to go with.
const setup = (files: PendingAttachment[] = []) => {
    providerAccounts.value = { claude: [{ id: `a1`, label: `Claude`, connectedAt: 1 }] };
    const chat = new Conversation(`c1`);
    chat.registered.value = true;
    chat.draft.value = `  do the other thing  `;
    chat.attachments.value = files;
    const intent = ref<SendIntent>(`idle`);
    const refusal = ref<string>();
    const host = { view: conversationView(computed(() => chat)), history: shallowRef(inputHistoryFor(`sb-fresh`)), intent, refusal };
    return { chat, host, intent, refusal, fresh: useFreshAgentSend(host) };
};
afterEach(() => {
    startAgent.mockClear();
    resetSandboxScope();
});

it(`leaves the box with its files for a new agent's first message`, () => {
    const file = { name: `a.png`, path: `/tmp/a.png` };
    const { chat, host, fresh } = setup([{ ...file, id: `u1`, status: `done`, progress: 1 }]);
    expect(fresh.start()).toBe(true);
    expect(startAgent.mock.calls).toEqual([[`do the other thing`, undefined, undefined, { files: [file] }]]);
    expect([chat.draft.value, chat.attachments.value, host.history.value.recallable]).toEqual([``, [], true]);
});

// Files stage while the sandbox is away and go up once it is back: a message naming one that is not there yet would open the
// new agent without it.
it(`waits in the box for a file still on its way up`, async () => {
    const file: PendingAttachment = reactive({ id: `u1`, name: `a.png`, path: `/tmp/a.png`, status: `uploading`, progress: 0 });
    const { chat, fresh } = setup([file]);
    expect(fresh.start()).toBe(true);
    expect([startAgent.mock.calls.length, chat.held.standing.value, chat.draft.value]).toEqual([0, true, `  do the other thing  `]);
    file.status = `done`;
    await nextTick();
    expect([startAgent.mock.calls.length, chat.held.standing.value, chat.draft.value]).toEqual([1, false, ``]);
});

it.each<[string, (at: ReturnType<typeof setup>) => void]>([
    [`a chat with nothing sent yet, which already is a new agent`, ({ chat }) => void (chat.registered.value = false)],
    [`words bound to a place in this chat`, ({ intent }) => void (intent.value = `place`)],
    [`an edit`, ({ intent }) => void (intent.value = `edit`)],
    [`an answer to a plan`, ({ intent }) => void (intent.value = `plan`)],
    [`a refused send`, ({ refusal }) => void (refusal.value = `Still uploading`)],
    [`an empty box`, ({ chat }) => void (chat.draft.value = `   `)],
])(`keeps the draft here for %s`, (_name, arrange) => {
    const at = setup();
    at.intent.value = `steer`;
    expect(at.fresh.offered.value).toBe(true);
    arrange(at);
    const draft = at.chat.draft.value;
    expect([at.fresh.offered.value, at.fresh.start(), at.chat.draft.value]).toEqual([false, false, draft]);
    expect(startAgent).not.toHaveBeenCalled();
});
