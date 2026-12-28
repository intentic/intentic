<script setup lang="ts">
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { onMounted, onUnmounted, ref, useTemplateRef } from "vue";
import { clearForCardShadow } from "../cardShadow";
import { dragWindow } from "../dragWindow";
import { useFitToContent } from "../fitWindow";
import { askView, askYes, type Asks } from "./ask";

const { asks } = defineProps<{ asks: Asks }>();

const t = useT();
const view = askView(asks);
const ownShadow = clearForCardShadow();

const content = ref<HTMLElement | undefined>(undefined);
useFitToContent(content);

const no = (): Promise<void> => getCurrentWindow().close();

// The card comes up over whatever the reader was typing or pressing, and none of that is an answer to it.
const SETTLES_MS = 700;
const settled = ref(false);
let settles: ReturnType<typeof setTimeout> | undefined;

const onKey = (event: KeyboardEvent): void => {
    if (event.key === `Escape`) {
        void no();
    }
};

const refuse = useTemplateRef<HTMLElement>(`refuse`);

onMounted(() => {
    window.addEventListener(`keydown`, onKey);
    refuse.value?.querySelector(`button`)?.focus();
    settles = setTimeout(() => {
        settled.value = true;
    }, SETTLES_MS);
});
onUnmounted(() => {
    window.removeEventListener(`keydown`, onKey);
    clearTimeout(settles);
});
</script>

<template>
    <div class="h-dvh overflow-auto text-content" :class="{ 'bg-canvas': !ownShadow }">
        <div ref="content" :class="{ 'p-6': ownShadow }">
            <div
                class="flex flex-col gap-4 p-5"
                :class="{ 'rounded-lg border border-line bg-canvas shadow-lg': ownShadow }"
                role="alertdialog"
                aria-modal="true"
                :aria-label="view.title"
            >
                <h1 class="text-base font-semibold select-none" @mousedown="dragWindow">{{ view.title }}</h1>
                <div v-if="view.names.length > 0" class="flex items-baseline gap-2 text-sm">
                    <Icon :name="view.icon" class="text-muted" />
                    <ul class="min-w-0 flex-1">
                        <li v-for="name in view.names" :key="name" class="break-all" data-test="ask-name">{{ name }}</li>
                    </ul>
                </div>
                <p v-if="view.outcome" class="text-xs text-muted">{{ view.outcome }}</p>
                <div class="flex justify-end gap-2">
                    <span ref="refuse"><Button tier="quiet" size="small" :label="t(`ui.action.cancel`)" @click="no" /></span>
                    <Button tier="accent" size="small" :label="view.yes" :disabled="!settled" data-test="ask-yes" @click="askYes" />
                </div>
            </div>
        </div>
    </div>
</template>
