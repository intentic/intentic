<script setup lang="ts">
import { Button, Notice, Row, RowGroup, StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { systemSettingsOpen } from "../../osSettings";
import { osRun, osState } from "./system";
import { healthOf, waitingOf } from "./systemCard";

// THIS COMPUTER'S SYSTEM, on This device when it runs Intentic OS: the version it runs, what about it wants the reader (a
// restart waiting, a boot whose checks failed), and the way to System settings, where everything about it is changed
// (../../systemSettings/). This page keeps what a computer holds: its sandboxes, its engine, the drives plugged into it.

const t = useT();

const sign = computed(() => {
    const status = osState.value;
    if (status === undefined) {
        return undefined;
    }
    if (healthOf(status).verdict === `failing`) {
        return { tone: `danger`, words: t(`desktop.os.settings.now.failing`) } as const;
    }
    return waitingOf(status) === undefined ? undefined : ({ tone: `info`, words: t(`desktop.os.settings.now.restart`) } as const);
});
const edition = computed(() => {
    const said = osState.value?.edition;
    return said === `desktop` || said === `server` ? t(`desktop.os.edition.${said}`) : said;
});

const failure = ref<string | undefined>(undefined);
const open = async (): Promise<void> => {
    failure.value = undefined;
    try {
        await systemSettingsOpen(sign.value === undefined ? undefined : `system`);
    } catch (error) {
        failure.value = String(error);
    }
};
</script>

<template>
    <div v-if="osState" class="flex flex-col gap-2">
        <RowGroup>
            <Row
                :icon="osRun === undefined ? `linux` : `spinner`"
                :spin="osRun !== undefined"
                :title="t(`desktop.os.version`, { version: osState.version })"
                :description="edition"
            >
                <template #control>
                    <StatusBadge v-if="sign" size="xs" :variant="sign.tone" :label="sign.words" />
                    <Button size="small" :tier="sign === undefined ? `boring` : `accent`" :label="t(`desktop.os.settings.title`)" @click="open" />
                </template>
            </Row>
        </RowGroup>
        <Notice v-if="failure" tone="warning" class="text-2xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="failure = undefined">
            <span class="font-mono break-words">{{ failure }}</span>
        </Notice>
    </div>
</template>
