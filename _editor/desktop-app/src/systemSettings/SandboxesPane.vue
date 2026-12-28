<script setup lang="ts">
import { agentLines, Button, Row, RowGroup, RowNote } from "@intentic/ui";
import { usePoll } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { computed } from "vue";
import { signIn } from "../desktop";
import EngineTrouble from "../device/EngineTrouble.vue";
import { signedIn } from "../device/roster";
import SandboxRows from "../device/SandboxRows.vue";
import { REFRESH_EVERY_MS, useDevice } from "../device/useDevice";
import { systemSettingsLeads } from "../osSettings";

// THE SANDBOXES ON THIS PC (2026-12-28: until then on This computer, which Intentic OS no longer has): every one with its
// verbs, done here through this PC's own ic, so they work with the sandbox the PC came with stopped or broken. Under them the
// way to a new one, to Repair, which is outside them all, and the agent that keeps them.

const t = useT();
const {
    facts,
    read,
    refresh,
    groups,
    listError,
    busy,
    running,
    agentPanel,
    agentRestarting,
    agentRestartError,
    agentRestartOutcome,
    reportError,
    restartAgent,
} = useDevice();

const hasEngine = computed(() => facts.value?.hostsSandboxes === true || groups.value.length > 0);
const agentNotes = computed(() => (agentPanel.value === undefined ? [] : agentLines(agentPanel.value)));

const close = (): Promise<void> => getCurrentWindow().close();
const add = async (): Promise<void> => {
    if (signedIn.value === true) {
        await systemSettingsLeads(`new-sandbox`);
        return;
    }
    await signIn();
    await close();
};

// allow(product-polling): Docker and the machine agent push nothing to this window when a sandbox starts elsewhere or an agent comes back; read only while this section is open
usePoll({ everyMs: REFRESH_EVERY_MS, check: refresh, immediate: false }).start();
</script>

<template>
    <div class="flex flex-col gap-6">
        <EngineTrouble v-if="hasEngine" />
        <SandboxRows v-if="groups.length > 0" @opened="() => void close()" />
        <RowGroup v-else-if="read && !listError">
            <RowNote variant="empty">{{ t(`desktop.os.windows.none`) }}</RowNote>
        </RowGroup>

        <RowGroup>
            <Row
                as="button"
                interactive
                chevron
                icon="box-plus"
                :title="t(`desktop.os.settings.sandboxes.add`)"
                data-add-sandbox
                @click="() => void add()"
            />
            <Row
                as="button"
                interactive
                chevron
                icon="wrench"
                :title="t(`desktop.os.settings.sandboxes.repair`)"
                data-repair
                @click="() => void systemSettingsLeads(`repair`)"
            />
        </RowGroup>

        <RowGroup v-if="agentPanel || reportError">
            <Row
                v-if="agentPanel"
                icon="server"
                :tone="agentPanel.state.variant === `success` ? undefined : `warning`"
                :title="t(`desktop.os.settings.sandboxes.agent`)"
                :description="agentPanel.version === undefined ? agentPanel.state.word : `${agentPanel.state.word} · ${agentPanel.version}`"
            >
                <template #control>
                    <Button
                        v-for="action in agentPanel.actions"
                        :key="action.op"
                        size="small"
                        :tier="agentPanel.state.variant === `success` ? `boring` : `accent`"
                        :label="action.label"
                        :loading="agentRestarting"
                        :disabled="running || busy !== undefined"
                        @click="() => void restartAgent()"
                    />
                </template>
            </Row>
            <RowNote v-for="note in agentNotes" :key="note.text" icon="exclamation-circle" tone="warning">{{ note.text }}</RowNote>
            <RowNote v-if="agentRestartError ?? reportError" icon="exclamation-circle" tone="danger">
                <span class="font-mono text-2xs break-words">{{ agentRestartError ?? reportError }}</span>
            </RowNote>
            <RowNote v-else-if="agentRestartOutcome">{{ agentRestartOutcome }}</RowNote>
        </RowGroup>
    </div>
</template>
