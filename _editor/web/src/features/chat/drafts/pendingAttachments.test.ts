import { effectScope, nextTick, ref } from "vue";
import { startQueuedAttachments } from "../session/chatAttachments";
import { queueAttachment, takeQueuedAttachments } from "./pendingAttachments";
import type { PendingAttachment } from "./useChatAttachments";

// Files queued for a chat no pane has mounted yet: its runner takes them, in order, each once, when there is a sandbox to
// upload them to.
const scope = effectScope();
afterAll(() => scope.stop());

const follow = (conversationId: string, reachable = ref(true)) => {
    const attachments = ref<PendingAttachment[]>([]);
    const chat = { conversationId, attachments, box: ref<string>() };
    scope.run(() => startQueuedAttachments(() => [chat], reachable));
    return () => attachments.value.map(({ name, status }) => `${name} ${status}`);
};

it(`goes to its own chat, in order and once, as soon as the sandbox can take it`, async () => {
    const taken = jest.fn();
    const queue = (name: string, told?: () => void): void => queueAttachment({ conversationId: `c-1`, file: new File([name], name), taken: told });
    queue(`brief.docx`, taken);
    queue(`notes.md`);
    const reachable = ref(false);
    const [mine, twin, other] = [follow(`c-1`, reachable), follow(`c-1`, reachable), follow(`c-2`)];
    await nextTick();
    expect([mine(), taken.mock.calls.length]).toEqual([[], 0]);
    reachable.value = true;
    await nextTick();
    expect([mine(), twin(), other(), taken.mock.calls.length]).toEqual([[`brief.docx uploading`, `notes.md uploading`], [], [], 1]);
    queue(`later.txt`);
    await nextTick();
    expect([...mine(), ...twin()]).toHaveLength(3);
    expect(takeQueuedAttachments(`c-1`)).toEqual([]);
});
