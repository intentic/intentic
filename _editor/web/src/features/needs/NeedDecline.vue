<!-- A need's "Not now", beside its yes and quieter than it, so the yes is the press that stands out: one press opens a line
     for a reason, a second declines with it. `label` names the no where "Not now" would misread it (a redirect's "Keep it
     here"). -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import ChatDecisionButton from "../../components/ChatDecisionButton.vue";

const t = useT();

defineProps<{ busy: boolean; declining: boolean; label?: string }>();
const emit = defineEmits<{ open: []; send: []; cancel: [] }>();
</script>

<template>
    <ChatDecisionButton v-if="!declining" tone="quiet" :disabled="busy" @click="emit(`open`)">{{ label ?? t(`needs.card.notNow`) }}</ChatDecisionButton>
    <template v-else>
        <ChatDecisionButton tone="quiet" @click="emit(`cancel`)">{{ t(`ui.action.cancel`) }}</ChatDecisionButton>
        <ChatDecisionButton tone="secondary" :disabled="busy" @click="emit(`send`)">{{ t(`needs.card.declineSend`) }}</ChatDecisionButton>
    </template>
</template>
