<!-- A PAGE SENT FROM INTENTIC BROWSER on the reader's computer to a sandbox too old to take it itself: opened in their own
     window here, with a word where the sign-in they meant to bring stayed behind. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { ref, watch } from "vue";
import { browsersSent } from "../../workbench/browsers/browsersSurface";
import StageNotice from "./StageNotice.vue";

// Once it is known which windows are open, and none is on its way.
const { ready } = defineProps<{ ready: boolean }>();
const emit = defineEmits<{ open: [url: string] }>();

const t = useT();
const signInLeft = ref<string>();
watch(
    [browsersSent, () => ready],
    ([sent]) => {
        if (sent === undefined || !ready) {
            return;
        }
        browsersSent.value = undefined;
        signInLeft.value = sent.signInLeft ? new URL(sent.url).host : undefined;
        emit(`open`, sent.url);
    },
    { immediate: true },
);
</script>

<template>
    <StageNotice v-if="signInLeft" @dismiss="signInLeft = undefined">
        <span class="text-content">{{ t(`browsers.browsers.signInLeft`, { site: signInLeft }) }}</span>
    </StageNotice>
</template>
