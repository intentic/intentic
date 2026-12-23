<!-- The gateway serving a tile's connections, answering "is this still working" where the connector page is actually read. -->
<script setup lang="ts">
import { Button, Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { type BackgroundProcessRow, viewProcessLogs } from "../../../../models/terminal/useBackgroundProcesses";
import RelayExplainer from "../../kinds/RelayExplainer.vue";

const t = useT();

const { rows, busy } = defineProps<{
    rows: readonly BackgroundProcessRow[];
    /** The row a press is still working on. */
    busy: string | undefined;
}>();
const emit = defineEmits<{ start: [row: BackgroundProcessRow]; stop: [row: BackgroundProcessRow] }>();
</script>

<template>
    <RowGroup :label="t(`capabilities.capabilities.backgroundProcess`)">
        <template #info>
            <RelayExplainer
                :label="t(`sandbox.dataProtection.about`, { name: t(`capabilities.capabilities.backgroundProcess`) })"
            />
        </template>
        <Row v-for="row in rows" :key="row.id">
            <!-- State dot goes in `#lead`, where every other list in the app puts one. -->
            <template #lead>
                <span
                    class="h-1.5 w-1.5 shrink-0 rounded-full"
                    :class="row.running ? 'bg-success' : 'bg-content/25'"
                    aria-hidden="true"
                />
            </template>
            <template #title>{{ row.name }}</template>
            <template #meta>
                <span :class="row.running ? 'text-muted' : 'text-warning'">{{
                    row.running ? t(`capabilities.capabilities.running`) : t(`capabilities.capabilities.stopped`)
                }}</span>
            </template>
            <template #control>
                <Button
                    v-if="row.session"
                    :label="t(`capabilities.capabilities.logs`)"
                    size="small"
                    tier="quiet"
                    @click="viewProcessLogs(row)"
                >
                    <template #icon><Icon name="align-left" /></template>
                </Button>
                <Button
                    :label="row.running ? t(`ui.action.restart`) : t(`ui.action.start`)"
                    size="small"
                    tier="quiet"
                    :disabled="busy === row.id"
                    @click="emit(`start`, row)"
                >
                    <template #icon><Icon :name="row.running ? 'refresh' : 'play'" /></template>
                </Button>
                <Button
                    v-if="row.running"
                    :label="t(`ui.action.stop`)"
                    size="small"
                    tier="quiet"
                    tone="danger"
                    :disabled="busy === row.id"
                    @click="emit(`stop`, row)"
                >
                    <template #icon><Icon name="stop" /></template>
                </Button>
            </template>
        </Row>
    </RowGroup>
</template>
