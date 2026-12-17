<script setup lang="ts">
import {
    Button,
    ColorPicker,
    DEFAULT_SWATCH,
    LOGO_ICONS,
    type LogoStyle,
    logoStyleImage,
    Modal,
    nearestSwatch,
    readLogoStyle,
    SandboxLogo,
} from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";

// Mounted for one sandbox and one editing session. Only Save writes; cancelling drops the draft. The glyph's colour is
// the logo's own, read back from a preset logo being restyled (on its nearest swatch, so the picker can say which one is
// worn), Ember for a first one, which starts on Personal: the sandbox most people make first is their own. Each choice
// is drawn as the logo it would save, at the rail's 26 px, so the grid previews the rail.
const { name, image, write } = defineProps<{
    name: string;
    image: string | null;
    write: (image: string) => Promise<void>;
}>();
const emit = defineEmits<{ close: [] }>();
const t = useT();
const saved = readLogoStyle(image);
const style = ref<LogoStyle>(saved === undefined ? { icon: `home`, color: DEFAULT_SWATCH } : { icon: saved.icon, color: nearestSwatch(saved.color) });
const preview = computed(() => logoStyleImage(style.value));
const icons = computed(() =>
    LOGO_ICONS.map((icon) => ({ icon, label: t(`sandbox.logoStyle.icons.${icon}`), image: logoStyleImage({ icon, color: style.value.color }) })),
);
const saving = ref(false);
const error = ref<string>();

const save = async (): Promise<void> => {
    if (saving.value) {
        return;
    }
    saving.value = true;
    error.value = undefined;
    try {
        await write(preview.value);
        emit(`close`);
    } catch (cause) {
        error.value = messageOr(cause, t(`sandbox.sandboxOverview.couldntSaveLogo`));
    } finally {
        saving.value = false;
    }
};
</script>

<template>
    <Modal
        :open="true"
        size="sm"
        :header="t(`sandbox.logoStyle.title`)"
        :dismissable="!saving"
        @update:open="!$event && emit(`close`)"
    >
        <div class="flex flex-col gap-5">
            <div class="flex flex-col items-center gap-2 py-2" role="img" :aria-label="t(`sandbox.logoStyle.preview`)">
                <SandboxLogo :size="80" :image="preview" />
                <span class="max-w-full truncate text-sm text-muted">{{ name }}</span>
            </div>
            <fieldset :disabled="saving" class="min-w-0">
                <legend class="ui-field-label mb-3">{{ t(`sandbox.logoStyle.color`) }}</legend>
                <ColorPicker v-model="style.color" size="sm" :aria-label="t(`sandbox.logoStyle.color`)" />
            </fieldset>
            <fieldset :disabled="saving" class="min-w-0">
                <legend class="ui-field-label mb-2">{{ t(`sandbox.logoStyle.icon`) }}</legend>
                <div class="grid grid-cols-6 justify-items-center gap-2">
                    <button
                        v-for="entry in icons"
                        :key="entry.icon"
                        type="button"
                        :aria-label="entry.label"
                        :aria-pressed="style.icon === entry.icon"
                        v-tooltip.bottom="entry.label"
                        class="ui-row-select touch-target flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
                        :class="{ 'ui-row-select-on ui-row-select-plate': style.icon === entry.icon }"
                        @click="style.icon = entry.icon"
                    >
                        <img :src="entry.image" alt="" class="h-[1.625rem] w-[1.625rem]" draggable="false" />
                    </button>
                </div>
            </fieldset>
            <p v-if="error" role="alert" class="text-sm text-danger">{{ error }}</p>
        </div>
        <template #footer>
            <Button :label="t(`ui.action.cancel`)" tier="quiet" :disabled="saving" @click="emit(`close`)" />
            <Button tier="accent" :label="t(`ui.action.save`)" :loading="saving" :disabled="preview === image" @click="save" />
        </template>
    </Modal>
</template>
