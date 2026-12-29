<!-- A connection row's own presses behind one ⋯ at its end, so every row of every provider ends at the same place and a
     list is not a column of red "Disconnect". A menu for one press too: taking an account off asks nothing after it, so
     the press that opens this and the one that names it are its two. On a phone the menu is a sheet under the row's name. -->
<script setup lang="ts">
import { Button, ContextMenu, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { nextTick, ref, useTemplateRef } from "vue";
import { menuUnder } from "./menuUnder";

const {
    items,
    name,
    busy = false,
} = defineProps<{
    items: MenuItem[];
    // Whose presses they are: the row's name.
    name: string;
    // One of them is under way.
    busy?: boolean;
}>();

const t = useT();

// Mounted on the first press: a provider can hold thirty of these rows.
const asked = ref(false);
const menu = useTemplateRef<InstanceType<typeof ContextMenu>>(`menu`);
const open = async (event: Event): Promise<void> => {
    // Read before the wait: an event says what it was pressed on only while it is being heard.
    const at = menuUnder(event);
    asked.value = true;
    await nextTick();
    menu.value?.show(at);
};
</script>

<template>
    <Button
        size="small"
        tier="quiet"
        :loading="busy"
        aria-haspopup="menu"
        :aria-label="`${t(`ui.action.moreActions`)}: ${name}`"
        v-tooltip.top="t(`ui.action.moreActions`)"
        @click="open"
    >
        <template #icon><Icon name="ellipsis" /></template>
    </Button>
    <ContextMenu v-if="asked" ref="menu" :model="items" :header="name" :min-width="11" />
</template>
