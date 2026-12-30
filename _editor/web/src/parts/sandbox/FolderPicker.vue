<script setup lang="ts">
import { ui, ResponsiveOverlay, toneHover } from "@intentic/ui";
import { ref } from "vue";
import ValuePress from "../../components/pick/ValuePress.vue";
import { useT } from "@intentic/ui/i18n";
import FolderTree from "./FolderTree.vue";

// Folder picker as a tree (FolderTree.vue), not a text field, so a typo can't fence a role to a nonexistent folder. Shows
// what is stored, not what resolves: an absent folder keeps its chip. The tree is drawn once it is opened.

const t = useT();

const {
    multiple = false,
    placeholder,
    label,
    excludes,
    passing,
    disabled = false,
    variant = `field`,
} = defineProps<{
    /** Several folders (a fence), or exactly one (where a session starts). */
    multiple?: boolean;
    /** What no selection means; never "pick something" — empty is a valid, common answer. */
    placeholder: string;
    /** Names the trigger for a screen reader; the visible label is the form row's. */
    label: string;
    // Folders this caller's own schema would refuse, hidden rather than offered: an access cannot name the sandbox's
    // configuration or its public outbox, and a pick that can only end in a refusal is a dead end with a tree in it.
    excludes?: (path: string) => boolean;
    /** Folders drawn only as the way to one that can be picked: a press opens them. */
    passing?: (path: string) => boolean;
    /** Shown, not changed: the chips stay, and neither they nor the tree take a press. */
    disabled?: boolean;
    // `field`: a form's box, its folders as chips to drop. `value`: one folder as a settings row's control, a press on
    // what is picked, where picking none is the tree's own first line (the placeholder) rather than a chip to remove.
    variant?: `field` | `value`;
}>();

const picked = defineModel<string[]>({ required: true });

const open = ref(false);
const anchor = ref<HTMLElement | undefined>(undefined);

const isPicked = (path: string): boolean => picked.value.includes(path);

const choose = (path: string): void => {
    if (disabled) {
        return;
    }
    if (!multiple) {
        // Picking answers a single-folder question, so the panel closes; picking the current folder clears it instead.
        picked.value = isPicked(path) ? [] : [path];
        open.value = false;
        return;
    }
    picked.value = isPicked(path) ? picked.value.filter((entry) => entry !== path) : [...picked.value, path];
};

const chooseNone = (): void => {
    picked.value = [];
    open.value = false;
};

const remove = (path: string): void => {
    if (disabled) {
        return;
    }
    picked.value = picked.value.filter((entry) => entry !== path);
};
</script>

<template>
    <div class="flex min-w-0 flex-col gap-1" :class="variant === `field` ? `flex-1` : ``">
        <div v-if="variant === `value`" ref="anchor" role="group" :aria-label="label" class="flex min-w-0">
            <ValuePress :open="open" :disabled="disabled" @press="open = !open">
                <Icon :name="picked.length === 0 ? `globe` : `folder`" class="shrink-0 text-sm text-muted" aria-hidden="true" />
                <span v-tooltip.bottom.overflow="picked[0] ?? placeholder" class="truncate">{{ picked[0] ?? placeholder }}</span>
            </ValuePress>
        </div>
        <!-- Picked folders sit in the trigger as removable chips, so seeing and dropping one never opens the tree. -->
        <div v-else ref="anchor" :class="ui.input('flex min-h-[2.25rem] flex-wrap items-center gap-1.5 py-1.5')" role="group" :aria-label="label">
            <button
                v-for="path in picked"
                :key="path"
                type="button"
                :class="ui.chip({ on: true, size: `sm` }, !disabled && toneHover(`danger`, `group`))"
                :aria-label="t(`sandbox.folderPicker.remove`, { path })"
                :disabled="disabled"
                @click="remove(path)"
            >
                <Icon name="folder" class="shrink-0 text-2xs text-muted" />
                <span class="truncate font-medium text-content">{{ path }}</span>
                <!-- Hidden rather than dropped while disabled, so a chip keeps its width through a moment's busy. -->
                <Icon name="times" class="shrink-0 text-2xs text-subtle group-hover:text-danger" :class="{ invisible: disabled }" />
            </button>

            <span v-if="picked.length === 0" class="text-sm text-subtle">{{ placeholder }}</span>

            <button
                type="button"
                :class="ui.textButton({ tone: `quiet` }, 'ml-auto h-auto shrink-0 py-0')"
                :aria-expanded="open"
                :disabled="disabled"
                @click="open = !open"
            >
                <Icon name="folder-open" class="text-2xs" />
                {{ picked.length === 0 ? t(`sandbox.folderPicker.choose`) : multiple ? t(`ui.action.add`) : t(`sandbox.folderPicker.change`) }}
            </button>
        </div>

        <!-- Opens downward rather than the overlay's own default (above), which would land the tree over the field's own section heading. -->
        <ResponsiveOverlay
            v-model="open"
            :anchor="anchor"
            side="bottom"
            :cross="variant === `value` ? `end` : `start`"
            :header="t(`sandbox.folderPicker.chooseFolder`)"
            panel-class="w-80 p-1"
        >
            <FolderTree :picked="picked" :excludes="excludes" :passing="passing" @pick="choose">
                <!-- No folder is an answer here, so it is a line of its own, first. -->
                <div v-if="variant === `value`" class="mb-1 flex items-center border-b border-line-subtle pb-1">
                    <span class="h-6 w-6 shrink-0" />
                    <button
                        type="button"
                        :aria-pressed="picked.length === 0"
                        class="ui-row-select flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs text-muted hover:text-content"
                        :class="{ 'ui-row-select-on': picked.length === 0 }"
                        @click="chooseNone"
                    >
                        <Icon name="globe" class="shrink-0 text-2xs" data-select-glyph />
                        <span class="truncate" data-select-title>{{ placeholder }}</span>
                        <Icon v-if="picked.length === 0" name="check" class="ml-auto shrink-0 text-2xs text-link" />
                    </button>
                </div>
            </FolderTree>
        </ResponsiveOverlay>
    </div>
</template>
