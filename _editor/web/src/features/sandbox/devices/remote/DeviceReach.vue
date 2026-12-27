<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { REACH_CHECK, type ReachCheck, type ReachFixResult } from "@intentic/sandbox-contract/schemas/host-reach";
import { Button, ConfirmDialog, CopyButton, DisclosureRow, LeaveAsk, type NoticeModel, Row, RowGroup, RowNote, type Tip, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useId, watch } from "vue";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useTier } from "../../../../client/sandbox/useTier";
import type { MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import {
    REACH_SECTION,
    type ReachRow,
    reachBatch,
    reachNeedsAdmin,
    reachRow,
    reachRows,
    reachSide,
} from "../../../../models/sandbox/devices/hostReach";
import { serviceOperationKey } from "../../../../models/sandbox/devices/remote/remoteService";
import { useOperation } from "../../../../workbench/operations/operations";
import AgentRunStrip from "../health/AgentRunStrip.vue";
import { agentRunLive } from "../../../../models/sandbox/devices/agentRun";
import type { DeviceOps } from "../runners/deviceOps";
import ReachExplainer from "./ReachExplainer.vue";
import ReachStateMark from "./ReachStateMark.vue";
import RemoteServiceRow from "./RemoteServiceRow.vue";

const { machine, ops, refetch } = defineProps<{ machine: MachineRow; ops: DeviceOps; refetch: () => void }>();
const t = useT();
const { activeSandboxId } = useSandbox();
const { canShip } = useTier();
const side = computed(() => reachSide(machine.environments));
const device = computed(() => side.value?.device.hostId);
const allowed = computed(() => canShip.value && side.value?.device.online === true && device.value !== undefined);
const change = useOperation<ReachFixResult, NoticeModel, readonly string[]>(() => `devices/${activeSandboxId.value}/${device.value ?? machine.key}/reach`);
const serviceChange = useOperation(() => (side.value === undefined ? `` : serviceOperationKey(side.value)));
const busy = computed(() => change.busy.value || serviceChange.busy.value || ops.working.value);
const reading = computed(() => {
    const facts = side.value?.device.facts?.reach;
    const answer = change.value.value?.reach;
    return answer !== undefined && (facts === undefined || answer.at > facts.at) ? answer : facts;
});
const rows = computed(() => reachRows(reading.value));
const isService = (row: ReachRow): boolean => row.check.id === REACH_CHECK.lockScreenService || row.action?.kind === `service`;
// What needs a look stays in the list; a setting that is fine folds into one line, since a column of "Ready" is noise.
// The lock-screen service stays either way: it is a thing to set up or remove, not only a reading.
const shown = computed(() => rows.value.filter((row) => row.check.state !== `ok` || isService(row)));
const ready = computed(() => rows.value.filter((row) => row.check.state === `ok` && !isService(row)));
const readyOpen = ref(false);
// A phone lists the first few, worst first, over the rest: Fix all takes them together, and ten settings of a Windows PC
// are read one by one at a desk. Whole while fixes run, whose answers are said on their own rows.
const { mobile } = useDevice();
const PHONE_ROWS = 3;
const all = ref(false);
const folds = computed(() => mobile.value && shown.value.length > PHONE_ROWS + 1);
const cut = computed(() => folds.value && !all.value && !change.busy.value && change.progress.value === undefined);
const listed = computed(() => (cut.value ? shown.value.slice(0, PHONE_ROWS) : shown.value));
const batch = computed(() => reachBatch(reading.value));
const serviceReady = computed(() => reading.value?.checks.some(({ id, state }) => id === REACH_CHECK.lockScreenService && state === `ok`) === true);
const agentRun = computed(() => (side.value === undefined ? undefined : ops.agentRun(side.value)));
const waitingForAdmin = computed(
    () => !serviceReady.value && reachNeedsAdmin(rows.value.map(({ check }) => check).filter(({ id }) => change.progress.value?.includes(id))),
);

const ask = ref<readonly ReachCheck[]>();
const password = ref(``);
const passwordId = useId();
const closeAsk = (): void => {
    password.value = ``;
    ask.value = undefined;
};
watch([device, allowed], closeAsk);
const passwordNote = computed(() =>
    (ask.value ?? [])
        .map(reachRow)
        .flatMap(({ action }) => (action?.kind === `password` ? [action.note] : []))
        .join(` `),
);

const errorOf = (id: string): string | undefined => {
    if (change.busy.value || change.progress.value?.includes(id) !== true) {
        return undefined;
    }
    const outcome = change.value.value?.outcomes.find((result) => result.id === id);
    if (outcome === undefined) {
        return change.failure.value?.detail ?? change.failure.value?.title;
    }
    return outcome.done ? undefined : (outcome.error ?? t(`sandbox.deviceReach.unchanged`));
};

const runFix = (checks: readonly ReachCheck[], typed?: string): void => {
    const connection = device.value;
    if (!allowed.value || busy.value || connection === undefined) {
        return;
    }
    const ids = checks.map(({ id }) => id);
    void change.run({
        what: t(`sandbox.deviceReach.fixing`),
        progress: ids,
        failed: t(`sandbox.deviceReach.failed`),
        quiet: true,
        task: async () => {
            try {
                return await sandboxRpc.remote.fixReach(
                    typed === undefined ? { device: connection, checks: ids } : { device: connection, checks: ids, password: typed },
                );
            } catch (error) {
                const message = errorMessage(error);
                throw new Error(typed !== undefined && message.includes(typed) ? t(`sandbox.deviceReach.unchanged`) : message, { cause: error });
            } finally {
                typed = undefined;
                refetch();
            }
        },
    });
};

const start = (checks: readonly ReachCheck[]): void => {
    if (checks.some(({ fix }) => fix === `password`)) {
        ask.value = checks;
    } else {
        runFix(checks);
    }
};

const confirmPassword = (): void => {
    if (ask.value !== undefined && password.value !== ``) {
        runFix(ask.value, password.value);
        closeAsk();
    }
};

const act = (row: ReachRow): void => {
    if (row.action?.kind === `op` && side.value !== undefined) {
        void ops.runAgent(side.value, row.action.op);
    } else {
        start([row.check]);
    }
};

const dismissAgent = (): void => {
    if (side.value !== undefined) {
        ops.dismissAgent(side.value);
    }
};

const rowAgentRun = (check: ReachCheck) => {
    const op = check.id === REACH_CHECK.beforeSignIn ? `before-sign-in` : check.op;
    return agentRun.value?.op === op && !agentRunLive(agentRun.value) ? agentRun.value : undefined;
};

// Why a fix might stop at the computer, on its button rather than as a standing line under the row.
const fixTip = (row: ReachRow): Tip | undefined => {
    const admin = !serviceReady.value && reachNeedsAdmin([row.check]);
    const driver = row.check.fix === `driver`;
    return admin || driver
        ? {
              title: admin ? t(`sandbox.deviceReach.needsAdmin`) : t(`sandbox.deviceReach.fix`),
              note: driver ? t(`sandbox.deviceReach.driverNote`) : undefined,
          }
        : undefined;
};

const rowWorking = ({ check }: ReachRow): boolean =>
    (change.busy.value && change.progress.value?.includes(check.id) === true) ||
    (check.op !== undefined && agentRun.value?.op === check.op && agentRunLive(agentRun.value));
</script>

<template>
    <div v-if="side && rows.length" :id="REACH_SECTION" tabindex="-1" class="scroll-mt-4">
        <RowGroup :label="t(`sandbox.deviceReach.title`)">
            <template #info><ReachExplainer :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.deviceReach.title`) })" /></template>
            <template v-if="allowed && batch.length" #actions>
                <Button size="small" tier="accent" :label="t(`sandbox.deviceReach.fixAll`)" :disabled="busy" @click="start(batch)" />
            </template>

            <RowNote v-if="change.busy.value">
                <p role="status">
                    {{ t(`sandbox.deviceReach.fixing`) }}
                    <template v-if="waitingForAdmin">
                        {{ t(`sandbox.deviceReach.adminPrompt`) }}
                    </template>
                </p>
            </RowNote>
            <RowNote v-else-if="change.value.value?.restartNeeded"
                ><p role="status">{{ t(`sandbox.deviceReach.restartNeeded`) }}</p></RowNote
            >

            <template v-for="row in listed" :key="row.check.id">
                <RemoteServiceRow
                    v-if="isService(row)"
                    :row="side"
                    :machine-name="machine.label"
                    :editable="canShip"
                    :reach="row"
                    :blocked="change.busy.value || ops.working.value"
                />
                <Row v-else :title="row.title">
                    <template #lead="{ iconClass }"><ReachStateMark :row="row" :icon-class="iconClass" /></template>
                    <template v-if="allowed && row.action && row.action.kind !== `manual`" #control>
                        <Button
                            v-tooltip.top="fixTip(row)"
                            size="small"
                            tier="quiet"
                            :label="t(`sandbox.deviceReach.fix`)"
                            :aria-label="t(`sandbox.deviceReach.fixNamed`, { name: row.title })"
                            :disabled="busy"
                            :loading="rowWorking(row)"
                            @click="act(row)"
                        />
                    </template>
                    <template v-if="row.action?.kind === `manual` || errorOf(row.check.id) || rowAgentRun(row.check)" #below>
                        <div v-if="row.action?.kind === `manual`" class="flex items-start gap-2">
                            <code class="min-w-0 break-all text-xs text-content">{{ row.action.command }}</code>
                            <CopyButton v-if="canShip" :text="row.action.command" />
                        </div>
                        <p v-if="errorOf(row.check.id)" role="alert" class="text-xs text-danger">{{ errorOf(row.check.id) }}</p>
                        <AgentRunStrip
                            v-if="rowAgentRun(row.check)"
                            :run="rowAgentRun(row.check)!"
                            :machine="machine.label"
                            @dismiss="dismissAgent"
                        />
                    </template>
                </Row>
            </template>

            <RowNote
                v-if="folds && (cut || all)"
                variant="action"
                :icon="cut ? `chevron-down` : `chevron-up`"
                :label="cut ? t(`sandbox.machineMap.moreErrands`, { count: shown.length - PHONE_ROWS }, shown.length - PHONE_ROWS) : t(`sandbox.machineMap.fewerErrands`)"
                @click="all = !all"
            />

            <DisclosureRow
                v-if="ready.length && !cut"
                v-model:open="readyOpen"
                icon="check-circle"
                tone="success"
                :title="t(`sandbox.deviceReach.ready`, { count: ready.length }, ready.length)"
            >
                <template #below>
                    <ul class="flex flex-col gap-1.5 text-sm text-muted">
                        <li v-for="row in ready" :key="row.check.id">{{ row.title }}</li>
                    </ul>
                </template>
            </DisclosureRow>
        </RowGroup>

        <ConfirmDialog
            :open="ask !== undefined && allowed"
            :header="t(`sandbox.deviceReach.passwordTitle`)"
            :description="passwordNote"
            :confirm-label="t(`sandbox.deviceReach.confirm`)"
            :confirm-disabled="password === `` || busy"
            :destructive="false"
            @cancel="closeAsk"
            @confirm="confirmPassword"
        >
            <LeaveAsk :when="password !== ``" @leave="password = ``" />
            <label :for="passwordId" class="block text-xs text-muted">{{ t(`sandbox.deviceReach.password`) }}</label>
            <input
                :id="passwordId"
                v-model="password"
                type="password"
                autocomplete="off"
                maxlength="512"
                :class="ui.input(`w-full`)"
                @keydown.enter.prevent="confirmPassword"
            />
        </ConfirmDialog>
    </div>
</template>
