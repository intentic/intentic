<!-- HOW CAREFUL THIS SANDBOX IS, the second of the Overview's three answers (after how it runs): the guardrails' posture,
     Comfort or Secure, which decides what waits for a person's yes, the questions agents ask included, whether or not anybody is there.
     For the owner or Full access (the guardrails routes' floor) the value opens the question the sandbox was made with,
     anchored to the row, as the mode's row does; anybody else reads it. While some answers are set apart from the posture,
     the row says how many, and the panel's link opens them on the Guardrails page, which owns them. Absent on a daemon
     older than guardrails, which serves no posture. -->
<script setup lang="ts">
import type { GuardrailPosture } from "@intentic/sandbox-contract/schemas/guardrails";
import { Button, Notice, ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { useGuardrailExceptions } from "../../../../models/sandbox/guardrails/exceptions";
import { useGuardrails } from "../../../../models/sandbox/guardrails/useGuardrails";
import PostureChoice from "../../../../parts/sandbox/PostureChoice.vue";
import OverviewSettingRow from "../OverviewSettingRow.vue";
import { EDITABLE_VALUE, FIXED_VALUE } from "../overviewLook";

const t = useT();
const guardrails = useGuardrails();
const { document, canSet, saving, refusal, served } = guardrails;

const posture = computed(() => document.value?.posture);
const summary = computed(() => (posture.value === undefined ? `` : t(`sandbox.guardrails.posture.${posture.value}.summary`)));
const exceptions = useGuardrailExceptions();
const differing = computed(() => exceptions.value.length);
const toGuardrails = computed(() => here(page.sandboxSettings(`guardrails`)));

const open = ref(false);
const anchor = ref<HTMLElement>();
const draft = ref<GuardrailPosture>(`comfort`);
// Each opening starts from the posture the sandbox has now, so a pick abandoned with Cancel is not waiting next time.
watch(open, (opened) => {
    if (opened && posture.value !== undefined) {
        draft.value = posture.value;
    }
});

const save = async (): Promise<void> => {
    await guardrails.write({ kind: `posture`, posture: draft.value });
    if (refusal.value === undefined) {
        open.value = false;
    }
};
</script>

<template>
    <OverviewSettingRow v-if="served && posture !== undefined" data-setting="overview-posture" :label="t(`sandbox.sandboxNav.guardrails`)">
        <button v-if="canSet" ref="anchor" type="button" :class="EDITABLE_VALUE" data-overview-posture @click="open = true">
            <span class="flex min-w-0 items-baseline gap-1.5">
                <span class="min-w-0 break-words">{{ summary }}</span>
                <Icon name="pencil" class="shrink-0 text-2xs text-subtle opacity-60 transition-opacity group-hover/value:opacity-100" aria-hidden="true" />
            </span>
            <span class="sr-only">{{ t(`sandbox.sandboxOverview.change`) }}</span>
        </button>
        <span v-else :class="FIXED_VALUE" data-overview-posture>{{ summary }}</span>
        <RouterLink v-if="differing > 0" :to="toGuardrails" class="touch-target text-2xs text-link hover:underline" data-overview-posture-exceptions>
            {{ t(`sandbox.guardrails.exceptions.count`, { count: differing }, differing) }}
        </RouterLink>
        <ResponsiveOverlay
            v-if="canSet"
            v-model="open"
            :anchor="anchor"
            :header="t(`sandbox.guardrails.posture.question`)"
            side="bottom"
            cross="start"
            panel-class="w-pop"
            padded
            titled
        >
            <template #default="{ titleId }">
                <div class="flex flex-col gap-3" data-sandbox-posture-editor>
                    <PostureChoice v-model="draft" :labelled-by="titleId ?? ``" />
                    <Notice v-if="refusal" :of="refusal" />
                    <div class="flex items-center justify-between gap-2 border-t border-line-subtle pt-3">
                        <RouterLink :to="toGuardrails" class="text-xs text-link hover:underline" @click="open = false">
                            {{ t(`sandbox.guardrails.posture.everyAnswer`) }}
                        </RouterLink>
                        <div class="flex items-center gap-2">
                            <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="open = false" />
                            <Button tier="accent" :label="t(`ui.action.save`)" size="small" :loading="saving" :disabled="draft === posture || saving" @click="save" />
                        </div>
                    </div>
                </div>
            </template>
        </ResponsiveOverlay>
    </OverviewSettingRow>
</template>
