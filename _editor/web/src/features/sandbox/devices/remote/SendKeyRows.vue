<!-- The chords a browser cannot send, or that this computer would keep for itself outside full screen, as menu rows: in
     the Keys menu (SendKeysMenu.vue), and behind the screen's ⋯ where a narrow bar folds the Keys menu away
     (ScreenMore.vue). -->
<script setup lang="ts">
import { computed } from "vue";
import type { RemoteKey } from "./remoteKeys";
import { sendKeysItems } from "./sendKeysItems";

const { disabled = false } = defineProps<{ disabled?: boolean }>();
const emit = defineEmits<{ send: [chord: readonly RemoteKey[]] }>();

const items = computed(sendKeysItems);
</script>

<template>
    <button
        v-for="item in items"
        :key="item.id"
        type="button"
        role="menuitem"
        :disabled="disabled"
        class="ui-row-select ui-off flex items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-content"
        @click="emit(`send`, item.chord)"
    >
        <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
        <kbd class="shrink-0 font-mono text-2xs text-muted">{{ item.keys }}</kbd>
    </button>
</template>
