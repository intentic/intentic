<!-- HOW CAREFUL THIS SANDBOX IS, the second of the Overview's three answers (after how it runs): the guardrails' posture,
     Comfort or Secure, which decides what waits for a person's yes, the questions agents ask included, whether or not anybody is there.
     For the owner or Full access (the guardrails routes' floor) the value opens the question the sandbox was made with,
     anchored to the row, as the mode's row does; anybody else reads it. While some answers are set apart from the posture,
     the row says how many, and the panel's link opens them on the Guardrails page, which owns them. Absent on a daemon
     older than guardrails, which serves no posture. -->
<script setup lang="ts">
import type { GuardrailPosture } from "@intentic/sandbox-contract/schemas/guardrails";
import { Button, Notice, ResponsiveOverlay, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef, watch } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { useGuardrailExceptions } from "../../../../models/sandbox/guardrails/exceptions";
import { postureWord } from "../../../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../../../models/sandbox/guardrails/useGuardrails";
import { usePageAdvanced } from "../../../../parts/sandbox/pageDetail";
import PostureChoice from "../../../../parts/sandbox/PostureChoice.vue";
import PostureHint from "../hints/PostureHint.vue";
import { useOrgPolicy } from "../../../../client/sandbox/access/useOrgPolicy";
import OverviewSettingRow from "../row/OverviewSettingRow.vue";
import OverviewValue from "../row/OverviewValue.vue";

const t = useT();
const guardrails = useGuardrails();
const { document, saving, refusal, served } = guardrails;
// An organisation that holds the agent's settings holds how careful it is: the row is then read by everyone.
const { policy, modeOf } = useOrgPolicy();
const heldBy = computed(() => (modeOf(`guardrails`) === `open` ? undefined : policy.value?.orgName));
const canSet = computed(() => guardrails.canSet.value && heldBy.value === undefined);

const posture = computed(() => document.value?.posture);
const advanced = usePageAdvanced();
const exceptions = useGuardrailExceptions();
const differing = computed(() => exceptions.value.length);
const toGuardrails = computed(() => here(page.sandboxSettings(`guardrails`)));

const open = ref(false);
const value = useTemplateRef<InstanceType<typeof OverviewValue>>(`value`);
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
    <OverviewSettingRow v-if="served && posture !== undefined" data-setting="overview-posture" icon="shield" :label="t(`sandbox.sandboxNav.guardrails`)">
        <template #hint><PostureHint :posture="posture" /></template>
        <OverviewValue
            ref="value"
            :text="postureWord(posture)"
            :gloss="advanced ? undefined : t(`sandbox.guardrails.posture.${posture}.line`)"
            :mark="canSet ? `pencil` : undefined"
            :verb="t(`sandbox.sandboxOverview.change`)"
            data-overview-posture
            @click="open = canSet"
        >
            <template v-if="heldBy !== undefined || differing > 0" #aside>
                <template v-if="heldBy !== undefined">{{ t(`common.access.short.org`, { org: heldBy }) }}</template>
                <RouterLink v-else :to="toGuardrails" class="truncate transition-colors hover:text-content hover:underline" data-overview-posture-exceptions>
                    {{ t(`sandbox.guardrails.exceptions.count`, { count: differing }, differing) }}
                </RouterLink>
            </template>
        </OverviewValue>
        <ResponsiveOverlay
            v-if="canSet"
            v-model="open"
            :anchor="value?.pressed ?? undefined"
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
                        <RouterLink :to="toGuardrails" :class="ui.textButton({ flush: true })" @click="open = false">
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
