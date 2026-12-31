<!-- THE FIELD THAT LOOKS FOR WORDS in what is in one place, in a row over it (its browser/find.rs, which has them marked in the
     page and counted). In a row, since a page with something of this one's hanging over it for as long as somebody reads is a
     page with a part nobody can press, and the words found may be under that. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { formatChord, isApplePlatform } from "../../../workbench/commands/keybindings";
import { computed, nextTick, ref, useTemplateRef } from "vue";
import type { LocalBrowserAct, LocalBrowserTab } from "../../../app/environments/localHost";
import FindBar from "../../../components/FindBar.vue";
import { pickedWords } from "../reading/pickedWords";

const { tab, active } = defineProps<{ tab: LocalBrowserTab; active: boolean }>();
const emit = defineEmits<{ act: [asked: LocalBrowserAct] }>();

const t = useT();
const KEYS = { previous: formatChord(`Shift+Enter`, isApplePlatform()), next: formatChord(`Enter`, isApplePlatform()) };

// The app's until somebody writes: what it says it looks for is a letter behind.
const text = ref(tab.find?.text ?? ``);
const look = (): void => emit(`act`, { do: `find`, id: tab.id, text: text.value });
const step = (back: boolean): void => emit(`act`, { do: `findStep`, id: tab.id, back });

const count = computed(() => {
    const { find } = tab;
    if (find?.count === undefined || find.text === ``) {
        return ``;
    }
    if (find.count === 0) {
        return t(`terminal.terminalFind.noResults`);
    }
    return find.at === 0 ? String(find.count) : t(`terminal.terminalFind.position`, { index: String(find.at), count: String(find.count) });
});

const field = useTemplateRef<InstanceType<typeof FindBar>>(`field`);
/** Asked for: the keyboard in it, with what is to be looked for written there and ready to be written over. */
const focus = async (): Promise<void> => {
    // What is selected in a page the app asks the page.
    const picked = tab.reading === undefined ? undefined : pickedWords(getSelection());
    text.value = picked ?? tab.find?.text ?? ``;
    if (picked !== undefined) {
        look();
    }
    await nextTick();
    field.value?.focus(true);
};
defineExpose({ focus });
</script>

<template>
    <div
        class="flex h-(--browser-row) shrink-0 items-center justify-end border-b border-line bg-card px-2"
        @focusin="!active && emit(`act`, { do: `pane`, id: tab.id })"
    >
        <FindBar
            ref="field"
            v-model="text"
            inline
            class="w-96"
            :placeholder="t(`terminal.terminalPanel.find`)"
            :label="t(`local.browser.findInPage`)"
            :count="count"
            :previous="t(`terminal.terminalPanel.previousMatch`)"
            :next="t(`terminal.terminalPanel.nextMatch`)"
            enter="next"
            :keys="KEYS"
            @input="look"
            @previous="step(true)"
            @next="step(false)"
            @close="emit(`act`, { do: `findEnd`, id: tab.id })"
        />
    </div>
</template>
