<!-- A setting said in words, a press on which opens the small form that changes it: when a list's next batch goes, when agents
     start on findings. The form is the slot; `opened` is the moment to take over the value it starts from. -->
<script setup lang="ts">
import { Button, Icon, ResponsiveOverlay, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";

const { words, title, savable, panelClass = `w-72` } = defineProps<{ words: string; title: string; savable: boolean; panelClass?: string }>();
const emit = defineEmits<{ opened: []; save: [] }>();

const t = useT();
const anchor = ref<HTMLElement>();
const open = ref(false);
const show = (): void => {
    emit(`opened`);
    open.value = true;
};
const save = (): void => {
    if (savable) {
        emit(`save`);
        open.value = false;
    }
};
</script>

<template>
    <button ref="anchor" type="button" :class="ui.textButton({ tone: `quiet` }, `min-w-0`)" aria-haspopup="dialog" :aria-expanded="open" @click="show">
        <span class="min-w-0 truncate">{{ words }}</span>
        <Icon name="chevron-down" class="shrink-0 text-2xs text-subtle" />
    </button>
    <ResponsiveOverlay v-model="open" :anchor="anchor" side="bottom" padded titled :header="title" :panel-class="panelClass">
        <form class="flex flex-col gap-3" @submit.prevent="save">
            <slot />
            <Button type="submit" size="small" tier="accent" class="self-end" :disabled="!savable">{{ t(`ui.action.save`) }}</Button>
        </form>
    </ResponsiveOverlay>
</template>
