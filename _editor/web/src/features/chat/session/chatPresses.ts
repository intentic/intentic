import type { SealAnswer } from "@intentic/sandbox-contract/schemas/seal";
import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { moveAgentHere } from "../../../models/fleet/agentActions";
import { clearHistory, startFresh, startTopic } from "../../../models/conversations/memory/longLivedMemory";
import { operationKey, useOperation } from "../../../workbench/operations/operations";

export const moveHereKey = operationKey<void>()((id: string) => `chat/${id}/move-here`);

export const useMoveHere = (
    chat: () => Pick<Conversation, "conversationId" | "runner">,
    moveHere: (id: string) => Promise<unknown> = moveAgentHere,
) => {
    const move = useOperation(() => moveHereKey(chat().conversationId));
    const press = () => {
        const { conversationId, runner } = chat();
        const from = runner.value;
        return move.run({
            what: t(`chat.chatPlacementMenu.moveHere`),
            failed: t(`chat.chatPlacementMenu.moveHereFailed`),
            done: () => t(`chat.noticeNews.kind.movedHere`, { runner: from ?? `` }),
            task: async () => {
                await moveHere(conversationId);
                runner.value = undefined;
            },
        });
    };
    return { ...move, press };
};

type SealPress =
    { kind: "set" | "ask" | "open" } | { kind: "reply"; row: string; reply: SealAnswer["answer"] } | { kind: "approve"; row: string; agree: boolean };
const sealKey = operationKey<void, NoticeModel, SealPress>()((id: string) => `chat/${id}/seal`);

// All doors change one seal. Lock them together but show the result on the row it belongs to. No reason for opening
// a private chat, nor its list of readers, goes into a ledger another window also sees.
export const useSealPress = (id: () => string) => {
    const seal = useOperation(() => sealKey(id()));
    const failure = computed(() => seal.failure.value?.detail ?? seal.failure.value?.title);
    const press = (progress: SealPress, failed: string, task: () => Promise<void>) =>
        seal.run({ what: t(`chat.seal.who`), failed, progress, task, quietWhen: () => true });
    return { busy: seal.busy, progress: seal.progress, failure, press };
};

type MemoryPress = "start" | "topic" | "clear";
const memoryKey = operationKey<void, NoticeModel, MemoryPress>()((id: string) => `chat/${id}/memory`);

// What each press is called, and what it answers once done: the next message is what starts over.
const MEMORY_WORDS = {
    start: { what: () => t(`chat.sessionMemory.startFresh`), done: () => t(`chat.sessionMemory.pendingAsked`) },
    topic: { what: () => t(`chat.sessionMemory.newTopic`), done: () => t(`chat.sessionMemory.pendingTopic`) },
    clear: { what: () => t(`chat.sessionMemory.confirmLabel`), done: () => t(`chat.sessionMemory.pendingCleared`) },
} as const satisfies Readonly<Record<MemoryPress, { readonly what: () => string; readonly done: () => string }>>;

export const useMemoryPress = (
    chat: () => Conversation,
    actions: Readonly<Record<MemoryPress, (conversation: Conversation) => Promise<string | undefined>>> = { start: startFresh, topic: startTopic, clear: clearHistory },
) => {
    const memory = useOperation(() => memoryKey(chat().conversationId));
    const press = (progress: MemoryPress) => {
        const conversation = chat();
        const words = MEMORY_WORDS[progress];
        return memory.run({
            what: words.what(),
            failed: t(`chat.sessionMemory.failed`),
            done: words.done,
            progress,
            task: async () => {
                const refusal = await actions[progress](conversation);
                if (refusal !== undefined) {
                    throw new Error(refusal);
                }
            },
        });
    };
    return {
        press,
        running: computed(() => (memory.busy.value ? memory.progress.value : undefined)),
        refusal: computed(() => memory.failure.value?.detail ?? memory.failure.value?.title),
    };
};
