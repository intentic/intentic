<!-- How long an automation lasts, the page's third axis ("Forever", "Until it fires", "Until Dec 4, 09:00"), changed where it is said. -->
<script setup lang="ts">
import { instantOf, localInputOf } from "@intentic/extension-ui";
import { automationAxes } from "@intentic/sandbox-contract/schemas/automation-axes";
import type { Automation, AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { computed, ref } from "vue";
import { lastsWords } from "../axes/axesWords";
import EndsFields from "../schedule/EndsFields.vue";
import PropertyPopover from "./PropertyPopover.vue";
import PropertyRow from "./PropertyRow.vue";
import { EDITABLE_VALUE, FIXED_VALUE } from "./propertyLook";
import { useAutomationPatch } from "./useAutomationPatch";
import { t } from "../i18n.js";

const props = defineProps<{ automation: AutomationSummary }>();

const said = computed(() => lastsWords(automationAxes(props.automation)));
// A one-time wake lasts once by what it is; anything else may stop as it first fires, on a date, or both.
const fixed = computed(() => props.automation.trigger.kind === `once`);

const anchor = ref<HTMLElement>();
const open = ref(false);
const stopAfterFirst = ref(false);
// The form's spelling of a moment ("2026-11-04T09:00"); blank is no end date.
const expiresAt = ref(``);
const at = computed(() => instantOf(expiresAt.value));
const dateError = computed(() =>
    expiresAt.value === `` || Number.isNaN(at.value) || at.value > Date.now() ? undefined : t(`useAutomationForm.endPassed`),
);
const { patch, error, saving } = useAutomationPatch(computed(() => props.automation));

const begin = (): void => {
    stopAfterFirst.value = props.automation.until === `first-fire`;
    expiresAt.value = props.automation.expiresAt === undefined ? `` : localInputOf(props.automation.expiresAt);
    error.value = undefined;
    open.value = true;
};

// An end date left as it was keeps its stored instant, so opening and saving moves nothing by a rounding minute.
const save = async (): Promise<void> => {
    const kept = props.automation.expiresAt;
    const ends = expiresAt.value === `` ? undefined : kept !== undefined && localInputOf(kept) === expiresAt.value ? kept : at.value;
    const saved = await patch((stored) => {
        const next: Automation = { ...stored };
        delete next.until;
        delete next.expiresAt;
        if (stopAfterFirst.value) {
            next.until = `first-fire`;
        }
        if (ends !== undefined && !Number.isNaN(ends)) {
            next.expiresAt = ends;
        }
        return next;
    });
    if (saved) {
        open.value = false;
    }
};
</script>

<template>
    <PropertyRow :label="t(`axes.lasts`)">
        <span v-if="fixed" :class="FIXED_VALUE" class="text-sm text-content">{{ said }}</span>
        <button v-else ref="anchor" type="button" :class="EDITABLE_VALUE" class="text-sm text-content" :aria-label="t(`axes.change`, { now: said })" @click="begin">
            {{ said }}
        </button>

        <PropertyPopover
            v-model="open"
            :anchor="anchor"
            :header="t(`axes.lasts`)"
            :saving="saving"
            :error="error"
            :can-save="dateError === undefined && (expiresAt === `` || !Number.isNaN(at))"
            @save="save"
        >
            <EndsFields v-model:stop-after-first="stopAfterFirst" v-model:expires-at="expiresAt" :at="at" :error="dateError" />
        </PropertyPopover>
    </PropertyRow>
</template>
