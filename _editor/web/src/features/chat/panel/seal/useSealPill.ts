import type { SealPerson } from "@intentic/sandbox-contract/schemas/seal";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAuth } from "../../../../client/auth/useAuth";
import { parentOf } from "../../../../models/agent-status/ownership";
import { addedReaders, pillOffered, readsAsReader, sealLabel } from "../../../../models/agent-status/sealView";
import { useSealHouse } from "../../../../models/conversations/seal/useSealHouse";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { setPrivate } from "../../../../models/fleet/presses/sealPresses";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useSealPress } from "../../session/chatPresses";

// WHO READS A CONVERSATION, as the props of the pill that says it and changes it (SealPill), or undefined where this reader
// is offered none. Beside the chats' glyph while the bar lies on the transcript's first line (ChatTabs), at the top of the
// transcript everywhere else (ChatSealHead).
export const useSealPill = (conversation: () => Conversation) => {
    const t = useT();
    const { agentById } = useAgents();
    const { user } = useAuth();
    const { house } = useSealHouse();
    const card = computed(() => agentById(conversation().conversationId));
    const seal = computed(() => card.value?.seal);
    const me = computed(() => user.value?.email ?? undefined);

    // Who may change it: a reader of a private one; of a shared one, whoever answers for it, or anyone who sees it while
    // nobody does (seal.contract.ts `set`). Never a subagent's or a review's own: those follow the conversation they came from.
    const authorOfShared = computed(() => {
        const whose = card.value?.owner?.email;
        if (card.value === undefined || card.value.home === true || parentOf(card.value.startedBy) !== undefined) {
            return false;
        }
        return whose === undefined || (me.value !== undefined && whose.toLowerCase() === me.value.toLowerCase());
    });
    const offered = computed(() => {
        if (card.value === undefined || conversation().registered.value !== true || !pillOffered(house.value, seal.value)) {
            return false;
        }
        return seal.value === undefined ? authorOfShared.value : readsAsReader(card.value);
    });

    const { busy, failure, progress, press } = useSealPress(() => conversation().conversationId);
    const pill = computed(() =>
        offered.value
            ? {
                  label: sealLabel(seal.value, me.value),
                  private: seal.value !== undefined,
                  readers: addedReaders(seal.value),
                  busy: busy.value,
                  error: progress.value?.kind === `set` ? failure.value : undefined,
              }
            : undefined,
    );
    const change = (next: { readonly private: boolean; readonly readers: readonly SealPerson["email"][] }): Promise<unknown> =>
        press({ kind: `set` }, t(`chat.seal.saveFailed`), () =>
            setPrivate(conversation().conversationId, next.private, next.private ? next.readers : undefined),
        );
    return { pill, change };
};
