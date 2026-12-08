<!-- The chords a browser cannot send, or that this computer would keep for itself outside full screen, as menu rows: in
     the Keys menu (SendKeysMenu.vue), and behind the screen's ⋯ where a narrow bar folds the Keys menu away
     (ScreenMore.vue). -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type RemoteKey, SEND_KEYS, type SendKeysChord } from "./remoteKeys";

const { disabled = false } = defineProps<{ disabled?: boolean }>();
const emit = defineEmits<{ send: [chord: readonly RemoteKey[]] }>();
const t = useT();

const items = computed<readonly { readonly chord: SendKeysChord; readonly label: string; readonly keys: string }[]>(() => [
    { chord: `ctrlAltDel`, label: t(`sandbox.deviceScreen.keysCtrlAltDel`), keys: `Ctrl+Alt+Del` },
    { chord: `win`, label: t(`sandbox.deviceScreen.keysWin`), keys: `Win` },
    { chord: `altTab`, label: t(`sandbox.deviceScreen.keysAltTab`), keys: `Alt+Tab` },
    { chord: `taskManager`, label: t(`sandbox.deviceScreen.keysTaskManager`), keys: `Ctrl+Shift+Esc` },
    { chord: `printScreen`, label: t(`sandbox.deviceScreen.keysPrintScreen`), keys: `PrtSc` },
]);
</script>

<template>
    <button
        v-for="item in items"
        :key="item.chord"
        type="button"
        role="menuitem"
        :disabled="disabled"
        class="ui-row-select ui-off flex items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-content"
        @click="emit(`send`, SEND_KEYS[item.chord])"
    >
        <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
        <kbd class="shrink-0 font-mono text-2xs text-muted">{{ item.keys }}</kbd>
    </button>
</template>
