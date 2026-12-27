<!-- What a computer's agents may do, as a posture, drawn by the kit's ChoiceRows as the sandbox's own Hands-off / Hands-on
     choice is (parts/sandbox/ModeChoice.vue): the answer the card is about, so rows and never a pill like the Simple | Advanced one above it, which is only how much of the card to show. What each means is
     drawn right under them, as the switches it lights (HostGrantChips.vue), so none says it in words. Switches no posture
     spells add a third row, Custom, the pick until another is pressed; pressing it opens the switches it stands for. -->
<script setup lang="ts">
import { ChoiceRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

const t = useT();

const { options, labelledBy } = defineProps<{
    options: readonly { readonly value: string; readonly label: string }[];
    /** The id of the heading naming the question. */
    labelledBy: string;
}>();
/** The posture the switches spell, or `` while they are a mix of their own. */
const preset = defineModel<string>({ required: true });
const emit = defineEmits<{ custom: [] }>();

const CUSTOM = `custom`;

// Full control first: the answer for a computer the sandbox works on, which most are.
const rows = computed(() => {
    const postures = [...options]
        .sort((a, b) => (a.value === `full` ? -1 : b.value === `full` ? 1 : 0))
        .map((option) => ({ value: option.value, title: option.label }));
    return preset.value === `` ? [...postures, { value: CUSTOM, title: t(`capabilities.hostAccess.custom`) }] : postures;
});

const pick = computed({
    get: () => preset.value || CUSTOM,
    set: (value: string | undefined) => {
        if (value !== undefined && value !== CUSTOM) {
            preset.value = value;
        }
    },
});
const pressed = (value: string): void => {
    if (value === CUSTOM) {
        emit(`custom`);
    }
};
</script>

<template>
    <ChoiceRows v-model="pick" :options="rows" :labelled-by="labelledBy" across="sm" data-host-posture @press="pressed" />
</template>
