<!-- How the curator reads the feed: the owner's rules in their own words, and the way to its job, whose rung says whether
     it runs by itself after a scheduled read. The rest of the settings stay on the Extensions tab, where every setting of every extension is. -->
<script setup lang="ts">
import { appLink, Button, RowGroup, RowNote, ui } from "@intentic/extension-ui";
import { computed, ref, watch } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";
import type { Settings } from "./wire";

const { settings, canWrite, saving } = defineProps<{ settings: Settings; canWrite: boolean; saving: boolean }>();
const emit = defineEmits<{ save: [values: Partial<Settings>] }>();

const rules = ref(settings.curationRules);
watch(
    () => settings,
    (next) => {
        rules.value = next.curationRules;
    },
);

const job = computed(() => host().links.sandboxSettings(`agent`, { query: { section: `jobs`, job: `network-curator` } }));
const jobLink = computed(() => appLink(host().href(job.value), () => host().navigate(job.value)));
</script>

<template>
    <!-- No label of its own: the tab above already names it. -->
    <RowGroup>
        <RowNote variant="block"><div class="flex flex-col gap-3">
            <label class="flex flex-col gap-1 text-xs">
                <span class="text-muted">{{ t(`curation.rules`) }}</span>
                <textarea v-model="rules" :class="ui.input({}, `min-h-32`)" :disabled="!canWrite" maxlength="10000" />
                <span class="text-2xs text-subtle">{{ t(`curation.rulesHint`) }}</span>
            </label>
            <a v-bind="jobLink" :class="ui.textButton()" class="self-start text-xs">{{ t(`curation.job`) }}</a>
            <div v-if="canWrite"><Button :label="t(`save`)" size="small" tier="accent" :loading="saving" @click="emit(`save`, { curationRules: rules })" /></div>
        </div></RowNote>
    </RowGroup>
</template>
