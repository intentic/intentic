<!-- WHAT STAYS SET FOR ONE CONVERSATION (models/fleet/presses/conversationSettings.ts), opened from its menu's one row for
     it: what of it reaches the reader, whether it asks before it goes ahead, whether its permission cards are answered for
     them, and the AI accounts it may run on. Each saves as it is pressed and says whether it follows the sandbox. The debug
     bundle stands at the foot, being for a report about the conversation rather than work on it. -->
<script setup lang="ts">
import type { NotifyLevel } from "@intentic/sandbox-contract/schemas/agents";
import { Button, Icon, Modal, Row, RowGroup, SegmentedControl, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watchEffect } from "vue";
import { agentDisplayTitle } from "../../../models/agent-status/agentStatus-meta";
import { agentWork, notifyFromAgent } from "../../../models/fleet/agentActions";
import { downloadBundle } from "../../../models/fleet/presses/agentBundle";
import { closeConversationSettings, type ConversationSettingsAsk, conversationSettingsOf, notifyAnswer, pressAutoApprove, proceedAnswer } from "../../../models/fleet/presses/conversationSettings";
import { useAgentMenu } from "../../../models/fleet/presses/useAgentMenu";
import { useAgents } from "../../../models/fleet/useAgents";
import { startOperation, useOperation } from "../../../workbench/operations/operations";

const { ask } = defineProps<{ ask: ConversationSettingsAsk }>();

const t = useT();
const { agentById, setAutoApprove, setAvoidAccount, setProceed } = useAgents();
const { facts } = useAgentMenu(() => undefined);

const agent = computed(() => agentById(ask.id));
const settings = computed(() => {
    const { value: card } = agent;
    const selected = ask.selected.flatMap((id) => agentById(id) ?? []);
    return card === undefined ? undefined : conversationSettingsOf(card, { ...facts.value, here: true, selected });
});
// The conversation went (archived for good, another sandbox opened) or nothing of it is left to set: so does the dialog.
watchEffect(() => {
    if (settings.value === undefined) {
        closeConversationSettings();
    }
});

const LEVELS = computed(() => [
    { value: `all` as const, label: t(`agents.agentSessionMenu.notifyAll`) },
    { value: `asks` as const, label: t(`agents.agentSessionMenu.notifyAsks`) },
    { value: `none` as const, label: t(`agents.agentSessionMenu.notifyNone`) },
]);
// The pill pressed holds while the sandbox is told, since the card it is read off moves only with the answer.
const asked = ref<NotifyLevel>();
const level = computed({
    get: () => asked.value ?? settings.value?.notify?.level ?? `none`,
    set: (chosen: NotifyLevel) => {
        const { value: at } = settings;
        if (at?.notify === undefined || chosen === level.value) {
            return;
        }
        const answer = notifyAnswer(at.notify, chosen);
        asked.value = chosen;
        void startOperation(`${agentWork(ask.id)}/notify`, {
            what: t(`agents.agentSessionMenu.notifyLabel`),
            quiet: true,
            failed: t(`agents.agentSessionMenu.notifyFailed`),
            task: () => notifyFromAgent(ask.id, answer, ask.sandboxId),
        }).finally(() => (asked.value = undefined));
    },
});

const setProceeds = (on: boolean): void => {
    const { value: at } = settings;
    if (at?.proceed !== undefined) {
        const answer = proceedAnswer(at.proceed, on);
        void startOperation(`${agentWork(ask.id)}/proceed`, {
            what: t(`agents.agentSessionMenu.proceedLabel`),
            quiet: true,
            failed: t(`agents.agentSessionMenu.proceedFailed`),
            task: () => setProceed(ask.id, answer),
        });
    }
};
const letUse = (account: string, used: boolean): void =>
    void startOperation(`${agentWork(ask.id)}/accounts`, {
        what: t(`agents.agentSessionMenu.accountsLabel`),
        quiet: true,
        failed: t(`agents.agentSessionMenu.accountsFailed`),
        task: () => setAvoidAccount(ask.id, account, !used),
    });

