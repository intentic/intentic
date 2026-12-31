<script setup lang="ts">
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { Button, SectionHeader, ui } from "@intentic/ui";
import { computed, inject } from "vue";
import { RouterLink } from "vue-router";
import { providerReady } from "../../../../models/providers/access";
import { roleSources } from "../../../../models/providers/roleModel";
import { modelsHref } from "../../../../lib/routes/modelsPath";
import { IMAGE_ROLE, imageChoiceDetail, imageDrawer, imageWarning } from "./imageJob";
import { JOB_STATE } from "./jobState";
import JobWeekSpend from "./JobWeekSpend.vue";
import { leadPin, type SetupsView, type SetupView } from "./modelSetups";
import { roleBlurb, roleLabel, setupName } from "./roleWords";
import type { DropTarget } from "./useJobDrag";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../../lib/routes/links";
import ModelRun from "../../../../parts/providers/ModelRun.vue";
import LadderRung from "../jobs/LadderRung.vue";

// One job, opened from its chip: what it does, and which setup it runs on, as a choice between every setup on the page,
// a new one, or none (back to the list of jobs that run on nothing). The same move a drag makes, for a phone, a keyboard, or anyone who would rather pick from a list.
// Picking one is the whole gesture, so the panel shuts on it. A role's panel opens on the chat's own model, the ordinary
// place for one: no setup is suggested for it, and none means the chat decides.

const t = useT();

const { role, view, judgeOff, guidanceSet, bare = false } = defineProps<{
    role: ModelRole;
    view: SetupsView;
    /** The safety judge is switched off under Safety, so its setup is not in use. */
    judgeOff: boolean;
    /** The router has written guidance, which it reads beside its models. */
    guidanceSet: boolean;
    /** Opened from a row that already says which job this is: the choices alone, with no name, words or spend over them. */
    bare?: boolean;
}>();

const emit = defineEmits<{ move: [DropTarget]; guidance: [] }>();

const jobs = inject(JOB_STATE);
const spec = computed(() => jobs?.spec(role));
const worn = computed(() => jobs?.worn(role));
const title = computed(() => worn.value?.label ?? (spec.value === undefined ? role : roleLabel(spec.value)));
const blurb = computed(() => worn.value?.brief ?? (spec.value === undefined ? undefined : roleBlurb(spec.value)));
const kind = computed(() => spec.value?.kind ?? `run`);

// The Images job is served only by the models that draw, so each choice says what would draw there rather than its first
// model (imageJob.ts), and a job placed where nothing draws says so above the choices.
const isImage = computed(() => role === IMAGE_ROLE);
const drawerOn = (pins: readonly ModelPin[]) => imageDrawer(pins, providerReady, roleSources.value);
const onSetup = computed(() => !view.unassigned.includes(role));
// The setup it is on; while its models are still being read (modelSetups.ts `reading`) nothing is claimed about them.
const ownSetup = computed(() => view.setups.find((setup) => setup.roles.includes(role)));
const ownReading = computed(() => ownSetup.value?.reading === true);
const ownDrawer = computed(() => (isImage.value && !ownReading.value ? drawerOn(ownSetup.value?.pins ?? []) : undefined));
const drawWarning = computed(() => (ownDrawer.value === undefined ? undefined : imageWarning(ownDrawer.value, onSetup.value)));

interface Choice {
    readonly key: string;
    readonly label: string;
    /** What the choice runs on, drawn as a model; else what it means, in words. */
    readonly pin?: ModelPin | undefined;
    readonly detail: string | undefined;
    /** Its place on the ladder, from the lowest rung; none for a choice that is on no rung. */
    readonly rung?: number;
    readonly target: DropTarget;
    readonly on: boolean;
}

const onNone = computed(() => view.unassigned.includes(role) || view.following.includes(role));

// What running on no setup is called, and what it means: a role leaves it to the chat, a one-shot job does not run.
const noneDetail = computed(() => {
    if (worn.value !== undefined) {
        return t(`sandbox.agentModels.roles.chatModelNote`);
    }
    if (isImage.value) {
        return imageChoiceDetail(drawerOn([]), false);
    }
    return kind.value === `helper` ? t(`sandbox.agentModels.doesntRun`) : t(`sandbox.agentModels.chatModel`);
});
const none = computed<Choice>(() => ({
    key: `unassigned`,
    label: worn.value === undefined ? t(`sandbox.agentModels.notAssigned`) : t(`sandbox.agentModels.roles.chatModel`),
    detail: noneDetail.value,
    target: { kind: `unassigned` },
    on: onNone.value,
}));

const setupDetail = (setup: SetupView): string | undefined => {
    if (setup.reading) {
        return t(`chat.modelPicker.loadingModels`);
    }
    if (isImage.value) {
        return imageChoiceDetail(drawerOn(setup.pins), true);
    }
    return setup.pins.length === 0 ? t(`sandbox.agentModels.noModelsYet`) : undefined;
};

