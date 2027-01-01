<script setup lang="ts">
import { Button, useNow } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";
import { clearForCardShadow } from "../cardShadow";
import { dragWindow } from "../dragWindow";
import { answerNewScreen, newScreenNow, newScreenView, type NewScreenAnswer, type NewScreenTold, onNewScreen } from "./newScreen";

const { there } = defineProps<{ there: boolean }>();

const t = useT();
const ownShadow = clearForCardShadow();

const told = shallowRef<NewScreenTold>();
const endsAt = ref<number>();
const pressed = ref(false);
const hears = (next: NewScreenTold): void => {
    told.value = next;
    endsAt.value = next.leftMs === null ? undefined : Date.now() + next.leftMs;
    pressed.value = false;
};

const view = computed(() => (told.value === undefined ? undefined : newScreenView(told.value, there)));
const now = useNow(() => endsAt.value !== undefined);
const seconds = computed(() => (endsAt.value === undefined ? undefined : Math.max(0, Math.ceil((endsAt.value - now.value) / 1000))));

const press = (answer: NewScreenAnswer): void => {
    pressed.value = true;
    void answerNewScreen(answer);
};

let stop: (() => void) | undefined;
onMounted(async () => {
    stop = await onNewScreen(hears);
    const begun = await newScreenNow();
    if (begun !== null && told.value === undefined) {
        hears(begun);
    }
});
onUnmounted(() => stop?.());
</script>

<template>
    <div class="h-dvh text-content" :class="ownShadow ? `p-6` : `bg-canvas`">
        <div v-if="view" class="flex h-full flex-col gap-1 p-5" :class="ownShadow && `ui-panel bg-canvas`" role="dialog" :aria-label="view.title">
            <h1 class="line-clamp-2 shrink-0 text-base font-semibold select-none" @mousedown="dragWindow">{{ view.title }}</h1>
            <p v-if="view.hint" class="text-xs text-muted">{{ view.hint }}</p>
            <p v-else-if="seconds !== undefined" class="text-xs text-muted tabular-nums">
                {{ t(`desktop.newScreen.next`, { count: seconds }, seconds) }}
            </p>
            <div class="mt-auto flex justify-end gap-2">
                <Button
                    v-for="(button, at) in view.buttons"
                    :key="button.answer"
                    :tier="at === view.buttons.length - 1 ? `accent` : `quiet`"
                    size="small"
                    :label="button.label"
                    :disabled="pressed"
                    @click="press(button.answer)"
                />
            </div>
        </div>
    </div>
</template>
