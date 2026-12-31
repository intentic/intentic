<script setup lang="ts">
import { Button, Icon, Modal, Notice, Row, RowGroup, RowNote, StatusBadge, toneInk, ui } from "@intentic/ui";
import { timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import {
    checkWords,
    doubtWords,
    generationMoment,
    generationPlaces,
    generationSize,
    generationTitle,
    testWords,
    troubleWords,
} from "../../../../models/sandbox/devices/backups/backupGenerations";
import type { BackupDoor, BackupRow } from "../../../../models/sandbox/devices/backups/deviceBackups";
import GenerationRestore from "./GenerationRestore.vue";
import type { GenerationPick, Generations } from "./useGenerations";

// ONE SANDBOX'S BACKUPS (2026-12-31), opened from its row: whether they are any good (the last part read back, the last
// sample restored), then each one by date with what it holds in numbers, on the computer and outside it. A press on one
// says what it holds and puts it back (GenerationRestore.vue), in this same box: a reader comparing two dates goes back
// and picks the other.

const t = useT();

const { row, door, name, now, generations, own, held, removable } = defineProps<{
    row: BackupRow;
    door: BackupDoor;
    /** The computer's name. */
    name: string;
    now: number;
    generations: Generations;
    /** It is the sandbox serving this page. */
    own: boolean;
    /** The computer is offline, or a backup or restore runs on it. */
    held: boolean;
    removable: boolean;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ remove: [] }>();

const picked = ref<GenerationPick | undefined>(undefined);
watch(open, (shown) => {
    if (shown) {
        picked.value = undefined;
    }
});

const places = computed(() => generationPlaces(row.backups));
const check = computed(() => checkWords(row.backups, now));
const test = computed(() => testWords(row.backups, now));
const trouble = computed(() => (row.trouble === undefined || row.trouble.kind === `outsideNone` ? undefined : troubleWords(row.trouble, name, now)));
const broken = computed(() => row.trouble?.kind === `damaged` || row.trouble?.kind === `restoreFailed`);
const doubted = computed(() => row.trouble?.kind === `doubted`);
const waiting = computed(() => row.backups?.waiting);
const gaveUp = computed(() => row.backups?.gaveUp);

const checking = computed(() => generations.checks.busy(row.slug));
// A look asked for here that could not be had: the computer's own reason.
const postponed = computed(() => {
    const said = generations.checks.value(row.slug);
    return said?.result === `postponed` || said?.result === `none` || said?.result === `elsewhere` ? said.reason : undefined;
});
const failure = computed(() => generations.checks.failure(row.slug) ?? generations.accepts.failure(row.slug));
const entry = computed(() => ({ slug: row.slug, name: row.name }));

const start = (to: string | undefined): void => {
    const pick = picked.value;
    if (pick === undefined) {
        return;
    }
    open.value = false;
    if (to === undefined) {
        generations.intoSandbox(pick, own);
    } else {
        generations.intoFolder(pick, to);
    }
};
</script>

<template>
    <GenerationRestore v-if="picked" v-model:open="open" :pick="picked" :door="door" :name="name" :now="now" :own="own" :held="held" :read="generations.holds" @back="picked = undefined" @start="start" />
    <Modal v-else v-model:open="open" size="md" :header="t(`sandbox.deviceBackups.of`, { name: row.name })">
        <div class="flex flex-col gap-5">
            <Notice v-if="failure" :of="failure" />
            <RowGroup>
                <RowNote v-if="trouble" icon="exclamation-triangle" :tone="broken ? `danger` : `warning`">
                    <span class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <span>{{ trouble }}</span>
                        <button
                            v-if="doubted"
                            type="button"
                            :class="ui.textButton({ flush: true })"
                            :disabled="held || generations.accepts.busy(row.slug)"
                            @click="void generations.accept(entry)"
                        >
                            {{ t(`sandbox.deviceBackups.look.accept`) }}
                        </button>
                    </span>
                </RowNote>
                <Row :title="t(`sandbox.deviceBackups.look.check`)">
                    <template #description><span :class="check.tone === `danger` ? toneInk(`danger`) : ``">{{ check.text }}</span></template>
                    <template #control>
                        <Button
                            size="small"
                            tier="quiet"
                            :label="t(`sandbox.deviceBackups.look.now`)"
                            :loading="checking"
                            :disabled="held || places.length === 0"
                            @click="void generations.check(entry)"
                        />
                    </template>
                </Row>
                <Row :title="t(`sandbox.deviceBackups.look.test`)">
                    <template #description><span :class="test.tone === `danger` ? toneInk(`danger`) : ``">{{ test.text }}</span></template>
                </Row>
                <RowNote v-if="postponed ?? waiting">{{
                    t(`sandbox.deviceBackups.look.waited`, { why: postponed ?? waiting?.said ?? ``, ago: timeAgo(postponed === undefined ? (waiting?.at ?? now) : now, { now, days: true }) })
                }}</RowNote>
                <RowNote v-if="gaveUp">{{ t(`sandbox.deviceBackups.look.gaveUp`, { count: gaveUp.count, ago: timeAgo(gaveUp.at, { now, days: true }) }, gaveUp.count) }}</RowNote>
            </RowGroup>

            <RowGroup
                v-for="place in places"
                :key="place.from"
                :label="place.from === `here` ? t(`sandbox.deviceBackups.keptHere`, { name }) : t(`sandbox.deviceBackups.keptOutside`, { name })"
            >
                <Row
                    v-for="generation in place.generations"
                    :key="generation.id"
                    interactive
                    header-button
                    chevron
                    :title="generationTitle(generation, now)"
                    :description="generationSize(generation)"
                    @header-click="picked = { slug: row.slug, name: row.name, from: place.from, generation, moment: generationMoment(generation) }"
                    @click="picked = { slug: row.slug, name: row.name, from: place.from, generation, moment: generationMoment(generation) }"
                >
                    <template v-if="generation.doubt" #meta><StatusBadge variant="warning" size="xs" :label="doubtWords(generation.doubt)" /></template>
                </Row>
            </RowGroup>
            <RowNote v-if="places.length === 0" variant="empty">{{
                "repo" in row.standing ? t(`sandbox.deviceBackups.noneHere`, { where: row.standing.repo }) : t(`sandbox.deviceBackups.noneYet`)
            }}</RowNote>
        </div>
        <template #footer>
            <Button v-if="removable" class="mr-auto" tier="quiet" tone="danger" :label="t(`sandbox.deviceBackups.delete.open`)" :disabled="held" @click="emit(`remove`)">
                <template #icon><Icon name="trash" /></template>
            </Button>
            <Button :label="t(`ui.action.close`)" tier="quiet" @click="open = false" />
        </template>
    </Modal>
</template>
