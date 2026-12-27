<!-- What a slim screen folds behind one ⋯ so its toolbar fits one row, in the side panel's bar beside the tabs or on its
     own (DeviceScreen.vue): which monitor, the chords a browser cannot send, and the occasional presses (the pointer held
     in the picture, the computer's sound, a window of its own). Full screen and watching without touching stay in the bar. -->
<script setup lang="ts">
import { AnchoredOverlay, Icon, type IconName, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import type { RemoteKey } from "./remoteKeys";
import SendKeyRows from "./SendKeyRows.vue";

const { monitors, monitor, keys, actions } = defineProps<{
    // The computer's monitors, when it has more than one to pick from; empty otherwise.
    monitors: readonly { readonly id: string; readonly label: string; readonly description: string }[];
    // The one on screen.
    monitor: string | undefined;
    // The chords, where the person may type over there and the far end has a computer's; `disabled` while the picture is not theirs to drive.
    keys?: { readonly disabled: boolean } | undefined;
    // The rest, one press each.
    actions: readonly { readonly id: string; readonly label: string; readonly icon: IconName; readonly on?: boolean; readonly disabled?: boolean; readonly run: () => void }[];
}>();
const emit = defineEmits<{ monitor: [id: string]; send: [chord: readonly RemoteKey[]] }>();
const t = useT();

const open = ref(false);
const trigger = ref<HTMLElement>();

// Every row closes the menu as it acts, as the Keys menu's do.
const act = (run: () => void): void => {
    open.value = false;
    run();
};
</script>

<template>
    <button
        ref="trigger"
        type="button"
        :class="ui.iconButton({ on: open, size: `md` })"
        :aria-label="t(`ui.action.moreActions`)"
        aria-haspopup="menu"
        :aria-expanded="open"
        v-tooltip.bottom="t(`ui.action.moreActions`)"
        @click="open = !open"
    >
        <Icon name="ellipsis" class="text-xs" />
    </button>
    <AnchoredOverlay v-model="open" :anchor="trigger" side="bottom" cross="end">
        <div class="flex w-60 flex-col gap-0.5 p-1" role="menu">
            <template v-if="monitors.length > 0">
                <span class="px-2 pt-1 text-2xs text-subtle">{{ t(`sandbox.deviceScreen.monitor`) }}</span>
                <button
                    v-for="each in monitors"
                    :key="each.id"
                    type="button"
                    role="menuitemradio"
                    :aria-checked="each.id === monitor"
                    class="ui-row-select flex items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-content"
                    @click="act(() => emit(`monitor`, each.id))"
                >
                    <Icon name="check" class="shrink-0 text-2xs" :class="each.id === monitor ? `` : `invisible`" aria-hidden="true" />
                    <span class="min-w-0 flex-1 truncate">{{ each.label }}</span>
                    <span class="shrink-0 text-2xs tabular-nums text-muted">{{ each.description }}</span>
                </button>
                <div class="my-1 h-px bg-line" role="separator"></div>
            </template>
            <template v-if="keys">
                <span class="px-2 pt-1 text-2xs text-subtle">{{ t(`sandbox.deviceScreen.sendKeys`) }}</span>
                <SendKeyRows :disabled="keys.disabled" @send="(chord) => act(() => emit(`send`, chord))" />
                <div v-if="actions.length > 0" class="my-1 h-px bg-line" role="separator"></div>
            </template>
            <button
                v-for="action in actions"
                :key="action.id"
                type="button"
                role="menuitem"
                :disabled="action.disabled"
                :aria-pressed="action.on"
                class="ui-row-select ui-off flex items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-content"
                @click="act(action.run)"
            >
                <Icon :name="action.icon" class="shrink-0 text-2xs" :class="action.on ? `text-accent` : `text-muted`" aria-hidden="true" />
                <span class="min-w-0 flex-1 truncate">{{ action.label }}</span>
            </button>
        </div>
    </AnchoredOverlay>
</template>
