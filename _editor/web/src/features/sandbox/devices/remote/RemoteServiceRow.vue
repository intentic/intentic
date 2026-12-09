<!-- Windows' lock screen and administrator prompts on this computer (remoteService.ts): whether remoted's own Windows
     service is set up there, and the one thing to do about it, which waits on an administrator's yes at the computer.
     The wait is kept beyond this view (the operations ledger), so a prompt answered after the person left the page still
     lands. A maintainer acts; anyone else reads. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { Button, Notice, Row } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { accessWords } from "../../../../client/sandbox/access/accessWords";
import type { DeviceRow } from "../../../../models/sandbox/devices/deviceRows";
import type { ReachRow } from "../../../../models/sandbox/devices/hostReach";
import {
    type RemoteServiceChange,
    type RemoteServiceState,
    useRemoteService,
    useRemoteServiceApi,
} from "../../../../models/sandbox/devices/remote/remoteApi";
import { type ServiceRead, serviceDeclined, serviceOperationKey, serviceView, serviceWanted } from "../../../../models/sandbox/devices/remote/remoteService";
import { useOperation } from "../../../../workbench/operations/operations";
import ReachStateMark from "./ReachStateMark.vue";

const { row, machineName, editable, reach, blocked } = defineProps<{
    row: DeviceRow;
    machineName: string;
    editable: boolean;
    reach?: ReachRow;
    blocked?: boolean;
}>();

const t = useT();
const api = useRemoteServiceApi();
const device = computed(() => row.device.hostId);
const query = useRemoteService(() => (serviceWanted(row) ? device.value : undefined));
const read = computed<ServiceRead>(() => {
    if (query.data.value !== undefined) {
        return { kind: `answered`, service: query.data.value };
    }
    return query.error.value === null ? { kind: `waiting` } : { kind: `refused`, reason: errorMessage(query.error.value) };
});

const change = useOperation<RemoteServiceState>(() => serviceOperationKey(row));
const view = computed(() => serviceView(row, machineName, read.value, change.busy.value, editable));
const declined = computed(() => serviceDeclined(change.value.value, machineName));
const maintainersOnly = computed(() => accessWords({ kind: `tier`, floor: `maintainer` }).short);

// The computer's answer after its prompt; one that did not do what it was asked is a failure in its own words.
const act = (action: RemoteServiceChange, label: string): void => {
    const at = device.value;
    if (at === undefined) {
        return;
    }
    void change.run({
        what: `${t(`sandbox.deviceRemote.serviceTitle`)}: ${label}`,
        failed: t(`sandbox.deviceRemote.serviceFailed`),
        quiet: true,
        task: async () => {
            const answer = await api.changeService(at, action);
            await query.refetch();
            if (answer.error !== undefined) {
                throw new Error(answer.error);
            }
            return answer;
        },
    });
};
</script>

<template>
    <!-- In the readiness list (`reach`) it reads like its neighbours: a name, its state as the lead glyph with the sentence on
         hover, and a word on the right only for a wait or a reason the glyph cannot say. -->
    <Row :title="reach?.title ?? t(`sandbox.deviceRemote.serviceTitle`)" :description="reach ? undefined : t(`sandbox.deviceRemote.serviceNote`)">
        <template v-if="reach" #lead="{ iconClass }"><ReachStateMark :row="reach" :icon-class="iconClass" /></template>
        <template v-if="!reach || view.muted" #meta>
            <span
                v-tooltip.top="editable || view.muted ? undefined : maintainersOnly"
                :class="{ 'text-warning': reach?.check.state === `risk` && !view.muted, 'text-content': !view.muted && reach?.check.state !== `risk` }"
            >{{ view.state }}</span>
        </template>
        <template v-if="view.action" #control>
            <Button size="small" :tier="reach ? `quiet` : `boring`" :label="view.action.label" :disabled="blocked" @click="act(view.action.change, view.action.label)" />
        </template>
        <template v-if="declined" #below>
            <p class="text-xs text-muted">{{ declined }}</p>
        </template>
    </Row>
    <Notice v-if="change.failure.value" :of="change.failure.value" />
</template>
