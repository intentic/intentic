<!-- Which sandbox is copied from: the ones there are to choose from, or the chosen one with where the reading of it
     stands. -->
<script setup lang="ts">
import type { SandboxSummary } from "@intentic/api-contract";
import { Button, Icon, Row, RowGroup, SandboxLogo, ui, vTooltip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { sleepOfSandbox } from "../../../client/sandbox/wake/sandboxAnswer";
import { farSandboxNote } from "../../../components/ownSandboxes";
import type { ReadingStep } from "../../../models/copies/readPlan";

const { sources, source, step, read, held } = defineProps<{
    sources: readonly SandboxSummary[];
    source: SandboxSummary | undefined;
    /** Where the reading stands; undefined while there is none. */
    step: ReadingStep | undefined;
    /** What it has is on the page, so it can be looked at again. */
    read: boolean;
    /** A copy is going on: what it is from is not changed under it. */
    held: boolean;
}>();
const emit = defineEmits<{ choose: [id: string | undefined]; look: [] }>();

const t = useT();
const sleep = computed(() => (source === undefined ? undefined : sleepOfSandbox(source)));
const line = computed(() => {
    if (source === undefined) {
        return ``;
    }
    return step === `waking` ? t(`sandbox.copy.waking`) : step === `reading` ? t(`sandbox.copy.reading`) : farSandboxNote(source);
});
</script>

<template>
    <RowGroup :label="t(`sandbox.copy.from`)">
        <Row v-if="source" :title="source.name" :description="line" :data-copy-from="source.id">
            <template #lead="{ mark }"><SandboxLogo :image="source.image" :name="source.name" :size="mark" /></template>
            <template #control>
                <Icon v-if="step !== undefined" name="spinner" spin class="text-sm text-subtle" aria-hidden="true" />
                <Button v-else-if="!read && !held" tier="accent" size="small" :disabled="sleep?.wakeable === false" @click="emit(`look`)">
                    {{ sleep === undefined ? t(`sandbox.copy.look`) : t(`sandbox.copy.wakeAndLook`) }}
                </Button>
                <button
                    v-else-if="!held"
                    type="button"
                    :class="ui.iconButton({ size: `md` })"
                    :aria-label="t(`sandbox.copy.lookAgain`)"
                    v-tooltip.top="t(`sandbox.copy.lookAgain`)"
                    @click="emit(`look`)"
                >
                    <Icon name="refresh" class="text-sm" />
                </button>
                <Button v-if="sources.length > 1 && !held" tier="quiet" size="small" @click="emit(`choose`, undefined)">{{
                    t(`sandbox.copy.another`)
                }}</Button>
            </template>
        </Row>
        <Row
            v-for="row in source === undefined ? sources : []"
            :key="row.id"
            interactive
            header-button
            chevron
            :title="row.name"
            :description="farSandboxNote(row)"
            :data-copy-source="row.id"
            @header-click="emit(`choose`, row.id)"
            @click="emit(`choose`, row.id)"
        >
            <template #lead="{ mark }"><SandboxLogo :image="row.image" :name="row.name" :size="mark" /></template>
        </Row>
    </RowGroup>
</template>
