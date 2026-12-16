import { effectScope, nextTick, ref } from "vue";
import type { PendingAttachment } from "./useChatAttachments";
import { startQueuedAttachments } from "../session/chatAttachments";
import { queueAttachment, takeQueuedAttachments } from "./pendingAttachments";

const file = (name: string): File => new File([`bytes of ${name}`], name, { type: `text/plain` });

// Only the runner and a conversation. There is no mounted composer to take a handoff.
const follow = (conversationId: string, reachable = ref(true)) => {
    const attachments = ref<PendingAttachment[]>([]);
    const chat = { conversationId, attachments, box: ref<string>() };
    const scope = effectScope();
    scope.run(() => startQueuedAttachments(() => [chat], reachable));
    return {
        get attached() {
            return attachments.value.map((entry) => entry.name);
        },
        attachments,
        stop: () => scope.stop(),
    };
};

const stops: (() => void)[] = [];
afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    // Whatever a case left queued goes with it.
    takeQueuedAttachments(`c-1`);
    takeQueuedAttachments(`c-2`);
});

describe(`files queued for a chat`, () => {
    it(`are taken by the runner without a pane, in the order they came, and said to be taken`, () => {
        const said: string[] = [];
        queueAttachment({ conversationId: `c-1`, file: file(`brief.docx`), taken: () => said.push(`brief.docx`) });
        queueAttachment({ conversationId: `c-1`, file: file(`notes.md`) });
        const mounted = follow(`c-1`);
        stops.push(mounted.stop);
        expect(mounted.attached).toEqual([`brief.docx`, `notes.md`]);
        expect(mounted.attachments.value.map((file) => file.status)).toEqual([`uploading`, `uploading`]);
        expect(said).toEqual([`brief.docx`]);
        expect(takeQueuedAttachments(`c-1`)).toEqual([]);
    });

    it(`are taken when they land for an open chat`, async () => {
        const mounted = follow(`c-1`);
        stops.push(mounted.stop);
        queueAttachment({ conversationId: `c-1`, file: file(`brief.docx`) });
        await nextTick();
        expect(mounted.attached).toEqual([`brief.docx`]);
    });

    it(`are left to their own chat, and taken by only one`, async () => {
        const other = follow(`c-2`);
        const first = follow(`c-1`);
        const second = follow(`c-1`);
        stops.push(other.stop, first.stop, second.stop);
        queueAttachment({ conversationId: `c-1`, file: file(`brief.docx`) });
        await nextTick();
        expect(other.attached).toEqual([]);
        expect([...first.attached, ...second.attached]).toEqual([`brief.docx`]);
    });

    it(`wait while the sandbox is unreachable, and are taken once it can`, async () => {
        const reachable = ref(false);
        queueAttachment({ conversationId: `c-1`, file: file(`brief.docx`) });
        const mounted = follow(`c-1`, reachable);
        stops.push(mounted.stop);
        expect(mounted.attached).toEqual([]);
        reachable.value = true;
        await nextTick();
        expect(mounted.attached).toEqual([`brief.docx`]);
    });
});
