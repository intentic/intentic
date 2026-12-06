<!-- The holder roles this sandbox plays for others on intentic-network/4, each off until the owner turns it on: a shelter
     (the write target and inbox of the authors it admits, so they can sleep), a registry (the authors it keeps, read from
     wherever they are held, with their gaps), a guide (the holders whose signed catalogs it read, and how it heard of
     them). Below each, what it holds now; above, the guides this sandbox asks as a reader and the authors it refuses. -->
<script setup lang="ts">
import { Button, InfoHint, Row, RowGroup, RowNote, StatusBadge, timeAgo, ToggleSwitch, ui, useNow } from "@intentic/extension-ui";
import { computed, reactive, ref, watch } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";
import type { RolesView, Settings } from "./wire";

const { roles, settings, canWrite, syncing } = defineProps<{ roles: RolesView; settings: Settings; canWrite: boolean; syncing: boolean }>();
const emit = defineEmits<{ saved: []; sync: [] }>();
const now = useNow();

// The role settings as the form edits them, saved together.
const FIELDS = [`roleShelter`, `shelterAuthors`, `roleRegistry`, `registryAuthors`, `registryTypes`, `registryLanguages`, `roleGuide`, `guideSeeds`, `guides`, `refused`] as const;
type Form = Pick<Settings, (typeof FIELDS)[number]>;
const formOf = (from: Settings): Form => ({
    roleShelter: from.roleShelter,
    shelterAuthors: from.shelterAuthors,
    roleRegistry: from.roleRegistry,
    registryAuthors: from.registryAuthors,
    registryTypes: from.registryTypes,
    registryLanguages: from.registryLanguages,
    roleGuide: from.roleGuide,
    guideSeeds: from.guideSeeds,
    guides: from.guides,
    refused: from.refused,
});
const form = reactive(formOf(settings));
watch(
    () => settings,
    (next) => {
        Object.assign(form, formOf(next));
    },
);
const dirty = computed(() => FIELDS.some((field) => form[field] !== settings[field]));
const saving = ref(false);
const save = async (): Promise<void> => {
    saving.value = true;
    try {
        const api = host();
        for (const field of FIELDS.filter((each) => form[each] !== settings[each])) {
            await api.settings.set(field, form[field]);
        }
        emit(`saved`);
    } finally {
        saving.value = false;
    }
};

