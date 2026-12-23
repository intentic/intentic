<!-- A LINE OVER THE TOP OF THE PICTURE, for what the picture itself cannot say. One that `lasts` goes when what it is about
     is over; any other is dismissed. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

defineProps<{ lasts?: boolean }>();
const emit = defineEmits<{ dismiss: [] }>();

const t = useT();
</script>

<template>
    <div class="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-3">
        <div class="pointer-events-auto flex items-center gap-2 rounded-full border border-line bg-card px-3.5 py-1.5 text-xs shadow-lg">
            <slot />
            <button v-if="!lasts" type="button" :class="ui.iconButton()" :aria-label="t(`ui.action.dismiss`)" @click="emit(`dismiss`)">
                <Icon name="times" class="text-3xs" />
            </button>
        </div>
    </div>
</template>
