<!-- WHO HANDLES THE CODE HERE: the two ways a sandbox runs (@intentic/constants sandbox-mode.ts) as a pair of rows. Asked
     where a sandbox is made (features/setup/add/AddSandboxForm.vue) and where it is changed (the Overview's
     SandboxModeRow.vue), with the same words in both places, so the answer given at the start is the one found later.
     Drawn by the kit's ChoiceRows, as every answer of its kind is. Each row's note names its mode ("Hands-off"), which is
     the word the sandbox's settings use for it afterwards.
     READ AT A GLANCE (2026-12-09, the owner: "too much text instead of visuals"): the answer is a WHO, so each row leads
     with that face (Intentic's mark, the reader's own avatar), says who it suits in a tag ("Easiest", "Full control"),
     and keeps its line to a few words. -->
<script setup lang="ts">
import type { SandboxMode } from "@intentic/constants";
import { AppBrand, Avatar, type ChoiceRow, ChoiceRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAccount } from "../../client/auth/useAccount";

defineProps<{
    /** The id of the label naming the question. */
    labelledBy: string;
}>();
const mode = defineModel<SandboxMode>({ required: true });

const t = useT();
const { user } = useAccount();

// Hands-off first: the answer that asks nothing more of the reader afterwards.
const OPTIONS = computed(
    () =>
        [
            { value: `hands-off`, title: t(`sandbox.mode.handsOff.title`), tag: t(`sandbox.mode.handsOff.tag`), note: t(`sandbox.mode.handsOff.note`) },
            { value: `hands-on`, title: t(`sandbox.mode.handsOn.title`), tag: t(`sandbox.mode.handsOn.tag`), note: t(`sandbox.mode.handsOn.note`) },
        ] satisfies ChoiceRow<SandboxMode>[],
);
</script>

<template>
    <ChoiceRows v-model="mode" :options="OPTIONS" :labelled-by="labelledBy" data-sandbox-mode>
        <template #lead="{ option, mark }">
            <span
                v-if="option.value === `hands-off`"
                class="flex items-center justify-center rounded-full bg-primary-500/12 text-base"
                :style="{ width: `${mark}px`, height: `${mark}px` }"
                aria-hidden="true"
                data-sandbox-mode-face="intentic"
                ><AppBrand shape="mark"
            /></span>
            <Avatar v-else :size="mark" :src="user?.image" :name="user?.name" aria-hidden="true" data-sandbox-mode-face="you" />
        </template>
    </ChoiceRows>
</template>