const short = (id: string): string => (id.length > 20 ? `${id.slice(0, 14)}…` : id);
const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : url);
const when = (at: number | null): string => (at === null ? t(`roles.never`) : timeAgo(at, { now: now.value }));
const mib = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1);
const gapWords = (gaps: RolesView[`registry`][`authors`][number][`gaps`]): string =>
    gaps.map((gap) => `${short(gap.key)}: ${gap.ranges.map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`)).join(`, `)}`).join(` · `);
const holderWords = (holders: RolesView[`registry`][`authors`][number][`holders`]): string =>
    holders.map((holder) => `${hostOf(holder.url)} (${t(`roles.holderRole.${holder.role}`)} ${holder.held}/${holder.known}${holder.check === `failed` ? `, ${t(`roles.failedCheck`)}` : ``})${holder.used ? ` ✓` : ``}`).join(`, `);
</script>

<template>
    <div class="flex flex-col gap-4">
        <RowGroup :label="t(`roles.title`)">
            <template #info>
                <span class="flex items-center gap-2">
                    <InfoHint :label="t(`roles.title`)">
                        <span class="block text-xs text-muted">{{ t(`roles.intro`) }}</span>
                    </InfoHint>
                    <a v-if="roles.catalogUrl" :href="roles.catalogUrl" target="_blank" rel="noopener" class="text-2xs text-muted underline">{{ t(`roles.catalog`) }}</a>
                </span>
            </template>
            <RowNote variant="block"><div class="flex flex-col gap-3">
                <label class="flex items-center gap-2 text-xs"><ToggleSwitch v-model="form.roleShelter" :disabled="!canWrite" /><span class="font-medium">{{ t(`roles.shelter.name`) }}</span><span class="text-subtle">{{ t(`roles.shelter.what`) }}</span></label>
                <label v-if="form.roleShelter" class="ml-10 flex flex-col gap-1 text-xs">
                    <span class="text-muted">{{ t(`roles.shelter.authors`) }}</span>
                    <textarea v-model="form.shelterAuthors" :class="ui.input({ size: `sm` }, `min-h-16 font-mono`)" :disabled="!canWrite" spellcheck="false" />
                </label>
                <label class="flex items-center gap-2 text-xs"><ToggleSwitch v-model="form.roleRegistry" :disabled="!canWrite" /><span class="font-medium">{{ t(`roles.registry.name`) }}</span><span class="text-subtle">{{ t(`roles.registry.what`) }}</span></label>
                <div v-if="form.roleRegistry" class="ml-10 flex flex-col gap-2 text-xs">
                    <label class="flex flex-col gap-1"><span class="text-muted">{{ t(`roles.registry.authors`) }}</span><textarea v-model="form.registryAuthors" :class="ui.input({ size: `sm` }, `min-h-16 font-mono`)" :disabled="!canWrite" spellcheck="false" /></label>
                    <div class="flex flex-wrap gap-2">
                        <label class="flex min-w-48 flex-1 flex-col gap-1"><span class="text-muted">{{ t(`roles.registry.types`) }}</span><input v-model="form.registryTypes" :class="ui.input({ size: `sm` })" :disabled="!canWrite" :placeholder="t(`roles.registry.typesPlaceholder`)" /></label>
                        <label class="flex min-w-32 flex-1 flex-col gap-1"><span class="text-muted">{{ t(`roles.registry.languages`) }}</span><input v-model="form.registryLanguages" :class="ui.input({ size: `sm` })" :disabled="!canWrite" :placeholder="t(`roles.registry.languagesPlaceholder`)" /></label>
                    </div>
                </div>
                <label class="flex items-center gap-2 text-xs"><ToggleSwitch v-model="form.roleGuide" :disabled="!canWrite" /><span class="font-medium">{{ t(`roles.guide.name`) }}</span><span class="text-subtle">{{ t(`roles.guide.what`) }}</span></label>
                <label v-if="form.roleGuide" class="ml-10 flex flex-col gap-1 text-xs">
                    <span class="text-muted">{{ t(`roles.guide.seeds`) }}</span>
                    <textarea v-model="form.guideSeeds" :class="ui.input({ size: `sm` }, `min-h-16 font-mono`)" :disabled="!canWrite" spellcheck="false" />
                </label>
                <label class="flex flex-col gap-1 text-xs">
                    <span class="text-muted">{{ t(`roles.guides`) }}</span>
                    <textarea v-model="form.guides" :class="ui.input({ size: `sm` }, `min-h-12 font-mono`)" :disabled="!canWrite" spellcheck="false" />
                </label>
                <label class="flex flex-col gap-1 text-xs">
                    <span class="text-muted">{{ t(`roles.refused`) }}</span>
                    <textarea v-model="form.refused" :class="ui.input({ size: `sm` }, `min-h-12 font-mono`)" :disabled="!canWrite" spellcheck="false" :placeholder="t(`roles.refusedPlaceholder`)" />
                </label>
                <div v-if="canWrite" class="flex items-center gap-2">
                    <Button :label="t(`save`)" size="small" tier="accent" :loading="saving" :disabled="!dirty" @click="save" />
                    <Button :label="t(`roles.runNow`)" size="small" tier="quiet" :loading="syncing" @click="emit(`sync`)" />
                    <span class="text-2xs text-subtle">{{ t(`roles.awakeNote`) }}</span>
                </div>
            </div></RowNote>
        </RowGroup>

        <RowGroup v-if="roles.shelter.on" :label="t(`roles.shelter.held`, { count: roles.shelter.authors.length }, roles.shelter.authors.length)">
            <Row v-for="author in roles.shelter.authors" :key="author.author" :title="author.name ?? author.named" :description="t(`roles.shelter.row`, { held: author.held, mib: mib(author.bytes), max: mib(roles.shelter.limits.authorBytes), author: short(author.author) })">
                <template #meta>
                    <StatusBadge v-if="author.waiting > 0" variant="info" :label="t(`roles.shelter.waiting`, { count: author.waiting }, author.waiting)" size="sm" />
                </template>
            </Row>
            <RowNote v-for="name in roles.shelter.unresolved" :key="name.named" icon="exclamation-triangle" tone="warning">{{ t(`roles.shelter.unresolved`, { named: name.named, problem: name.problem }) }}</RowNote>
            <RowNote v-if="roles.shelter.authors.length === 0 && roles.shelter.unresolved.length === 0">{{ t(`roles.shelter.empty`) }}</RowNote>
        </RowGroup>

        <RowGroup v-if="roles.registry.on" :label="t(`roles.registry.held`, { count: roles.registry.authors.length }, roles.registry.authors.length)">
            <Row v-for="author in roles.registry.authors" :key="author.author" :title="author.name ?? short(author.author)" :description="t(`roles.registry.row`, { held: author.held, known: author.known, when: when(author.syncedAt) })" :tone="author.problem === null ? undefined : `danger`">
                <template #meta>
                    <StatusBadge variant="neutral" :label="t(`roles.why.${author.why}`)" size="sm" />
                    <StatusBadge v-if="author.gaps.length > 0" variant="warning" :label="t(`roles.registry.gaps`)" size="sm" />
                </template>
                <template v-if="author.gaps.length > 0 || author.holders.length > 0 || author.problem !== null" #below>
                    <p v-if="author.gaps.length > 0" class="break-all text-2xs text-warning">{{ t(`roles.registry.missing`, { gaps: gapWords(author.gaps) }) }}</p>
                    <p v-if="author.holders.length > 0" class="break-all text-2xs text-muted">{{ t(`roles.registry.holders`, { holders: holderWords(author.holders) }) }}</p>
                    <p v-if="author.problem !== null" class="break-all text-2xs text-danger">{{ author.problem }}</p>
                </template>
            </Row>
            <RowNote v-if="roles.registry.authors.length === 0">{{ t(`roles.registry.empty`) }}</RowNote>
        </RowGroup>

        <RowGroup v-if="roles.guide.on" :label="t(`roles.guide.held`, { holders: roles.guide.holders.length, authors: roles.guide.authors })">
            <Row v-for="holder in roles.guide.holders" :key="holder.url" :title="hostOf(holder.url)" :description="t(`roles.guide.row`, { authors: holder.authors, roles: holder.roles.join(`, `) || `–`, when: when(holder.fetchedAt) })" :tone="holder.problem === null ? undefined : `danger`">
                <template #meta>
                    <StatusBadge variant="neutral" :label="t(`roles.via.${holder.via}`)" size="sm" />
                </template>
                <template v-if="holder.problem !== null" #below>
                    <p class="break-all text-2xs text-danger">{{ holder.problem }}</p>
                </template>
            </Row>
            <RowNote v-if="roles.guide.holders.length === 0">{{ t(`roles.guide.empty`) }}</RowNote>
        </RowGroup>
    </div>
</template>
