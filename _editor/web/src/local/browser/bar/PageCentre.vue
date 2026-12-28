<!-- THE MIDDLE OF THE BAR, WHERE A SANDBOX HAS IT: its search, which reads as the thing on this page to write in while the
     address says only where it is. A field is one (BarField.vue); what is only pressed there is dressed as one, since it opens
     what is written in, so the middle is the same thing on every page of a sandbox. A website has none of it: what is typed
     on this bar is typed to the browser, and a site that could have a field here could ask for anything in its name. -->
<script setup lang="ts">
import Icon from "@intentic/ui/icon";
import { isIconName } from "@intentic/ui/icons";
import { useTemplateRef } from "vue";
import type { LocalBrowserBarItem, LocalBrowserBarSaid } from "../../../app/environments/localHost";
import BarField from "./BarField.vue";

defineProps<{
    item: LocalBrowserBarItem;
    gone: boolean;
}>();
const emit = defineEmits<{ press: [from: Element]; say: [said: LocalBrowserBarSaid]; leave: [] }>();

const field = useTemplateRef<InstanceType<typeof BarField>>(`field`);
const press = (event: MouseEvent): void => {
    if (event.currentTarget instanceof Element) {
        emit(`press`, event.currentTarget);
    }
};
defineExpose({ focus: () => field.value?.focus() });
</script>

<template>
    <BarField v-if="item.field" ref="field" :item="item" :field="item.field" :gone="gone" @say="(said) => emit(`say`, said)" @leave="emit(`leave`)" />
    <button
        v-else
        type="button"
        class="ui-search ui-off flex h-7 w-full min-w-0 cursor-text items-center gap-2 pl-2.5 pr-1 text-left text-xs"
        :disabled="gone || item.off"
        v-tooltip.bottom="item.title"
        @click="press"
    >
        <Icon v-if="item.icon !== undefined && isIconName(item.icon)" :name="item.icon" class="ui-search-icon shrink-0 text-xs" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate text-subtle">{{ item.label }}</span>
    </button>
</template>