const choices = computed<readonly Choice[]>(() => [
    ...(worn.value === undefined ? [] : [none.value]),
    ...view.setups.map<Choice>((setup, rung) => ({
        key: setup.id,
        rung,
        // The preset suggested for this job says so, which is what a reader placing it for the first time looks for.
        label: setup.id === spec.value?.setup ? t(`sandbox.agentModels.suggestedFor`, { name: setupName(setup) }) : setupName(setup),
        pin: isImage.value ? undefined : leadPin(setup.pins, roleSources.value),
        detail: setupDetail(setup),
        target: { kind: `setup`, id: setup.id },
        on: setup.roles.includes(role),
    })),
    ...(worn.value === undefined ? [none.value] : []),
    // Starts as a copy of what the job runs on now, so it is offered once that is known.
    ...(ownReading.value
        ? []
        : [
              {
                  key: `new`,
                  label: t(`sandbox.agentModels.newSetup`),
                  // A job on none has nothing to copy, so its new setup starts as empty as the one it leaves.
                  detail: onNone.value ? t(`sandbox.agentModels.startsEmpty`) : t(`sandbox.agentModels.copyOfNow`),
                  target: { kind: `new` },
                  on: false,
              } satisfies Choice,
          ]),
]);
</script>

<template>
    <div class="flex flex-col gap-3" :class="bare ? `p-1` : `p-3`">
        <div v-if="!bare" class="flex flex-col gap-0.5">
            <p class="text-sm font-medium text-content">{{ title }}</p>
            <p v-if="blurb !== undefined" class="text-2xs text-muted">{{ blurb }}</p>
            <!-- Spend is filed under a job of its own; a role's conversations are filed under what they were doing. -->
            <JobWeekSpend v-if="worn === undefined" :role="role" />
        </div>

        <!-- The judge can be switched off elsewhere, which is said where its setup is picked. -->
        <p v-if="role === `safety-judge` && judgeOff" class="text-2xs text-subtle">
            {{ t(`sandbox.agentModels.nothingJudgingCommandsAt`) }}
            <RouterLink :to="here(page.sandboxSettings(`guardrails`))" :class="ui.textButton({ inline: true })">{{
                t(`sandbox.agentModels.turnJudgeOn`)
            }}</RouterLink>
            {{ t(`sandbox.agentModels.inGuardrails`) }}
        </p>

        <p v-if="drawWarning !== undefined" class="flex items-start gap-1.5 text-2xs text-warning">
            <Icon name="exclamation-triangle" class="shrink-0" aria-hidden="true" />
            <span
                >{{ drawWarning }}
                <!-- Nothing connected draws: the way out is connecting one; a setup that only lacks one is fixed right here. -->
                <RouterLink v-if="ownDrawer?.kind === `none` && !ownDrawer.offered" :to="modelsHref()" :class="ui.textButton({ inline: true })">{{ t(`sandbox.agentModels.modelsLink`) }}</RouterLink></span
            >
        </p>

        <!-- The router is the one job with a second setting: what it should weigh, in the owner's words. -->
        <div v-if="role === `model-router`" class="flex items-center gap-2">
            <Button size="small" :tier="guidanceSet ? `boring` : `quiet`" :label="t(`sandbox.agentModels.guidance`)" @click="emit(`guidance`)" />
            <span v-if="guidanceSet" class="text-2xs text-subtle">{{ t(`sandbox.agentModels.autoReadsIt`) }}</span>
        </div>

        <div role="radiogroup" :aria-label="t(`sandbox.agentModels.runsOn`)" class="flex flex-col gap-1">
            <SectionHeader v-if="!bare" :label="t(`sandbox.agentModels.runsOn`)" density="dense" aria-hidden="true" />
            <button
                v-for="choice in choices"
                :key="choice.key"
                type="button"
                role="radio"
                :aria-checked="choice.on"
                class="ui-row-select flex items-center gap-3 rounded-md px-2.5 py-1.5 text-left text-xs max-md:min-h-11"
                :class="{ 'ui-row-select-on': choice.on }"
                @click="choice.on ? undefined : emit(`move`, choice.target)"
            >
                <LadderRung v-if="choice.rung !== undefined" :rungs="view.setups.length" :at="choice.rung" class="shrink-0 text-base text-muted" />
                <Icon v-else :name="choice.key === `new` ? `plus` : `comments`" class="shrink-0 text-base text-subtle" aria-hidden="true" />
                <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span class="truncate text-xs text-content" data-select-title>{{ choice.label }}</span>
                    <ModelRun v-if="choice.pin !== undefined" mark :pin="choice.pin" class="text-2xs text-muted" />
                    <span v-else-if="choice.detail !== undefined" class="truncate text-2xs text-subtle">{{ choice.detail }}</span>
                </span>
                <Icon v-if="choice.on" name="check" class="shrink-0 text-link" aria-hidden="true" />
            </button>
        </div>
    </div>
</template>
