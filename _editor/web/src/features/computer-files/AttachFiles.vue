<!-- THE PAPERCLIP (2026-12-28), of the agent composer and of a message's: the files of the device in hand, or, once a
     connected computer can hand over its own, a choice between the two. -->
<script setup lang="ts">
import { type ActionItem, ActionSheet, AnchoredOverlay, Icon, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import type { PickedComputerFile } from "../../models/computer-files/computerFiles";
import { answers, useFileComputers } from "../../models/computer-files/fileComputers";
import PickComputerFile from "./PickComputerFile.vue";

const {
    label,
    disabled = false,
    computers = true,
} = defineProps<{
    label: string;
    disabled?: boolean;
    /** What takes the files can take a connected computer's too. */
    computers?: boolean;
}>();
const emit = defineEmits<{ files: [files: File[]]; computerFiles: [files: PickedComputerFile[]] }>();

const t = useT();
const { mobile } = useDevice();
const connected = useFileComputers(() => computers);
const able = computed(() => connected.value.filter(answers));

const picker = useTemplateRef<HTMLInputElement>(`picker`);
const clip = useTemplateRef<HTMLElement>(`clip`);
const offering = ref(false);
const choosing = ref(false);
const ways = computed((): ActionItem[] => {
    const [only, ...more] = able.value;
    return [
        { id: `device`, label: t(`sandbox.computerFiles.fromDevice`), icon: `paperclip`, run: () => picker.value?.click() },
        {
            id: `computer`,
            label:
                more.length > 0 || only === undefined
                    ? t(`sandbox.computerFiles.fromComputers`)
                    : t(`sandbox.computerFiles.fromComputer`, { computer: only.label }),
            icon: `desktop`,
            run: () => (choosing.value = true),
        },
    ];
});
const press = (): void => {
    if (computers && able.value.length > 0) {
        offering.value = !offering.value;
    } else {
        picker.value?.click();
    }
};
const take = (way: ActionItem): void => {
    offering.value = false;
    way.run(clip.value ?? document.body);
};
const pick = (event: Event): void => {
    const input = event.target instanceof HTMLInputElement ? event.target : undefined;
    emit(`files`, [...(input?.files ?? [])]);
    // Cleared, so picking the same file twice is heard twice.
    if (input !== undefined) {
        input.value = ``;
    }
};
</script>

<template>
    <span class="contents">
        <button
            ref="clip"
            type="button"
            class="composer-ghost size-8 shrink-0 max-md:h-11 max-md:w-10"
            :disabled="disabled"
            :aria-haspopup="able.length > 0 ? `menu` : undefined"
            :aria-expanded="able.length > 0 ? offering : undefined"
            :aria-label="label"
            v-tooltip.top="label"
            data-attach
            data-turn-part="attach"
            @click="press"
        >
            <Icon name="paperclip" class="text-xs max-md:text-base" />
        </button>
        <input ref="picker" type="file" multiple class="hidden" tabindex="-1" aria-hidden="true" @change="pick" />
        <ActionSheet v-if="mobile" v-model="offering" :actions="ways" :header="label" />
        <AnchoredOverlay v-else v-model="offering" :anchor="clip" menu>
            <div class="flex flex-col p-1" role="menu">
                <button
                    v-for="way in ways"
                    :key="way.id"
                    type="button"
                    role="menuitem"
                    class="ui-row-select flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-content"
                    @click="take(way)"
                >
                    <Icon :name="way.icon" class="shrink-0 text-xs text-subtle" />
                    {{ way.label }}
                </button>
            </div>
        </AnchoredOverlay>
        <PickComputerFile v-model:open="choosing" :confirm="t(`sandbox.computerFiles.attach`)" @pick="(files) => emit(`computerFiles`, files)" />
    </span>
</template>
