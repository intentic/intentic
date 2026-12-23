<!-- A CARD DRAWN AHEAD of the first one the person opens. A graphics driver compiles how a floating card is drawn the first
     time there is one, and the press that asked for it waits, for up to half a second. So one is drawn where the page lies
     over it, once the page has been up a while, and taken away again. All that a press puts on screen has to be in it, and
     drawn as it will be: the button turned on, whose plate alone was 250 ms of the wait, and the card in a layer of its own
     with no animation to give it one. -->
<script setup lang="ts">
import { ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { onWatcherCleanup, ref, watch } from "vue";

const { covered } = defineProps<{
    /** The page lies over this place. */
    covered: boolean;
}>();
const t = useT();

const AFTER_MS = 900;
// Its way in is drawn differently from the card at rest, and it takes 120 ms.
const LASTS_MS = 600;

const isDrawn = ref(false);
let isDone = false;
watch(
    () => covered,
    (now) => {
        if (!now || isDone) {
            return;
        }
        const timers = [
            setTimeout(() => (isDrawn.value = true), AFTER_MS),
            setTimeout(() => {
                isDone = true;
                isDrawn.value = false;
            }, AFTER_MS + LASTS_MS),
        ];
        onWatcherCleanup(() => {
            timers.forEach(clearTimeout);
            isDrawn.value = false;
        });
    },
    { immediate: true },
);
</script>

<template>
    <template v-if="isDrawn">
        <span :class="ui.iconButton({ round: true, on: true }, `absolute top-4 right-4`)" aria-hidden="true" />
        <div class="ui-anchored ui-anchored-bottom absolute top-4 left-4 will-change-[opacity]" aria-hidden="true" inert>
            <div class="ui-anchored-surface">
                <div class="flex w-72 items-center gap-3 p-3 text-xs text-content">
                    <span class="flex-1">{{ t(`local.browser.blocker.title`) }}</span>
                    <ToggleSwitch :model-value="true" />
                </div>
            </div>
        </div>
    </template>
</template>
