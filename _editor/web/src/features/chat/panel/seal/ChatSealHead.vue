<!-- THE HEAD OF A CONVERSATION THAT IS, OR MAY BE MADE, PRIVATE: who reads it, as the value its reader changes it from
     (SealPill), and under it every opening without asking, for good (SealOpenings). Drawn at the top of the transcript so
     it reads first and is the same in a docked panel, a wide column and a phone, none of which has a header of the
     pane's own; where the panel's bar shares the transcript's first line, the pill stands on that line instead (ChatTabs).
     A conversation nobody sealed, in a house where none can be, draws nothing at all. A person whose assistant
     somebody else set up is told here that they read it too, which no pill of theirs changes. -->
<script setup lang="ts">
import { isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { openingsOf } from "../../../../models/agent-status/sealView";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useBarLine } from "../line/barLine";
import SealOpenings from "./SealOpenings.vue";
import SealPill from "./SealPill.vue";
import { useSealPill } from "./useSealPill";

const t = useT();

const { conversation } = usePaneView();
const { agentById } = useAgents();

const seal = computed(() => agentById(conversation.value.conversationId)?.seal);
const line = useBarLine();
const { pill: offered, change } = useSealPill(() => conversation.value);
const pill = computed(() => (line?.place.value === undefined ? offered.value : undefined));
const opens = computed(() => openingsOf(seal.value));
const access = useAccess();
const guided = computed(() => isHomeConversationId(conversation.value.conversationId) && access.refusal(`agents.clearHomeHistory`)?.kind === `guided`);
</script>

<template>
    <div v-if="pill || guided || opens.length > 0" class="mx-auto flex w-full max-w-[calc(var(--chat-measure,48rem)+3rem)] flex-col gap-2 px-2 pb-3">
        <div v-if="pill" class="flex min-w-0 items-center">
            <SealPill v-bind="pill" @change="change" />
        </div>
        <p v-if="guided" class="flex min-w-0 items-center gap-1.5 text-xs text-muted" data-seal-guided>
            <Icon name="eye" class="shrink-0 text-2xs text-subtle" />{{ t(`chat.seal.guided`) }}
        </p>
        <SealOpenings v-if="opens.length > 0" :conversation-id="conversation.conversationId" :opens="opens" :can-approve="seal?.canApprove === true" />
    </div>
</template>