// What the mark does, on the row itself and never behind a hover: it gives permission away.
const autoApproveNote = computed(() => {
    if (settings.value?.autoApprove?.inherited === true) {
        return t(`agents.autoApprove.inheritedHint`);
    }
    return facts.value.computer === true ? t(`agents.autoApprove.markHintComputer`) : t(`agents.autoApprove.markHint`);
});
const autoApproveTitle = computed(() => {
    const count = settings.value?.autoApprove?.ids.length ?? 1;
    return count > 1 ? t(`agents.autoApprove.markSelected`, { count }) : t(`agents.autoApprove.mark`);
});

const bundleKey = computed(() => `${agentWork(ask.id)}/bundle` as const);
const bundle = useOperation(() => bundleKey.value);
const saveBundle = (): void =>
    void startOperation(bundleKey.value, {
        what: t(`agents.agentSessionMenu.bundleGathering`),
        done: (name) => t(`agents.agentSessionMenu.bundleSaved`, { name }),
        failed: t(`agents.agentSessionMenu.bundleFailed`),
        task: () => downloadBundle(ask.id),
    });
</script>

<template>
    <Modal
        :open="settings !== undefined"
        size="md"
        :header="t(`agents.conversationSettings.title`)"
        :description="agent === undefined ? undefined : agentDisplayTitle(agent)"
        @update:open="closeConversationSettings()"
    >
        <div v-if="settings" class="flex flex-col gap-5">
            <RowGroup>
                <Row v-if="settings.notify" icon="bell" :title="t(`agents.agentSessionMenu.notifyLabel`)" indent data-setting="conversation-notify">
                    <template #below><SegmentedControl v-model="level" :options="LEVELS" wrap class="self-start" /></template>
                </Row>
                <Row
                    v-if="settings.proceed"
                    icon="play"
                    :title="t(`agents.agentSessionMenu.proceedWithoutAsking`)"
                    :description="settings.proceed.own ? t(`agents.agentSessionMenu.proceedApart`) : t(`agents.agentSessionMenu.proceedFollows`)"
                    data-setting="conversation-proceed"
                >
                    <template #control>
                        <ToggleSwitch
                            :model-value="settings.proceed.on"
                            :aria-label="t(`agents.agentSessionMenu.proceedWithoutAsking`)"
                            @update:model-value="setProceeds"
                        />
                    </template>
                </Row>
                <Row v-if="settings.autoApprove" icon="bolt" :title="autoApproveTitle" :description="autoApproveNote" data-setting="conversation-auto-approve">
                    <template #control>
                        <!-- Followed from the conversation that started it, it is on whatever is pressed here: said, not offered. -->
                        <ToggleSwitch
                            :model-value="settings.autoApprove.on"
                            :disabled="settings.autoApprove.inherited"
                            :aria-label="autoApproveTitle"
                            @update:model-value="(on: boolean) => pressAutoApprove(setAutoApprove, settings?.autoApprove?.ids ?? [], on)"
                        />
                    </template>
                </Row>
            </RowGroup>
            <RowGroup v-if="settings.accounts" :label="t(`agents.agentSessionMenu.accountsLabel`)">
                <Row v-for="account in settings.accounts" :key="account.key" :title="account.label">
                    <template #control>
                        <ToggleSwitch
                            :model-value="account.used"
                            :aria-label="account.label"
                            @update:model-value="(used: boolean) => letUse(account.key, used)"
                        />
                    </template>
                </Row>
            </RowGroup>
        </div>
        <template v-if="settings?.bundle" #footer>
            <Button size="small" tier="quiet" class="me-auto" :label="t(`agents.agentSessionMenu.bundle`)" :loading="bundle.busy.value" @click="saveBundle">
                <template #icon><Icon name="download" /></template>
            </Button>
        </template>
    </Modal>
</template>
