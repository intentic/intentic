<!-- WHO HAS ASKED TO READ THIS PRIVATE CONVERSATION, in the dock over its composer where its reader answers: the one who asked first, with the
     three answers the author can give (schemas/seal.ts SealAnswerSchema). Show for a day lets them read it, read-only, for
     a day; Add makes them a reader for good; Decline says no, and they can ask again. Only for one of its readers. -->
<script setup lang="ts">
import type { SealAnswer, SealAsk } from "@intentic/sandbox-contract/schemas/seal";
import { Avatar, Button, timeAgo } from "@intentic/ui";
import { useSealPress } from "../../session/chatPresses";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { identityHue } from "../../../../lib/identityHue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { answerAsk } from "../../../../models/fleet/presses/sealPresses";
import { firstName, fullName, readsAsReader } from "../../../../models/agent-status/sealView";
import { useAgents } from "../../../../models/fleet/useAgents";
import ChatDockLine from "../../dock/ChatDockLine.vue";

const t = useT();

const { conversation } = usePaneView();
const { agentById } = useAgents();

const card = computed(() => agentById(conversation.value.conversationId));
const asks = computed((): readonly SealAsk[] => (readsAsReader(card.value) ? (card.value?.seal?.asks ?? []) : []));

const ask = computed(() => asks.value[0]);

const { busy, failure, progress, press } = useSealPress(() => conversation.value.conversationId);
const replying = ({ email }: SealAsk, reply: SealAnswer[`answer`]): boolean =>
    busy.value && progress.value?.kind === `reply` && progress.value.row === email && progress.value.reply === reply;
const answer = ({ email }: SealAsk, reply: SealAnswer[`answer`]) =>
    press({ kind: `reply`, row: email, reply }, t(`chat.seal.asks.failed`), () => answerAsk(conversation.value.conversationId, email, reply));
</script>

<template>
    <!-- One at a time, the first who asked first, the face in the glyph's place: who asks is the whole of it. Answered, the
         next one is there. Decline first and quiet, the two ways to let them read after it. -->
    <ChatDockLine
        v-if="ask !== undefined"
        seat="reader"
        :about="asks.map(({ email }) => email)"
        icon="user"
        tone="ask"
        :title="t(`chat.seal.asks.asks`, { name: fullName(ask) })"
        :count="asks.length"
        role="status"
        data-seal-ask
    >
        <template #mark><Avatar :size="16" :name="fullName(ask)" :hue="identityHue(ask.email)" /></template>
        <template #meta>{{ timeAgo(ask.at) }}<span v-if="asks.length > 1">+{{ asks.length - 1 }}</span></template>
        <template v-if="failure && progress?.kind === `reply` && progress.row === ask.email" #detail>
            <span role="alert" class="text-danger">{{ failure }}</span>
        </template>
        <template #actions>
            <Button size="small" thumb tier="quiet" :disabled="busy" :loading="replying(ask, `decline`)" @click="answer(ask, `decline`)">{{ t(`chat.seal.asks.decline`) }}</Button>
            <Button size="small" thumb tier="boring" :disabled="busy" :loading="replying(ask, `always`)" @click="answer(ask, `always`)">{{
                t(`chat.seal.asks.add`, { name: firstName(ask) })
            }}</Button>
            <Button size="small" thumb tier="boring" :disabled="busy" :loading="replying(ask, `day`)" @click="answer(ask, `day`)">{{
                t(`chat.seal.asks.day`)
            }}</Button>
        </template>
    </ChatDockLine>
</template>
