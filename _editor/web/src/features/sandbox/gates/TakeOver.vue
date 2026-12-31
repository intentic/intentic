<script setup lang="ts">
import { Button, type ButtonTier, ConfirmDialog, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useNow } from "@intentic/ui/async";
import { computed, ref } from "vue";
import { apiClient } from "../../../lib/useApi";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import RunCommand from "../../../components/RunCommand.vue";
import { backupAge, takeOverStand } from "../../../models/sandbox/second/secondComputer";
import { useOperation } from "../../../workbench/operations/operations";

// THE WAY OVER (2026-12-31): the sandbox's computer is lost and its owner named another one for that day, so one press
// restores its newest backup there. The platform carries the press; that computer hears it within half a minute, and
// this page finds the sandbox again at its own address once it runs. What the backup does not hold is said before the
// press, since the press is what decides to go on without it.

const t = useT();
const { tier } = defineProps<{ tier: ButtonTier }>();
const { active, refresh } = useSandbox();

const second = computed(() => active.value?.secondHost ?? undefined);
const stand = computed(() => (second.value === undefined ? undefined : takeOverStand(second.value)));
const now = useNow(() => stand.value?.kind === `ready`);
const age = computed(() => (stand.value?.kind === `ready` ? backupAge(stand.value.backupAt, now.value) : ``));
// The computer it is lost with, by the name it reported itself under.
const from = computed(() => active.value?.hostReport?.machine ?? t(`sandbox.second.itsComputer`));

const confirming = ref(false);
const asking = useOperation(`gates/take-over`);
const takeOver = async (): Promise<void> => {
    confirming.value = false;
    const sandboxId = active.value?.id;
    const host = second.value?.host;
    if (sandboxId === undefined || host === undefined || asking.busy.value) {
        return;
    }
    await asking.run({
        what: t(`sandbox.second.asking`, { host }),
        failed: t(`sandbox.second.askFailed`, { host }),
        quiet: true,
        task: async () => {
            await apiClient.sandbox.takeOver({ sandboxId });
            await refresh();
        },
    });
};
</script>

<template>
    <div v-if="second && stand" class="flex min-w-0 flex-col gap-2" data-take-over>
        <p v-if="second.failed && stand.kind !== `taking`" class="text-xs text-danger">{{ t(`sandbox.second.lastFailed`, { why: second.failed }) }}</p>

        <p v-if="stand.kind === `taking` || stand.kind === `asked`" class="flex items-start gap-2 text-sm text-content" role="status">
            <Icon name="spinner" spin class="shrink-0" />
            {{ stand.kind === `taking` ? t(`sandbox.second.taking`, { host: second.host }) : t(`sandbox.second.asked`, { host: second.host }) }}
        </p>
        <div v-else-if="stand.kind === `ready`" class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button
                :tier="tier"
                size="small"
                :label="t(`sandbox.second.letTakeOver`, { host: second.host })"
                :loading="asking.busy.value"
                data-take-over-press
                @click="confirming = true"
            />
            <span class="text-xs text-subtle">{{ t(`sandbox.second.fromBackup`, { ago: age }) }}</span>
        </div>
        <template v-else-if="stand.kind === `off`">
            <p class="text-xs text-muted">{{ t(`sandbox.second.off`, { host: second.host }) }}</p>
            <RunCommand command="ic sandbox take-over" />
        </template>
        <p v-else-if="stand.kind === `cannot`" class="text-xs text-muted">{{ t(`sandbox.second.cannotBecause`, { host: second.host, why: stand.why }) }}</p>
        <Notice v-if="asking.failure.value" :of="asking.failure.value" />

        <ConfirmDialog
            :open="confirming"
            :header="t(`sandbox.second.confirmTitle`, { host: second.host, name: active?.name ?? `` })"
            :description="t(`sandbox.second.confirmBody`, { ago: age, from })"
            :confirm-label="t(`sandbox.second.takeOver`)"
            :destructive="false"
            @cancel="confirming = false"
            @confirm="takeOver"
        />
    </div>
</template>
