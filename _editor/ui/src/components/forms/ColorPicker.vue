<!-- The app's colour picker: a fixed row of swatches, not a wheel or hex field, since every pick is used at one fixed lightness (themeColor.ts). -->
<script setup lang="ts">
import { SWATCHES, swatchHex } from "../../lib/themeColor.js";
import { useT } from "../../i18n/index.js";
import { computed, ref } from "vue";

const t = useT();

const { size = `md`, label } = defineProps<{ size?: `sm` | `md`; /** What is being coloured, for the group's accessible name. */ label?: string }>();

/** The colour, as `#rrggbb`: one of the swatches below once picked. */
const model = defineModel<string>({ required: true });

const group = ref<HTMLElement>();
const presets = computed(() => SWATCHES.map((swatch) => ({ label: t(`ui.colorPicker.${swatch.key}`), hex: swatchHex(swatch) })));
const tabStop = computed(() => {
    const idx = presets.value.findIndex((preset) => preset.hex === model.value);
    return idx >= 0 ? idx : 0;
});

const onKeydown = (event: KeyboardEvent): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || presets.value.length === 0) {
        return;
    }
    const buttons = [...(group.value?.querySelectorAll<HTMLButtonElement>(`[role="radio"]`) ?? [])];
    const current = buttons.indexOf(event.target as HTMLButtonElement);
    if (current === -1 || buttons[current]?.disabled) {
        return;
    }
    const count = presets.value.length;
    let target: number | undefined;
    switch (event.key) {
        case `ArrowRight`:
        case `ArrowDown`:
            target = (current + 1) % count;
            break;
        case `ArrowLeft`:
        case `ArrowUp`:
            target = (current - 1 + count) % count;
            break;
        case `Home`:
            target = 0;
            break;
        case `End`:
            target = count - 1;
            break;
        default:
            return;
    }
    const next = presets.value[target];
    if (next === undefined || buttons[target]?.disabled) {
        return;
    }
    event.preventDefault();
    model.value = next.hex;
    buttons[target]?.focus();
};
</script>

<template>
    <!-- The swatches form one exclusive, keyboard-focusable choice with roving tabindex. One line, never wrapped: on a
         narrow pane the swatches shrink a little (square, by aspect-ratio) rather than strand the last one alone on a second row. -->
    <div
        ref="group"
        role="radiogroup"
        :aria-label="label ?? t(`ui.colorPicker.colour`)"
        class="flex min-w-0 items-center"
        :class="size === `sm` ? `gap-1.5` : `gap-2.5`"
        @keydown="onKeydown"
    >
        <button
            v-for="(preset, index) in presets"
            :key="preset.label"
            type="button"
            role="radio"
            :tabindex="index === tabStop ? 0 : -1"
            :aria-checked="model === preset.hex"
            :aria-label="preset.label"
            v-tooltip.bottom="preset.label"
            class="aspect-square min-w-0 shrink cursor-pointer rounded-full border transition-transform hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/60 disabled:cursor-default disabled:hover:scale-100"
            :class="
                [
                    size === `sm` ? `w-6` : `w-7`,
                    model === preset.hex
                        ? // A ring held OFF the swatch by the row's own background (`--ui-tile-ground`, which follows both cards and dark dialogs).
                          `border-transparent ring-2 ring-accent ring-offset-2 ring-offset-(--ui-tile-ground)`
                        : `border-line`,
                ]
            "
            :style="{ background: preset.hex }"
            @click="model = preset.hex"
        />
    </div>
</template>
