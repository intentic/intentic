<!-- A PAGE'S FIELD ON THE BAR: what is written in it is the page's to read, a page away (heldText.ts), and so are the keys that
     walk what it finds. The page draws what it found; the field says how many, as a find bar does. Escape empties it, and
     once it is empty gives the keyboard back to the page, as the address bar does. -->
<script setup lang="ts">
import { SearchBar } from "@intentic/ui";
import { isIconName } from "@intentic/ui/icons";
import { computed, useTemplateRef } from "vue";
import type { LocalBrowserBarField, LocalBrowserBarItem, LocalBrowserBarSaid } from "../../../app/environments/localHost";
import { useHeldText } from "./heldText";

const { item, field, gone } = defineProps<{
    item: LocalBrowserBarItem;
    field: LocalBrowserBarField;
    /** Its page is being loaded again (heldBar.ts). */
    gone: boolean;
}>();
const emit = defineEmits<{
    say: [said: LocalBrowserBarSaid];
    /** The keyboard goes back to the page. */
    leave: [];
}>();

const text = useHeldText({ said: () => field, isGone: () => gone, tell: (words, nth) => emit(`say`, { is: `text`, text: words, nth }) });
const icon = computed(() => (item.icon !== undefined && isIconName(item.icon) ? item.icon : `search`));

const KEYS = { Enter: `enter`, ArrowUp: `up`, ArrowDown: `down` } as const;
const isKey = (key: string): key is keyof typeof KEYS => key in KEYS;
const onKey = (event: KeyboardEvent): void => {
    // The word being composed is not written yet, and its Enter is the composer's.
    if (event.isComposing) {
        return;
    }
    if (event.key === `Escape` && text.value === ``) {
        emit(`leave`);
        return;
    }
    if (!isKey(event.key)) {
        return;
    }
    event.preventDefault();
    emit(`say`, { is: `key`, key: KEYS[event.key], ...(event.shiftKey ? { back: true } : {}) });
    if (event.key === `ArrowDown` && field.into === true) {
        emit(`leave`);
    }
};

const bar = useTemplateRef<InstanceType<typeof SearchBar>>(`bar`);
defineExpose({ focus: () => bar.value?.focus(true) });
</script>

<template>
    <!-- Never at a finger's size: no phone has this bar, only a narrow window. Captured: the field's own Escape empties it first, and what it held is asked before that. -->
    <SearchBar
        ref="bar"
        v-model="text"
        variant="field"
        dense
        class="[&_input]:text-xs"
        clearable
        :icon="icon"
        :busy="field.busy === true"
        :disabled="gone || item.off"
        :placeholder="field.hint ?? item.label"
        :aria-label="item.label"
        @keydown.capture="onKey"
    >
        <template v-if="field.tally !== undefined || (field.toggles ?? []).length > 0" #controls>
            <span v-if="field.tally !== undefined" role="status" class="mr-1 whitespace-nowrap text-2xs tabular-nums text-subtle">{{
                field.tally
            }}</span>
            <button
                v-for="toggle in field.toggles"
                :key="toggle.id"
                type="button"
                class="ui-search-toggle"
                :aria-pressed="toggle.on === true"
                :aria-label="toggle.title ?? toggle.label"
                v-tooltip.bottom="toggle.title"
                @click="emit(`say`, { is: `choice`, choice: toggle.id })"
            >
                <Icon v-if="toggle.icon !== undefined && isIconName(toggle.icon)" :name="toggle.icon" />
                <template v-else>{{ toggle.label }}</template>
            </button>
        </template>
    </SearchBar>
</template>
