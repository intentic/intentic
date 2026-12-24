<script setup lang="ts">
import { type ActionItem, ActionSheet, AnchoredOverlay, Icon, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";

// What a person does with one of a turn's files besides opening it (share, download, print), behind one ⋯: beside the
// file in words they took more room than its name did, three times over for three files. A sheet on a phone, whose rows
// a thumb can tell apart.

const { actions, name, reveal = false } = defineProps<{
    actions: readonly ActionItem[];
    /** The file's name, which the button is told apart by. */
    name: string;
    /** Laid over a picture, so out of its way until the pointer or the keyboard comes near. */
    reveal?: boolean;
}>();

const t = useT();
const { mobile } = useDevice();
const open = ref(false);
const trigger = ref<HTMLElement>();

// Closed before the press acts, and the press handed the button that is still there: a panel hung off a row of the menu
// would go with it.
const act = (action: ActionItem): void => {
    open.value = false;
    if (trigger.value !== undefined) {
        action.run(trigger.value);
    }
};
</script>

<template>
    <span
        class="flex shrink-0"
        :class="
            reveal &&
            `rounded-md border border-line bg-card/70 shadow-md backdrop-blur-xl transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100 ${open ? `opacity-100` : `opacity-0`}`
        "
    >
        <button
            ref="trigger"
            type="button"
            :class="ui.iconButton({ on: open })"
            :aria-label="t(`chat.chatTurnDeliverables.moreFor`, { name })"
            aria-haspopup="menu"
            :aria-expanded="open"
            @click="open = !open"
        >
            <Icon name="ellipsis" class="text-xs" />
        </button>
        <ActionSheet v-if="mobile" v-model="open" :actions="actions" :header="name" :from="trigger" />
        <AnchoredOverlay v-else v-model="open" :anchor="trigger" side="bottom" cross="end" :gap="4" menu>
            <div class="flex w-40 flex-col gap-0.5 p-1" role="menu">
                <button
                    v-for="action in actions"
                    :key="action.id"
                    type="button"
                    role="menuitem"
                    class="ui-row-select flex items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-content"
                    @click="act(action)"
                >
                    <Icon :name="action.icon" class="shrink-0 text-2xs text-muted" aria-hidden="true" />
                    <span class="min-w-0 flex-1 truncate">{{ action.label }}</span>
                </button>
            </div>
        </AnchoredOverlay>
    </span>
</template>
