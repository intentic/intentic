<!-- THE COMPUTER THAT TAKES THE SANDBOX OVER IF ITS OWN IS LOST (2026-12-31), under the one it runs on. Named here while all
     is well, from the same list of computers a move is picked from; pressed for in the recovery panel on the day
     (gates/TakeOver.vue), or in the message that says the sandbox went silent. The owner's alone, since it hands another
     computer the key to the backups. After a takeover the row says so, how old the backup was, and the two ways back. -->
<script setup lang="ts">
import { Button, CopyButton, Notice, StatusBadge, ui } from "@intentic/ui";
import { formatDateTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useId, useTemplateRef } from "vue";
import { type MoveTarget, seatOf, secondTargets } from "../../../../models/sandbox/devices/placement/devicePlacement";
import { backupAge, takeOverStand } from "../../../../models/sandbox/second/secondComputer";
import MovePicker from "../../placement/MovePicker.vue";
import type { MoveTo } from "../../placement/useMoveTo";
import SecondHint from "../hints/SecondHint.vue";
import OverviewSettingRow from "../row/OverviewSettingRow.vue";
import OverviewValue from "../row/OverviewValue.vue";
import { useSecondComputer } from "./useSecondComputer";

const t = useT();
const { moveTo, slug } = defineProps<{ moveTo: MoveTo; slug: string | undefined }>();
const { second, offered, takenOver, naming, dropping, name, drop } = useSecondComputer();

// Named a moment ago, the platform hears of it from that computer within half a minute.
const host = computed(() => second.value?.host ?? naming.value.value?.host);
const problem = computed(() => {
    const now = second.value ?? undefined;
    return now === undefined ? naming.value.value?.problem : now.problem;
});
const age = computed(() => {
    const at = second.value?.backupAt === undefined ? naming.value.value?.backupAt : Date.parse(second.value.backupAt);
    return at === undefined || Number.isNaN(at) ? undefined : backupAge(at);
});
const off = computed(() => second.value !== null && second.value !== undefined && takeOverStand(second.value).kind === `off`);

const seat = computed(() => (slug === undefined ? undefined : seatOf(moveTo.placement.value, slug)));
const targets = computed((): readonly MoveTarget[] => (seat.value === undefined ? [] : secondTargets(moveTo.placement.value, seat.value.sandbox, seat.value.column)));
// With no other computer there is nobody to name; one named already stays in sight.
const shown = computed(() => takenOver.value !== undefined || (offered.value && (host.value !== undefined || targets.value.length > 0)));

const value = useTemplateRef<InstanceType<typeof OverviewValue>>(`value`);
const open = ref(false);
const picked = ref<{ readonly to: string; readonly label: string } | undefined>(undefined);
const pick = (target: MoveTarget): void => {
    if (target.column !== undefined) {
        picked.value = { to: target.column.hostId, label: target.label };
        void name(target.column.hostId, target.label);
    }
};

// The backups' folder may be somewhere else on that computer: asked only once it could not read them, and never of an address.
const place = ref(``);
const placeId = useId();
const asksPlace = computed(() => picked.value !== undefined && naming.value.value?.problem !== undefined && !naming.value.value.place.includes(`:/`));
const usePlace = (): void => {
    if (picked.value !== undefined && place.value.trim() !== ``) {
        void name(picked.value.to, picked.value.label, place.value.trim());
    }
};
const CLAIM = `ic sandbox claim`;
</script>

<template>
    <OverviewSettingRow v-if="shown" data-overview="second" data-setting="overview-second" icon="history" :label="t(`sandbox.second.row`)">
        <template #hint><SecondHint /></template>
        <OverviewValue
            ref="value"
            :mark="!offered ? undefined : host ? `pencil` : `plus`"
            :verb="host ? t(`sandbox.second.choose`) : undefined"
            aria-haspopup="menu"
            :aria-expanded="open"
            @click="open = true"
        >
            <span v-if="!host" class="text-muted">{{ offered ? t(`sandbox.second.choose`) : t(`sandbox.second.nobody`) }}</span>
            <template v-else>{{ host }}</template>
            <template v-if="host && (problem || off || age)" #aside>
                <StatusBadge v-if="problem || off" size="xs" variant="warning" :label="problem ? t(`sandbox.second.cannot`) : t(`sandbox.second.notHeard`)" />
                <span v-else class="truncate">{{ t(`sandbox.second.backup`, { ago: age ?? `` }) }}</span>
            </template>
        </OverviewValue>
        <MovePicker
            v-if="offered"
            v-model="open"
            :anchor="value?.pressed ?? undefined"
            :name="``"
            :header="t(`sandbox.second.pick`)"
            :targets="targets"
            cross="start"
            @pick="pick"
        />
        <template v-if="host && offered" #action>
            <Button size="small" tier="quiet" class="-me-1.5" :loading="dropping.busy.value" :aria-label="t(`sandbox.second.stop`)" v-tooltip.top="t(`sandbox.second.takeBack`)" @click="drop">
                <template #icon><Icon name="times" class="text-subtle" /></template>
            </Button>
        </template>
        <template v-if="naming.busy.value || naming.failure.value || dropping.failure.value || problem || takenOver" #below>
            <p v-if="naming.busy.value" class="flex items-center gap-1.5 text-muted" role="status">
                <Icon name="spinner" spin class="shrink-0" />{{ t(`sandbox.second.naming`, { host: picked?.label ?? `` }) }}
            </p>
            <Notice v-else-if="naming.failure.value" :of="naming.failure.value" />
            <template v-else-if="problem">
                <p class="min-w-0 break-words text-warning">{{ problem }}</p>
                <form v-if="asksPlace" class="flex w-full max-w-sm flex-col gap-1" @submit.prevent="usePlace">
                    <label :for="placeId" class="text-muted">{{ t(`sandbox.second.placeField`, { host: picked?.label ?? `` }) }}</label>
                    <div class="flex items-center gap-2">
                        <input :id="placeId" v-model="place" spellcheck="false" autocomplete="off" :placeholder="naming.value.value?.place" :class="ui.input(`min-w-0 flex-1 font-mono`)" />
                        <Button type="submit" size="small" tier="boring" :label="t(`sandbox.second.placeSet`)" :disabled="place.trim() === ``" />
                    </div>
                </form>
            </template>
            <Notice v-if="dropping.failure.value" :of="dropping.failure.value" />
            <div v-if="takenOver" class="flex min-w-0 flex-col items-start gap-1 text-muted" data-taken-over>
                <p class="min-w-0 break-words">
                    {{
                        t(`sandbox.second.tookOver`, {
                            host: takenOver.host,
                            from: takenOver.from ?? t(`sandbox.second.itsComputer`),
                            at: formatDateTime(Date.parse(takenOver.at)),
                        })
                    }}
                    {{ takenOver.backupAt ? t(`sandbox.second.tookOverBackup`, { at: formatDateTime(Date.parse(takenOver.backupAt)) }) : `` }}
                </p>
                <p class="min-w-0 break-words">{{ t(`sandbox.second.goBack`, { from: takenOver.from ?? t(`sandbox.second.itsComputer`) }) }}</p>
                <span class="flex items-center gap-1"><code class="font-mono text-content">{{ CLAIM }}</code><CopyButton :text="CLAIM" /></span>
            </div>
        </template>
    </OverviewSettingRow>
</template>
