<!-- Where an automation's new agents run: the rung of the model ladder its job is on, by its name and the model it tries first, moved onto another where it is shown. -->
<script setup lang="ts">
import { type AutomationSummary, automationJob } from "@intentic/sandbox-contract/schemas/automations";
import { appLink, ui } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { host } from "../host";
import ChoiceList from "./ChoiceList.vue";
import PropertyPopover from "./PropertyPopover.vue";
import PropertyRow from "./PropertyRow.vue";
import { EDITABLE_VALUE } from "./propertyLook";
import { rungChoices, runsOn } from "./rungWords";
import { useAutomationPatch } from "./useAutomationPatch";
import { t } from "../i18n.js";

const props = defineProps<{ automation: AutomationSummary }>();

// The host's ladder, as the Jobs page has it; a host without one (before API 2.86.0) offers only the way there.
const rungs = computed(() => host().models.rungs?.() ?? []);
const now = computed(() =>
    runsOn(props.automation, rungs.value, (pin) => host().models.describe({ ...pin, account: pin.account ?? props.automation.account }).label),
);
const said = computed(() => {
    const value = now.value;
    if (value.kind === `rung`) {
        return value.models === undefined ? value.name : `${value.name}, ${value.models}`;
    }
    return value.kind === `own` ? value.models : t(`rungProperty.none`);
});
const choices = computed(() => rungChoices(rungs.value));

const anchor = ref<HTMLElement>();
const open = ref(false);
const picked = ref(``);
const { patch, error, saving, drafting } = useAutomationPatch(computed(() => props.automation));

const begin = (): void => {
    picked.value = props.automation.setup ?? ``;
    error.value = undefined;
    open.value = true;
};

// Named in the save, the sandbox moves its job onto the rung, and a list of its own from before rungs is left behind.
const save = async (): Promise<void> => {
    const setup = picked.value;
    const saved = await patch((stored) => {
        const { models: _models, account: _account, ...rest } = stored;
        return { ...rest, setup };
    });
    if (saved) {
        open.value = false;
    }
};

// Where the rungs themselves are edited, opened on this automation's job. Not from a draft, whose job does not exist yet
// and which leaving would lose.
const jobs = computed(() => host().links.sandboxSettings(`agent`, { query: { section: `jobs`, job: automationJob(props.automation.id) } }));
const jobsLink = computed(() => appLink(host().href(jobs.value), () => host().navigate(jobs.value)));
</script>

<template>
    <PropertyRow :label="t(`rungProperty.label`)">
        <button ref="anchor" type="button" :class="EDITABLE_VALUE" :aria-label="t(`rungProperty.change`, { now: said })" @click="begin">
            <template v-if="now.kind === `rung`">
                <span class="text-sm text-content">{{ now.name }}</span>
                <span class="text-xs text-subtle">{{ now.models ?? t(`rungProperty.noModels`) }}</span>
            </template>
            <template v-else-if="now.kind === `own`">
                <span class="text-sm text-content">{{ now.models }}</span>
                <span class="text-xs text-subtle">{{ t(`rungProperty.ownList`) }}</span>
            </template>
            <template v-else>
                <span class="text-sm text-warning">{{ t(`rungProperty.none`) }}</span>
                <span class="text-xs text-subtle">{{ t(`rungProperty.noneNote`) }}</span>
            </template>
        </button>

        <PropertyPopover v-model="open" :anchor="anchor" :header="t(`rungProperty.label`)" :saving="saving" :error="error" :can-save="picked !== ``" @save="save">
            <ChoiceList v-if="choices.length > 0" v-model="picked" :choices="choices" :label="t(`rungProperty.label`)" />
            <a v-if="!drafting" v-bind="jobsLink" :class="ui.textButton()" class="self-start text-xs">{{ t(`rungProperty.editRungs`) }}</a>
        </PropertyPopover>
    </PropertyRow>
</template>
