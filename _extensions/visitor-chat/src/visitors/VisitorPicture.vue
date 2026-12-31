<script setup lang="ts">
import { Icon } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { t } from "../i18n.js";
import type { VisitorFile } from "../wire";
import { useDrawn } from "./visitorFiles";

// ONE PICTURE OF A MESSAGE, in room held for it from the first moment by the size its sender measured.

const props = defineProps<{ chat: string; file: VisitorFile; /** By itself, as large as it is read at. */ alone: boolean }>();
const emit = defineEmits<{ see: [url: string] }>();

const seat = ref<HTMLElement>();
const { url, failed } = useDrawn(props.chat, props.file, seat);

const TALLEST = 320;
const ROW = 144;
const room = computed(() => {
    const { width = 320, height = 220 } = props.file;
    const tall = props.alone ? Math.min(TALLEST, height) : ROW;
    return { width: `${Math.max(64, Math.min(420, Math.round((width / height) * tall)))}px`, aspectRatio: `${width} / ${height}`, maxHeight: `${TALLEST}px` };
});
</script>

<template>
    <button
        ref="seat"
        type="button"
        class="relative flex max-w-full items-center justify-center overflow-hidden rounded-xl border border-line-subtle bg-card text-subtle"
        :class="url ? `cursor-zoom-in` : ``"
        :style="room"
        :disabled="url === undefined"
        :aria-label="file.name"
        :data-picture="file.name"
        @click="url && emit(`see`, url)"
    >
        <img v-if="url && !failed" :src="url" :alt="file.name" class="size-full object-cover" @error="failed = true" />
        <span v-else-if="failed" class="px-3 text-2xs">{{ t(`visitors.files.gone`) }}</span>
        <Icon v-else name="image" class="text-lg" aria-hidden="true" />
    </button>
</template>
