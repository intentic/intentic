<!-- ONE THING A SANDBOX'S AGENT ASKS, in the Agents card: who, what, its own reason, and the answers (the app's
     browser/asking.rs). The answers come alive a moment after the question does, as in every browser's own prompts: it opens
     by itself, and a press or a key on its way to the page under it must not be taken for a yes. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { LocalBrowserAsk } from "../../../app/environments/localHost";
import { answersOf, type AskAnswer, askWords } from "./agentAsks";

const { ask } = defineProps<{ ask: LocalBrowserAsk }>();
const emit = defineEmits<{ answer: [answer: AskAnswer]; read: [] }>();

const t = useT();
const words = computed(() => askWords(ask, t));
const answers = computed(() => answersOf(ask, t));

const SETTLES_MS = 600;
const live = ref(false);
let settling: ReturnType<typeof setTimeout> | undefined;
onMounted(() => {
    settling = setTimeout(() => (live.value = true), SETTLES_MS);
});
onBeforeUnmount(() => clearTimeout(settling));
</script>

<template>
    <div class="flex flex-col gap-2" role="group" :aria-label="words.question" data-agent-ask>
        <div class="flex flex-col gap-0.5">
            <p class="text-xs text-content wrap-anywhere" :title="ask.host">{{ words.question }}</p>
            <p v-if="words.said" class="line-clamp-4 text-2xs text-muted wrap-anywhere" :title="words.said">{{ words.said }}</p>
            <p v-if="words.means" class="text-2xs text-muted wrap-anywhere">{{ words.means }}</p>
        </div>
        <div class="flex items-center justify-end gap-1.5">
            <Button
                v-if="ask.kind === `script`"
                size="small"
                tier="quiet"
                class="mr-auto -ml-3"
                :label="ask.update ? t(`local.browser.scripts.changes`) : t(`local.browser.scripts.code`)"
                @click="emit(`read`)"
            />
            <Button
                v-for="({ answer, label }, at) in answers"
                :key="answer"
                size="small"
                :tier="answer === `no` ? `quiet` : at === answers.length - 1 && ask.kind !== `site` ? `accent` : `boring`"
                :label="label"
                :disabled="!live"
                @click="emit(`answer`, answer)"
            />
        </div>
    </div>
</template>
