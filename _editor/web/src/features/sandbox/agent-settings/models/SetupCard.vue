<script setup lang="ts">
import { jobAccepts, type ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { type ActionItem, Button, InlineRename, OverflowActions, type Tip, type TipRow, useDevice } from "@intentic/ui";
import { computed, inject, onMounted, useTemplateRef, watch } from "vue";
import JobChip from "./JobChip.vue";
import { JOB_STATE } from "./jobState";
import { type PinnedList, pinKnobSummary, pinnedList } from "./modelPinList";
import ModelPinList from "./ModelPinList.vue";
import { modelPinKey } from "@intentic/sandbox-contract/models/model-pins";
import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import { jobKinds } from "../../../../models/conversations/accounts/modelPickerState";
import { modelChoiceLabel, pinAccountLabel } from "../../../../models/providers/modelPins";
import { modelLabelFor } from "../../../../models/providers/providerCatalog";
import { type PinChange, pinChanges, type SetupView } from "./modelSetups";
import { setupName } from "./roleWords";
import { dropTray } from "./useJobDrag";
import { useT } from "@intentic/ui/i18n";

// One setup: its name, the models it runs on in try order, and the jobs put on it. The jobs area is where a dragged job
// is dropped; each chip in it is pressed for the job's own panel. A preset still worked out from what is connected says
// so, and editing its list is what makes it a written one.

const t = useT();
const { coarse } = useDevice();

const {
    setup,
    disabled,
    loaded,
    dropping,
    over,
    activeJob,
    renameOnMount = false,
} = defineProps<{
    setup: SetupView;
    /** Inert while the settings have not been read. */
    disabled: boolean;
    // Whether settings have landed; the empty-list line claims what these jobs will do, so it can't draw before that.
    loaded: boolean;
    /** A job is being dragged: the jobs area reads as somewhere to drop it. */
    dropping: boolean;
    /** The dragged job is over this setup. */
    over: boolean;
    activeJob: ModelRole | undefined;
    /** A setup just made opens with its name ready to type. */
    renameOnMount?: boolean;
}>();

const emit = defineEmits<{
    write: [readonly ModelPin[]];
    open: [PinnedList, number | undefined, HTMLElement];
    rename: [string];
    suggested: [];
    remove: [];
    job: [ModelRole, HTMLElement];
    grab: [PointerEvent, ModelRole, HTMLElement];
}>();

const jobs = inject(JOB_STATE);
const kindOf = (role: ModelRole): string => jobs?.spec(role)?.kind ?? `run`;

const name = computed(() => setupName(setup));

// Built here, over this setup's own list: the page's one picker hangs off whichever setup asked, with this editor in hand.
const list = pinnedList({
    read: () => setup.pins,
    write: (pins) => emit(`write`, pins),
    decode: (pin) => pin,
    encode: (pin) => pin,
    detail: pinKnobSummary,
    knobs: true,
    // Each entry may name the account that pays; the picker offers them, "Any account" first.
    accounts: true,
    // A model that cannot run a turn may sit only on a setup that feeds nothing but one-shot jobs.
    helperJobs: () => setup.roles.length > 0 && setup.roles.every((role) => kindOf(role) === `helper`),
    // A model that only decides or only draws may sit on any setup with a job for it; the setup's other jobs step over it.
    kinds: () => jobKinds(setup.roles.map(jobAccepts)),
});

// An empty list says what it means for the jobs on it, which differs per kind of job: a one-shot does not run, a whole
// session opens on the chat's own model. A preset with nothing to suggest says how it fills instead.
const emptyNote = computed<string | undefined>(() => {
    if (!loaded || setup.reading || setup.pins.length > 0) {
        return undefined;
    }
    if (setup.derived) {
        return t(`sandbox.agentModels.nothingToSuggest`);
    }
    if (setup.roles.length === 0) {
        return t(`sandbox.agentModels.addModelsThenJobs`);
    }
    const kinds = new Set(setup.roles.map(kindOf));
    if (kinds.size > 1) {
        return t(`sandbox.agentModels.emptyMixed`);
    }
    return kinds.has(`helper`) ? t(`sandbox.agentModels.emptyHelpers`) : t(`sandbox.agentModels.emptyRuns`);
});

/* RENAMING, in place, with the app's one rename (<InlineRename>): the same pencil and field as the sandbox's own name. */

const nameField = useTemplateRef<InstanceType<typeof InlineRename>>(`nameField`);
const startRename = (): void => nameField.value?.begin();
// Renaming is the name's own pencil only, never also an action here, so a card never wears two.
// The page writes and redraws; the field closes on the name it was given.
const writeName = async (next: string): Promise<void> => {
    emit(`rename`, next);
};
// On mount rather than an immediate watch, which runs before the field exists; the watch catches a later ask.
onMounted(() => {
    if (renameOnMount) {
        startRename();
    }
});
watch(
    () => renameOnMount,
    (now) => {
        if (now) {
            startRename();
        }
    },
);

/* WHAT "USE SUGGESTED MODELS" WILL DO, said on its hover before it is pressed: every change to this list, row by row. */

// A model referred back to (the new first, the new order) by its short name, or with its provider where two in play share
// one (Opus from Claude Code and from an API key). A model gained, lost or re-run is named whole, as its row on the card
// is, since the provider is which account it runs on.
const nameOf = (pins: readonly ModelPin[]): ((pin: ModelPin) => string) => {
    const short = (pin: ModelPin): string => shortModelLabel(modelLabelFor(pin.provider, pin.model));
    const shared = new Set(
        pins.filter((pin, at) => pins.some((other, before) => before < at && short(other) === short(pin) && modelPinKey(other) !== modelPinKey(pin))).map(short),
    );
    return (pin) => (shared.has(short(pin)) ? modelChoiceLabel(pin) : short(pin));
};

const changeRow = (change: PinChange, modelName: (pin: ModelPin) => string): TipRow => {
    // How it runs, and on which account where it names one: the suggestion names none, so moving back is a change too.
    const how = (pin: ModelPin): string =>
        [
            ...(pin.latest === true ? [t(`chat.modelPicker.latest`)] : []),
            pinKnobSummary(pin) ?? t(`sandbox.agentModels.changes.defaults`),
            pinAccountLabel(pin),
        ]
            .filter((part) => part !== undefined)
            .join(` · `);
    switch (change.kind) {
        case `first`:
            return { label: t(`sandbox.agentModels.changes.first`), value: `${modelName(change.before)} → ${modelName(change.after)}` };
        case `drop`:
            return { label: t(`sandbox.agentModels.changes.drop`), value: modelChoiceLabel(change.pin) };
        case `add`:
            return { label: t(`sandbox.agentModels.changes.add`), value: modelChoiceLabel(change.pin) };
        case `order`:
            return { label: t(`sandbox.agentModels.changes.order`), value: change.pins.map(modelName).join(`, `) };
        case `settings`:
            return { label: t(`sandbox.agentModels.changes.settings`), value: `${modelChoiceLabel(change.after)}: ${how(change.before)} → ${how(change.after)}` };
    }
};

const suggestedRows = computed<readonly TipRow[]>(() => {
    // Not worked out yet: said, since the changes to a part of the list are not the changes this press makes.
    if (setup.suggested === undefined) {
        return [{ label: t(`sandbox.agentModels.changes.models`), value: t(`chat.modelPicker.loadingModels`) }];
    }
    const modelName = nameOf([...setup.pins, ...setup.suggested]);
    const rows = pinChanges(setup.pins, setup.suggested).map((change) => changeRow(change, modelName));
    // The same models as suggested still un-writes the list, so it follows the accounts from then on: the closing line.
    return rows.length > 0 ? rows : [{ label: t(`sandbox.agentModels.changes.models`), value: t(`sandbox.agentModels.changes.unchanged`) }];
});
const suggestedTip = computed<Tip>(() => ({
    title: t(`sandbox.agentModels.useSuggested`),
    rows: suggestedRows.value,
    note: t(`sandbox.agentModels.changes.thenFollows`),
}));

// Its jobs are listed as waiting, its roles are back on the chat's model: said for whichever it holds.
const deleteNote = computed(() =>
    setup.roles.some((role) => jobs?.worn(role) !== undefined) ? t(`sandbox.agentModels.roles.deleteNote`) : t(`sandbox.agentModels.deleteNote`),
);

const actions = computed<readonly ActionItem[]>(() => [
    ...(setup.preset !== undefined && !setup.derived
        ? [
              {
                  id: `suggested`,
                  icon: `sparkles`,
                  label: t(`sandbox.agentModels.useSuggested`),
                  hint: suggestedTip.value,
                  // A phone has no hover: its sheet row carries the same changes as one line.
                  note: suggestedRows.value.map((row) => `${row.label}: ${row.value}`).join(` · `),
                  disabled,
                  run: () => emit(`suggested`),
              } satisfies ActionItem,
          ]
        : []),
    ...(setup.preset === undefined
        ? [{ id: `remove`, icon: `trash`, label: t(`sandbox.agentModels.deleteSetup`), note: deleteNote.value, danger: true, disabled, run: () => emit(`remove`) } satisfies ActionItem]
        : []),
]);

const zoneLabel = computed(() => t(`sandbox.agentModels.jobsOn`, { name: name.value }));
</script>

<template>
    <!-- One surface per setup, and nothing boxed inside it: the models are plain rows, the jobs are chips straight on the
         card. Text weight and spacing tell them apart, so the card reads as one thing rather than four nested ones. -->
    <section class="ui-card flex flex-col gap-3 px-4 py-3" :aria-label="name">
        <header class="flex min-h-8 items-center gap-2">
            <h3 class="flex min-w-0 text-sm font-medium text-content">
                <InlineRename
                    ref="nameField"
                    :value="name"
                    :write="writeName"
                    :label="t(`sandbox.agentModels.setupName`)"
                    :action="t(`sandbox.agentModels.rename`)"
                    :editable="!disabled"
                    :maxlength="40"
                />
            </h3>
            <span v-if="setup.preset !== undefined && setup.name !== undefined" class="truncate text-2xs text-subtle">{{
                t(`sandbox.agentModels.presetWas`, { preset: setupName({ preset: setup.preset, name: undefined }) })
            }}</span>
            <!-- A quiet word, not a tinted badge: on a fresh sandbox every preset is suggested, and three blue pills down the
                 page said nothing a reader had to act on. -->
            <span
                v-if="setup.derived && setup.pins.length > 0"
                class="cursor-help truncate text-2xs text-subtle"
                v-tooltip.top="{ title: t(`sandbox.agentModels.suggested`), note: t(`sandbox.agentModels.suggestedNote`) }"
                >{{ t(`sandbox.agentModels.suggested`) }}</span
            >
            <div class="ml-auto flex shrink-0 items-center gap-1">
                <!-- An action, drawn as one: a select-shaped field read as a form waiting to be filled on every card. -->
                <Button
                    size="small"
                    tier="boring"
                    :label="t(`sandbox.agentModels.addModel`)"
                    :aria-label="t(`sandbox.agentModels.addModelTo`, { name })"
                    aria-haspopup="listbox"
                    :disabled="disabled || setup.reading"
                    @click="(event: MouseEvent) => emit(`open`, list, undefined, event.currentTarget as HTMLElement)"
                >
                    <template #icon><Icon name="plus" /></template>
                </Button>
                <OverflowActions :actions="actions" :header="name" />
            </div>
        </header>

        <!-- Worked out from every connected provider's list, so nothing is drawn until each has answered. -->
        <div v-if="setup.reading" role="status" :aria-label="t(`chat.modelPicker.loadingModels`)" class="flex flex-col gap-0.5">
            <div v-for="width in [`w-44`, `w-32`]" :key="width" class="flex min-h-6.75 items-center gap-2" aria-hidden="true">
                <span class="skeleton h-3 w-3" />
                <span class="skeleton h-3" :class="width" />
            </div>
        </div>
        <ModelPinList
            v-else-if="setup.pins.length > 0"
            bare
            :entries="list.entries.value"
            :note-thinking="list.helperJobs.value"
            @promote="list.promote"
            @remove="list.remove"
            @edit="(index: number, anchor: HTMLElement) => emit(`open`, list, index, anchor)"
        />
        <p v-else-if="emptyNote !== undefined" class="text-2xs text-subtle">{{ emptyNote }}</p>

        <!-- The drop zone: the jobs on this setup, and where a dragged one lands. Drawn only while a job is in flight; at
             rest the chips sit on the card itself, pulled out by the zone's own padding so they line up with the rows. -->
        <div
            :data-setup-drop="setup.id"
            class="-mx-2 flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg p-2"
            :class="dropTray(over, dropping)"
        >
            <ul v-if="setup.roles.length > 0" class="contents" :aria-label="zoneLabel">
                <li v-for="role in setup.roles" :id="`model-job-${role}`" :key="role">
                    <JobChip
                        :role="role"
                        :disabled="disabled"
                        :active="activeJob === role"
                        @grab="(event: PointerEvent, chip: HTMLElement) => emit(`grab`, event, role, chip)"
                        @open="(chip: HTMLElement) => emit(`job`, role, chip)"
                    />
                </li>
            </ul>
            <span v-else class="text-2xs text-subtle">{{ coarse ? t(`sandbox.agentModels.dropJobsTouch`) : t(`sandbox.agentModels.dropJobsHere`) }}</span>
        </div>
    </section>
</template>
