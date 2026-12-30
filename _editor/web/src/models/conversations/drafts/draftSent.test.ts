// What a message leaves in the message box as the sandbox takes it: the words it carried go, and no others. End to end over
// a real chat bound to its draft, against a sandbox that clears the draft a message names (agent.routes.ts `run`).
import { resetSandboxScope } from "@intentic/extension-api";
import type { ComposerDraft, DraftWrite } from "@intentic/sandbox-contract/schemas/composer-drafts";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { ref } from "vue";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

let held: ComposerDraft | undefined;
let revision = 0;
const agents = {
    drafts: async () => ({ drafts: held === undefined ? [] : [held], revision, reactions: {} }),
    writeDraft: async (write: DraftWrite) => {
        revision += 1;
        held = { conversationId: write.id, text: write.text, attachments: write.attachments, since: 1, revision };
        return { draft: held };
    },
    clearDraft: async ({ revision: only }: { id: string; revision?: number }) => {
        held = held?.revision === only ? undefined : held;
        return {};
    },
};
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ agents }) }));
jest.doMock("../../../client/sandbox/useSandbox", () => {
    const activeSandboxId = ref<string | undefined>(`sb1`);
    return { useSandbox: () => ({ activeSandboxId, reachable: ref(true) }), sandboxKey: (...parts: unknown[]) => [...parts, activeSandboxId] };
});

const { Conversation } = await import("../session/conversation");
const { messageRequestBody } = await import("../run/messageRequest");
const { bindComposer } = await import("./composerBinding");
const { draftsMoved } = await import("./composerDrafts");

const SHOT = { id: `f1`, name: `shot.png`, path: `a/shot.png`, status: `done` as const, progress: 1 };
const settled = (): Promise<void> => advanceTimersByTimeAsync(500);

let unbind: () => void;
let chat: InstanceType<typeof Conversation>;
/** Puts a message through the sandbox's door: it takes the words, clears the draft they name, and says drafts moved. */
const take = async (text: string, paths: readonly string[] = []): Promise<void> => {
    const body = messageRequestBody(chat, { text, attachments: paths.map((path) => ({ name: path, path })), messageId: `m1`, editorContext: undefined });
    if (body.draft !== undefined) {
        await agents.clearDraft({ id: `c1`, revision: body.draft });
    }
    draftsMoved();
    await settled();
};

beforeEach(() => {
    jest.useFakeTimers();
    held = undefined;
    revision = 0;
    localStorage.clear();
    resetSandboxScope();
    chat = new Conversation(`c1`);
    unbind = bindComposer(chat);
});
afterEach(() => {
    unbind();
    jest.useRealTimers();
});

// 2026-12-30: "Yes" pressed over a half-written message sent the answer alone and emptied the box.
it(`leaves words the message did not carry in the box`, async () => {
    chat.draft.value = `but keep the old logo`;
    await settled();
    await take(`Same style there too?\n→ Yes.`);
    expect([chat.draft.value, held?.text]).toEqual([`but keep the old logo`, `but keep the old logo`]);
});

it.each([
    [`alone`, `but keep the old logo`],
    [`after the answers sent with them`, `Same style there too?\n→ Yes.\n\nbut keep the old logo`],
])(`takes words that went out %s from the box of every window`, async (_how, message) => {
    chat.draft.value = ` but keep the old logo\n`;
    await settled();
    await take(message);
    expect([chat.draft.value, held]).toEqual([``, undefined]);
});

it(`leaves a file the message did not carry, and takes one it did`, async () => {
    chat.attachments.value = [SHOT];
    await settled();
    await take(`Same style there too?\n→ Yes.`);
    expect(chat.attachments.value.map(({ path }) => path)).toEqual([SHOT.path]);
    await take(`Same style there too?\n→ Yes.`, [SHOT.path]);
    expect([chat.attachments.value, held]).toEqual([[], undefined]);
});

it(`clears the draft of a box emptied as its words left, and keeps what was typed since`, async () => {
    chat.draft.value = `the first one`;
    await settled();
    chat.draft.value = ``;
    await take(`the first one`);
    expect(held).toBeUndefined();
    chat.draft.value = `the second one`;
    await settled();
    await take(`the first one`);
    expect(chat.draft.value).toBe(`the second one`);
});
