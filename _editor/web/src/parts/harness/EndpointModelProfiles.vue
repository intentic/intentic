<!-- An endpoint's models, each with its own "Runs as" over the endpoint's: the models the server lists now, read from the
     sandbox, and any one the card already sets that it no longer lists, so a setting is never kept out of reach. Drawn
     under the endpoint's own choice once there is something per model to say: two models or more, or one already set. -->
<script setup lang="ts">
import { Picker, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useSandboxScope } from "../../client/sandbox/scope/useSandboxScope";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { choiceOf, endpointHarnessOf, HARNESS_CHOICES, type HarnessChoice, profileLine, profileOf, choiceName, withEndpointProfile } from "../../models/harness/harnessProfile";

const t = useT();
const scope = useSandboxScope();

const { endpoint } = defineProps<{
    /** The endpoint card's id, which its models are asked by. */
    endpoint: string;
}>();

// The card's `harness` text, which every pick here rewrites.
const text = defineModel<string>({ required: true });

const asks = computed(() => endpoint !== `` && scope.supportsRoute(`endpoints.models`));
const { query } = useSandboxQuery({ ...scope.query(`endpoints.models`, () => ({ id: endpoint })), enabled: asks, retry: false }, scope.at);

const harness = computed(() => endpointHarnessOf(text.value));
const listed = computed(() => (query.data.value?.models ?? []).map((model) => model.id));
const rows = computed(() => {
    const set = harness.value.models ?? {};
    const served = new Set(listed.value);
    return [...listed.value, ...Object.keys(set).filter((id) => !served.has(id))].map((id) => ({ id, listed: served.has(id), choice: choiceOf(set[id]) }));
});
const shows = computed(() => listed.value.length > 1 || Object.keys(harness.value.models ?? {}).length > 0);

// A server with a shelf of models would bury the card under them; the rest are one press away.
const SHOWN = 5;
const all = ref(false);
const shown = computed(() => (all.value ? rows.value : rows.value.slice(0, SHOWN)));

// "As the endpoint" in place of Auto: a model with no answer of its own runs as the endpoint does, whatever that is.
const options = computed(() =>
    HARNESS_CHOICES.map((value) =>
        value === `auto`
            ? { value, label: t(`sandbox.harnessProfile.asEndpoint`), hint: t(`sandbox.harnessProfile.asEndpointHint`) }
            : { value, label: choiceName(value), hint: profileLine(value) },
    ),
);
const pick = (model: string, choice: HarnessChoice | undefined): void => {
    text.value = withEndpointProfile(text.value, profileOf(choice ?? `auto`), model);
};
</script>

<template>
    <section v-if="shows" class="flex flex-col gap-0.5 pt-1" data-model-profiles>
        <span class="text-2xs font-medium text-muted">{{ t(`sandbox.harnessProfile.perModel`) }}</span>
        <div v-for="row in shown" :key="row.id" class="flex min-w-0 items-center gap-3" :data-model-profile="row.id">
            <span class="min-w-0 truncate font-mono text-xs text-content" v-tooltip.overflow="row.id">{{ row.id }}</span>
            <span v-if="!row.listed" class="shrink-0 text-2xs text-subtle">{{ t(`sandbox.harnessProfile.notListed`) }}</span>
            <span class="min-w-2 flex-1" />
            <Picker
                variant="ghost"
                class="shrink-0"
                :model-value="row.choice"
                :options="options"
                :aria-label="t(`sandbox.harnessProfile.modelAria`, { model: row.id })"
                :header="row.id"
                @update:model-value="(choice: HarnessChoice | undefined) => pick(row.id, choice)"
            />
        </div>
        <button v-if="rows.length > SHOWN && !all" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `self-start`)" @click="all = true">
            {{ t(`sandbox.harnessProfile.showAll`, { count: rows.length }) }}
        </button>
    </section>
</template>
