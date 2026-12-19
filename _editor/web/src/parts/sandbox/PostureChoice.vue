<!-- HOW CAREFUL THIS SANDBOX IS: the guardrails' posture (contract schemas/guardrails.ts) as a pair of rows, the second of
     a sandbox's three answers. Asked where a sandbox is made (features/setup/add/AddSandboxForm.vue), under the mode, and
     where it is changed from the Overview (overview/answers/SandboxPostureRow.vue), in the same words, so the answer given
     at the start is the one found later. The Guardrails page draws it as a row's control instead (GuardrailPosture.vue),
     since there it is one setting among many.
     Each row leads with what the posture does to work in flight (it goes on, it pauses for a yes) and says who it suits
     in a tag, as ModeChoice.vue does. -->
<script setup lang="ts">
import type { GuardrailPosture } from "@intentic/sandbox-contract/schemas/guardrails";
import { type ChoiceRow, ChoiceRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

defineProps<{
    /** The id of the label naming the question. */
    labelledBy: string;
}>();
const posture = defineModel<GuardrailPosture>({ required: true });

const t = useT();

// Comfort first: the answer every sandbox starts with.
const OPTIONS = computed(
    () =>
        [
            {
                value: `comfort`,
                title: t(`sandbox.guardrails.posture.comfort.title`),
                tag: t(`sandbox.guardrails.posture.comfort.tag`),
                note: t(`sandbox.guardrails.posture.comfort.note`),
            },
            {
                value: `secure`,
                title: t(`sandbox.guardrails.posture.secure.title`),
                tag: t(`sandbox.guardrails.posture.secure.tag`),
                note: t(`sandbox.guardrails.posture.secure.note`),
            },
        ] satisfies ChoiceRow<GuardrailPosture>[],
);
const FACES = { comfort: `play`, secure: `pause` } as const satisfies Record<GuardrailPosture, string>;
</script>

<template>
    <ChoiceRows v-model="posture" :options="OPTIONS" :labelled-by="labelledBy" data-sandbox-posture>
        <template #lead="{ option, mark }">
            <span
                class="flex items-center justify-center rounded-full text-sm"
                :class="option.value === `comfort` ? `bg-success-tint text-success` : `bg-warning-tint text-warning`"
                :style="{ width: `${mark}px`, height: `${mark}px` }"
                aria-hidden="true"
                :data-sandbox-posture-face="option.value"
                ><Icon :name="FACES[option.value]"
            /></span>
        </template>
    </ChoiceRows>
</template>
