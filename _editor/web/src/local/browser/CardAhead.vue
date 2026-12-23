<!-- A CARD DRAWN AHEAD of the first one the person opens. A graphics driver compiles how a floating card is drawn the first
     time there is one, and the press that asked for it waits, for up to half a second. So one is drawn where the page lies
     over it, once the page has been up a while, and taken away again. -->
<script setup lang="ts">
import { ToggleSwitch } from "@intentic/ui";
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
    <div v-if="isDrawn" class="ui-anchored ui-anchored-bottom absolute top-4 left-4" aria-hidden="true" inert>
        <div class="ui-anchored-surface">
            <div class="flex w-72 items-center gap-3 p-3 text-xs text-content">
                <span class="flex-1">{{ t(`local.browser.blocker.title`) }}</span>
                <ToggleSwitch :model-value="true" />
            </div>
        </div>
    </div>
</template>
