<script setup lang="ts">
import { Button, Row, toneInk, useDevice } from "@intentic/ui";
import { formatList } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { outsideLate, outsideStanding, outsideWords } from "../../../../models/sandbox/devices/backups/backupGenerations";
import type { BackupDoor, BackupRow } from "../../../../models/sandbox/devices/backups/deviceBackups";
import DeviceOpFailure from "../runners/DeviceOpFailure.vue";
import OutsidePlaceDialog from "./OutsidePlaceDialog.vue";
import type { Generations } from "./useGenerations";

// THE COPY OUTSIDE THE COMPUTER, the second row of its Backups (2026-12-31): the daily ones lie on the disk they are there to
// outlive. While nobody has said where a copy goes the row asks, and takes "Not needed" for an answer; then it says the
// place and the age of the oldest of the newest copies there, and offers one now once that is over a week.

const t = useT();
const { mobile } = useDevice();

const { door, name, rows, now, generations, held } = defineProps<{
    door: BackupDoor;
    name: string;
    rows: readonly BackupRow[];
    now: number;
    generations: Generations;
    /** The computer is offline, or a backup or restore runs on it. */
    held: boolean;
}>();

const outside = computed(() => outsideStanding(rows, now));
const place = computed(() => (outside.value.kind === `set` ? outside.value.place : undefined));
const late = computed(() => outsideLate(outside.value));
const lateWords = computed(() => {
    const at = outside.value;
    if (at.kind !== `set` || !late.value) {
        return undefined;
    }
    // Named only where some are behind and others are not; the row above says it of all of them.
    const names = at.late.length === 0 || at.all ? undefined : t(`sandbox.deviceBackups.outside.late`, { names: formatList(at.late) }, at.late.length);
    const said = [names, at.said].filter((each) => each !== undefined);
    return said.length === 0 ? undefined : said.join(` `);
});

const asking = ref(false);
const busy = computed(() => generations.outsideRun.busy.value);
const failure = computed(() => generations.outsideRun.failure.value);

const copyNow = (to: string): void => generations.copyOutside(to, rows.map((row) => ({ slug: row.slug, name: row.name })));
const set = async (to: string, synced: boolean): Promise<void> => {
    if (await generations.setOutside(to, synced)) {
        asking.value = false;
        if (rows.length > 0) {
            copyNow(to);
        }
    }
};
const none = async (): Promise<void> => {
    if (await generations.setOutside(``, false)) {
        asking.value = false;
    }
};
</script>

<template>
    <Row :title="t(`sandbox.deviceBackups.outside.row`)">
        <template #description>
            <span class="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                <span class="min-w-0" :class="late ? toneInk(`warning`) : ``">{{ outsideWords(outside, now) }}</span>
                <template v-if="place">
                    <span v-if="!mobile" aria-hidden="true">·</span>
                    <span class="min-w-0 truncate font-mono" :class="mobile ? `w-full` : ``" :title="place">{{ place }}</span>
                </template>
            </span>
        </template>
        <template #control>
            <Button v-if="outside.kind === `unsaid`" size="small" tier="quiet" :label="t(`sandbox.deviceBackups.outside.notNeeded`)" :disabled="held || busy" @click="none" />
            <Button v-if="late && place" size="small" tier="boring" :label="t(`sandbox.deviceBackups.outside.copyNow`)" :disabled="held || busy" @click="copyNow(place)" />
            <Button
                size="small"
                :tier="outside.kind === `unsaid` ? `boring` : `quiet`"
                :label="place ? t(`sandbox.deviceBackups.outside.change`) : t(`sandbox.deviceBackups.outside.choose`)"
                :disabled="held || busy"
                @click="asking = true"
            />
        </template>
        <template v-if="lateWords || (failure && !asking)" #below>
            <p v-if="lateWords" class="text-xs text-muted">{{ lateWords }}</p>
            <DeviceOpFailure v-if="failure && !asking" :of="failure" :machine="name" />
        </template>
    </Row>
    <OutsidePlaceDialog v-model:open="asking" :door="door" :name="name" :place="place" :busy="busy" :failure="failure" @set="set" @none="none" />
</template>
