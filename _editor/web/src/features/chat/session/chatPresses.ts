import type { SealAnswer } from "@intentic/sandbox-contract/schemas/seal";
import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { moveAgentHere } from "../../../models/fleet/agentActions";
import { clearHomeHistory, startFreshHome } from "../../../models/home/homeMemory";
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

type MemoryPress = "start" | "clear";
const memoryKey = operationKey<void, NoticeModel, MemoryPress>()((id: string) => `home/${id}/memory`);

export const useMemoryPress = (home: () => Conversation, actions = { start: startFreshHome, clear: clearHomeHistory }) => {
    const memory = useOperation(() => memoryKey(home().conversationId));
    const press = (progress: MemoryPress) => {
        const conversation = home();
        const fresh = progress === `start`;
        return memory.run({
            what: fresh ? t(`chat.homeMemory.startFresh`) : t(`chat.homeMemory.confirmLabel`),
            failed: t(`chat.homeMemory.failed`),
            done: () => (fresh ? t(`chat.homeMemory.pendingAsked`) : t(`chat.homeMemory.pendingCleared`)),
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
        starting: computed(() => memory.busy.value && memory.progress.value === `start`),
        clearing: computed(() => memory.busy.value && memory.progress.value === `clear`),
        refusal: computed(() => memory.failure.value?.detail ?? memory.failure.value?.title),
    };
};
