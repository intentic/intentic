<script setup lang="ts">
import { AUTO_MODEL_GUIDANCE_MAX } from "@intentic/sandbox-contract/schemas/settings";
import { type ModelRole, type ModelRoleEntry, PRESET_SETUPS, type WornRole } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { SetupSettings } from "@intentic/sandbox-contract/models/model-setups";
import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import { Button, MarkdownDocument, Modal, Notice, ResponsiveOverlay, Section, type Tip, useTrimmedDraft } from "@intentic/ui";
import { computed, nextTick, provide, ref, shallowRef, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { modelsHref } from "../../../../lib/routes/modelsPath";
import FactsHint, { type HintFact } from "../../../../components/FactsHint.vue";
import { catalogsReading, rereadUnread, roleSources, unreadProviders, useConnectedCatalogs } from "../../../../models/providers/roleModel";
import { judgeOff } from "../../../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../../../models/sandbox/guardrails/useGuardrails";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import JobTray from "./JobTray.vue";
import { JOB_STATE, type JobNote } from "./jobState";
import type { PinnedList } from "./modelPinList";
import {
    type SetupsView,
    type SetupsWrite,
    setupsView,
    withJobOn,
    withJobOnNewSetup,
    withNewSetup,
    withoutSetup,
    withSetupName,
    withSetupPins,
    withSuggestedModels,
    withSuggestedPlaces,
} from "./modelSetups";
import ModelJobPanel from "./ModelJobPanel.vue";
import { coreRoles, shownRoles } from "../../../../models/jobs/modelRoles";
import { useModelRoles } from "../../../../models/jobs/useModelRoles";
import ModelPinPicker from "./ModelPinPicker.vue";
import SetupCard from "./SetupCard.vue";
import { firstDecider } from "./decisionJob";
import { IMAGE_ROLE, imageChipNote, imageDrawer } from "./imageJob";
import { modelLabelFor, providerDisplayLabel } from "../../../../models/providers/providerCatalog";
import { providerReady } from "../../../../models/providers/access";
import { centreInPane } from "../../../../workbench/hub/settingAnchor";
import { roleLabel, setupName } from "./roleWords";
import { type DropTarget, dropTray, useJobDrag } from "./useJobDrag";
import { useT } from "@intentic/ui/i18n";

// Every model choice the sandbox makes: the jobs that pick a model, and the setups they run on (named, ordered lists of
// models). Low, Medium and High are always there, worked out from what is connected until edited; the owner makes any
// others. A fresh sandbox places each job on its suggested setup. Jobs taken off a setup wait in the list at the top,
// with one press to put each back on its suggestion, or a drag or press to choose another setup. Nothing is
// stored per card: the page is read off two settings through the contract's resolver (modelSetups.ts), so it draws what
// will run.

const t = useT();

// A refused write is put back on screen by useSandboxSettings; `refusal` says why here, or the press reads as nothing.
const { settings, patch, save, refusal } = useSandboxSettings();
// The jobs: the sandbox's own and its extensions', as its daemon serves them (useModelRoles.ts). Every one is placed when a
// map is first written, so a switched-off extension's job keeps its place; only those switched on are drawn.
const { roles, worn } = useModelRoles();
const known = computed<readonly ModelRoleEntry[]>(() => roles.value ?? coreRoles());
const shown = computed(() => shownRoles(known.value));
const loaded = computed(() => settings.value !== undefined && roles.value !== undefined);
// The roles, placed on setups beside the jobs (2026-12-23) but suggested none, so never written down for one nobody
// placed: `known` stays the jobs alone.
// compat(daemon<1.469.0): the jobs list's `worn`; without it no role is drawn here, and its card keeps its own list.
const wornRoles = computed<readonly WornRole[]>(() => worn.value ?? []);
const wornOf = (role: ModelRole | undefined): WornRole | undefined => wornRoles.value.find((entry) => entry.id === role);

// The presets are worked out from each connected provider's catalog, so the page keeps those read while it is open.
useConnectedCatalogs();

const stored = computed<SetupSettings>(() => ({ modelSetups: settings.value?.modelSetups ?? [], roleSetups: settings.value?.roleSetups }));
const view = computed<SetupsView>(() => setupsView(stored.value, roleSources.value, shown.value, wornRoles.value, catalogsReading.value || !loaded.value));
const write = (fields: SetupsWrite | undefined): void => {
    if (fields !== undefined) {
        patch(fields);
    }
};

// A setup is named by the page in the reader's words; its number is the id's, so two made in a row read in order.
const newName = (n: number): string => t(`sandbox.agentModels.setupN`, { n });

// The card whose name opens ready to type: the one just made from the header's button.
const justMade = ref<string | undefined>(undefined);
const makeSetup = (): void => {
    const made = withNewSetup(stored.value, newName, []);
    justMade.value = made.id;
    write(made.write);
};

/* WHAT A CHIP SAYS BESIDE ITS NAME, provided to every chip on the page. */

// The judge is the one job switchable off elsewhere (Guardrails: it runs only while sandbox commands ask); while off its
// chip says so, and it stays movable.
const guardrails = useGuardrails();
const judgeIsOff = computed(() => judgeOff(guardrails.served.value, guardrails.decide(`sandbox.commands`)?.rule));

// The one job on this page not answered by a model list alone: Auto also reads what it is told to weigh. Explicit save,
// and the schema's own cap (AUTO_MODEL_GUIDANCE_MAX), the one the daemon refuses past. Saved trimmed, so measured
// trimmed (useTrimmedDraft), or a save that landed would still read "Not saved yet".
const { draft: guidance, stored: storedGuidance } = useTrimmedDraft(() => settings.value?.autoModelGuidance, `agent.autoGuidance`);
const guidanceSet = computed(() => (storedGuidance.value ?? ``).trim() !== ``);
const saveGuidance = (text: string): void => patch({ autoModelGuidance: text.trim() });
const guidanceOpen = ref(false);

provide(JOB_STATE, {
    note: (role: ModelRole): JobNote | undefined => {
        if (role === `safety-judge` && judgeIsOff.value) {
            return { text: t(`sandbox.agentModels.notInUse`), dim: true };
        }
        if (role === `model-router` && guidanceSet.value) {
            return { text: t(`sandbox.agentModels.guided`), dim: false };
        }
        if (role === IMAGE_ROLE && loaded.value && setupOf(role)?.reading !== true) {
            return imageChipNote(imageDrawer(pinsOf(role), providerReady, roleSources.value), !view.value.unassigned.includes(role));
        }
        // Said since no setup lists it: an installed decision model is asked first wherever its jobs are placed.
        const setup = setupOf(role);
        const decider = setup === undefined ? undefined : firstDecider(role, setup, roleSources.value);
        return decider === undefined ? undefined : { text: t(`sandbox.agentModels.first`, { model: shortModelLabel(modelLabelFor(decider.provider, decider.model)) }), dim: false };
    },
    spec: (role: ModelRole): ModelRoleEntry | undefined => known.value.find((entry) => entry.id === role),
    worn: wornOf,
});

/* MOVING A JOB: by drag, or from its panel. One write either way. */

const setupOf = (role: ModelRole) => view.value.setups.find((setup) => setup.roles.includes(role));
const pinsOf = (role: ModelRole): readonly ModelPin[] => setupOf(role)?.pins ?? [];
const move = (role: ModelRole, target: DropTarget): void => {
    if (target.kind === `new`) {
        write(withJobOnNewSetup(stored.value, known.value, role, newName, pinsOf(role)));
        return;
    }
    const id = target.kind === `unassigned` ? undefined : target.id;
    const already =
        id === undefined
            ? view.value.unassigned.includes(role) || view.value.following.includes(role)
            : view.value.setups.find((setup) => setup.id === id)?.roles.includes(role) === true;
    if (!already) {
        write(withJobOn(stored.value, known.value, role, id));
    }
};

const drag = useJobDrag(move);
// A job and a role in flight are let go in different places: one waits to be placed, the other goes back to the chat's model.
const draggingRole = computed(() => drag.dragging.value && wornOf(drag.dragged.value) !== undefined);
const draggingJob = computed(() => drag.dragging.value && !draggingRole.value);
// A setup of its own starts as a copy of what the job runs on, so it is not offered while that is still being read.
const copyable = computed(() => drag.dragged.value === undefined || setupOf(drag.dragged.value)?.reading !== true);
const waiting = computed(() => shown.value.filter((role) => view.value.unassigned.includes(role.id)));
const placeSuggested = (): void => write(withSuggestedPlaces(stored.value, known.value, waiting.value));
// What the press will do, on its hover: each waiting job and the setup it lands on.
const placesTip = computed<Tip>(() => ({
    title: t(`sandbox.agentModels.suggestedPlaces`),
    rows: waiting.value.map((role) => {
        const setup = view.value.setups.find((candidate) => candidate.id === role.setup);
        return { label: roleLabel(role), value: setup === undefined ? role.setup : setupName(setup) };
    }),
}));

/* WHAT EACH SECTION IS FOR, said once, in its (i). The page under each heading starts with what it holds. */

const setupFacts = computed<readonly HintFact[]>(() => [
    { icon: `move`, text: t(`sandbox.agentModels.hint.move`) },
    {
        icon: `sparkles`,
        term: PRESET_SETUPS.map((preset) => setupName({ preset, name: undefined })).join(`, `),
        text: t(`sandbox.agentModels.hint.presets`),
    },
]);
const waitingFacts = computed<readonly HintFact[]>(() => [
    { icon: `ban`, text: t(`sandbox.agentModels.hint.helpersOff`) },
    { icon: `comments`, text: t(`sandbox.agentModels.hint.sessionsOnChat`) },
    // What an extension starts by itself for a job on a rung (the daemon's extensions/problems/) it leaves to a press here.
    { icon: `pause`, text: t(`sandbox.agentModels.hint.waitsForPress`) },
]);
const roleFacts = computed<readonly HintFact[]>(() => [
    { icon: `comments`, text: t(`sandbox.agentModels.roles.hintChat`) },
    { icon: `automations`, text: t(`sandbox.agentModels.roles.hintAutomation`) },
]);

const jobOpen = shallowRef<{ readonly role: ModelRole; readonly anchor: HTMLElement } | undefined>(undefined);
const openJob = (role: ModelRole, anchor: HTMLElement): void => {
    if (drag.consumeClick()) {
        return;
    }
    // A second press on the chip that opened it closes it; the overlay ignores presses on its own anchor so this can.
    jobOpen.value = jobOpen.value?.anchor === anchor ? undefined : { role, anchor };
};
const setJobOpen = (open: boolean): void => {
    if (!open) {
        jobOpen.value = undefined;
    }
};
const moveOpenJob = (target: DropTarget): void => {
    const job = jobOpen.value;
    jobOpen.value = undefined;
    if (job !== undefined) {
        move(job.role, target);
    }
};
const openGuidance = (): void => {
    jobOpen.value = undefined;
    guidanceOpen.value = true;
};

// A link naming a job (`?job=safety-judge`, Safety's "Change in Models") lands on that job: its chip is scrolled to and
// its panel opened, since the panel is where the job's setup is chosen. Read once, then dropped, so Back and a later
// visit start plainly.
const route = useRoute();
const router = useRouter();
watch(
    [loaded, () => [...shown.value, ...wornRoles.value].find((role) => role.id === route.query[`job`])?.id],
    async ([isLoaded, role]) => {
        if (!isLoaded || role === undefined) {
            return;
        }
        await nextTick();
        const chip = document.getElementById(`model-job-${role}`)?.querySelector(`button`);
        if (chip !== null && chip !== undefined) {
            centreInPane(chip);
            jobOpen.value = { role, anchor: chip };
        }
        void router.replace({ query: { ...route.query, job: undefined } });
    },
    { immediate: true },
);

/* THE MODEL PICKER, one for the page, hung off whichever setup asked. */

interface PickerTarget {
    readonly anchor: HTMLElement;
    readonly header: string;
    readonly list: PinnedList;
    readonly index: number | undefined;
}
const editing = shallowRef<PickerTarget | undefined>(undefined);
const editingPin = computed<ModelPin | undefined>(() =>
    editing.value?.index === undefined ? undefined : editing.value.list.entries.value[editing.value.index]?.pin,
);
// While adding: the list's first model, which the picker ticks as what these jobs run on now.
const editingCurrent = computed<ModelPin | undefined>(() =>
    editing.value === undefined || editing.value.index !== undefined ? undefined : editing.value.list.entries.value[0]?.pin,
);

// Adding to a list that already has a model adds a fallback, tried only when the ones above it cannot answer; the
// header says so, since the list otherwise reads as a set rather than an order.
const openPicker = (list: PinnedList, index: number | undefined, anchor: HTMLElement): void => {
    if (editing.value?.anchor === anchor) {
        editing.value = undefined;
        return;
    }
    const header =
        index !== undefined
            ? t(`shared.model`)
            : list.entries.value.length > 0
              ? t(`sandbox.agentModels.addFallback`)
              : t(`sandbox.modelPinPicker.addModel`);
    editing.value = { anchor, header, list, index };
};
const setPickerOpen = (open: boolean): void => {
    if (!open) {
        editing.value = undefined;
    }
};
const pick = (pin: ModelPin): void => editing.value?.list.apply(editing.value.index, pin);
// A knob changes the entry being edited; while adding there is no entry yet to configure.
const configure = (pin: ModelPin): void => {
    if (editing.value?.index !== undefined) {
        editing.value.list.apply(editing.value.index, pin);
    }
};

const cardProps = computed(() => ({ disabled: !loaded.value, loaded: loaded.value, dropping: drag.dragging.value, activeJob: jobOpen.value?.role }));
const draggedName = computed(() => {
    const asRole = wornOf(drag.dragged.value);
    if (asRole !== undefined) {
        return asRole.label;
    }
    const dragged = drag.dragged.value === undefined ? undefined : known.value.find((role) => role.id === drag.dragged.value);
    return dragged === undefined ? (drag.dragged.value ?? ``) : roleLabel(dragged);
});
</script>

<template>
    <!-- `id` so a chat's "Turn it off everywhere" link can land here directly, not at the top of a long settings page. -->
    <div id="models" class="flex flex-col gap-4">
        <!-- The jobs on no setup: where a fresh sandbox's jobs all start, since nothing runs a job nobody placed. Shown while
             it holds any, and while a job is in flight as the place to take one off its setup. -->
        <!-- Not a <RowGroup>: what sits under these headings are cards and a drop zone, not rows on one surface. What a
             section is for and how it is worked is its (i), never a caption under the header (2026-12-09: the owner read the
             page as text, a title and more text, and the drag caption showed with nothing left to drag). -->
        <Section v-if="view.unassigned.length > 0 || draggingJob" :label="t(`sandbox.agentModels.notAssigned`)" :heading="2">
            <template #info>
                <FactsHint :label="t(`sandbox.agentModels.hint.aboutNotAssigned`)" :title="t(`sandbox.agentModels.hint.notAssigned`)" :facts="waitingFacts" />
            </template>
            <template v-if="view.unassigned.length > 0" #actions>
                <Button
                    size="small"
                    tier="boring"
                    :label="t(`sandbox.agentModels.placeSuggested`)"
                    :disabled="!loaded"
                    v-tooltip.bottom="placesTip"
                    @click="placeSuggested"
                >
                    <template #icon><Icon name="sparkles" /></template>
                </Button>
            </template>
            <JobTray
                :roles="view.unassigned"
                :label="t(`sandbox.agentModels.notAssigned`)"
                :disabled="!loaded"
                :active-job="jobOpen?.role"
                :target="!draggingRole"
                :dropping="draggingJob"
                :over="draggingJob && drag.isOver({ kind: `unassigned` })"
                :empty="t(`sandbox.agentModels.dropToUnassign`)"
                @grab="drag.begin"
                @job="openJob"
            />
        </Section>

        <Section data-setting="agent-model-setups" :label="t(`sandbox.agentModels.setups`)" :heading="2">
            <template #info>
                <FactsHint :label="t(`sandbox.agentModels.hint.aboutSetups`)" :title="t(`sandbox.agentModels.hint.setups`)" :facts="setupFacts" />
            </template>
            <template #actions>
                <!-- What every setup picks among: the sandbox's connected models, a page of their own. -->
                <Button :as="RouterLink" :to="modelsHref()" size="small" tier="quiet" :label="t(`sandbox.agentModels.modelsLink`)">
                    <template #icon><Icon name="arrow-up-right" /></template>
                </Button>
                <Button size="small" tier="boring" :label="t(`sandbox.agentModels.newSetup`)" :disabled="!loaded" @click="makeSetup">
                    <template #icon><Icon name="plus" /></template>
                </Button>
            </template>
            <!-- The suggested lists leave these providers out until their models can be read, which is asked again by itself. -->
            <Notice v-if="unreadProviders.length > 0" class="mb-3" tone="warning" size="sm" :retry="rereadUnread">
                <span class="font-medium">{{ unreadProviders.map(providerDisplayLabel).join(`, `) }}</span> · {{ t(`chat.modelPicker.couldntLoadModels`) }}
            </Notice>
            <div class="flex flex-col gap-3">
                <SetupCard
                    v-for="setup in view.setups"
                    :key="setup.id"
                    :setup="setup"
                    v-bind="cardProps"
                    :over="drag.isOver({ kind: `setup`, id: setup.id })"
                    :rename-on-mount="justMade === setup.id"
                    @write="(pins: readonly ModelPin[]) => write(withSetupPins(stored, setup.id, pins))"
                    @open="openPicker"
                    @rename="(name: string) => write(withSetupName(stored, setup.id, name))"
                    @suggested="setup.preset !== undefined && write(withSuggestedModels(stored, setup.preset))"
                    @remove="write(withoutSetup(stored, setup.id))"
                    @job="openJob"
                    @grab="drag.begin"
                />
                <!-- While a job is in flight: drop it here for a setup of its own, starting as a copy of what it runs on now. -->
                <div
                    v-if="drag.dragging.value && copyable"
                    data-setup-drop="new"
                    class="flex items-center justify-center gap-2 rounded-lg p-4 text-xs"
                    :class="[dropTray(drag.isOver({ kind: `new` }), true), drag.isOver({ kind: `new` }) ? `text-link` : `text-subtle`]"
                >
                    <Icon name="plus" class="text-2xs" aria-hidden="true" />
                    {{ t(`sandbox.agentModels.dropForNew`) }}
                </div>
            </div>
        </Section>

        <!-- Last, since nothing here waits for anyone: a role on no setup is an ordinary one. Set off by what the tray above
             the ladder adds to its own gap, since a card ends flush. -->
        <Section v-if="view.following.length > 0 || draggingRole" class="mt-3" :label="t(`sandbox.agentModels.roles.following`)" :heading="2">
            <template #info>
                <FactsHint :label="t(`sandbox.agentModels.roles.about`)" :title="t(`sandbox.agentModels.roles.hint`)" :facts="roleFacts" />
            </template>
            <JobTray
                :roles="view.following"
                :label="t(`sandbox.agentModels.roles.following`)"
                :disabled="!loaded"
                :active-job="jobOpen?.role"
                :target="draggingRole"
                :dropping="draggingRole"
                :over="draggingRole && drag.isOver({ kind: `unassigned` })"
                :empty="t(`sandbox.agentModels.roles.dropHere`)"
                @grab="drag.begin"
                @job="openJob"
            />
        </Section>
    </div>

    <!-- The chip in flight, riding the pointer; pointer-events off so the page underneath answers the hit test. -->
    <Teleport to="body">
        <div
            v-if="drag.dragging.value && drag.dragged.value !== undefined"
            class="ui-glass pointer-events-none fixed left-0 top-0 z-50 rotate-2 rounded-full px-2 py-1 text-xs text-content"
            :style="drag.ghostStyle.value"
            aria-hidden="true"
        >
            {{ draggedName }}
        </div>
    </Teleport>

    <ResponsiveOverlay
        :model-value="jobOpen !== undefined"
        :anchor="jobOpen?.anchor"
        panel-class="w-80"
        side="bottom"
        @update:model-value="setJobOpen"
    >
        <ModelJobPanel
            v-if="jobOpen !== undefined"
            :role="jobOpen.role"
            :view="view"
            :judge-off="judgeIsOff"
            :guidance-set="guidanceSet"
            @move="moveOpenJob"
            @guidance="openGuidance"
        />
    </ResponsiveOverlay>

    <!-- The router's second setting, opened from its own panel: a document, so it takes the dialog rather than a field
         shell inside a drawer — the same surface the system prompt is written on. -->
    <Modal :open="guidanceOpen" size="lg" :header="t(`sandbox.agentModels.howAutoChooses`)" @update:open="guidanceOpen = $event">
        <div class="flex flex-col gap-4">
            <!-- A writing surface, not a field: it opens at the height of something you would compose rather than snapping
                 shut around one line of placeholder. -->
            <MarkdownDocument
                v-model="guidance"
                class="min-h-40"
                :editable="loaded"
                :stored="storedGuidance"
                :saving="save.isPending.value"
                save="explicit"
                :label="t(`sandbox.agentModels.howAutoChooses`)"
                :max-chars="AUTO_MODEL_GUIDANCE_MAX"
                :placeholder="t(`sandbox.agentModels.whatYoudTellSomebody`)"
                @save="saveGuidance"
            />
            <Notice v-if="refusal !== undefined" :of="refusal" />
        </div>
    </Modal>

    <!-- Mount once so the picker can place itself on open. -->
    <ModelPinPicker
        :open="editing !== undefined"
        :anchor="editing?.anchor"
        :header="editing?.header"
        :pin="editingPin"
        :current="editingCurrent"
        :knobs="editing?.list.knobs === true"
        :accounts="editing?.list.accounts === true"
        :helper-jobs="editing?.list.helperJobs.value === true"
        :kinds="editing?.list.kinds.value ?? []"
        :taken="editing?.list.taken.value ?? []"
        @update:open="setPickerOpen"
        @pick="pick"
        @configure="configure"
    />
</template>
